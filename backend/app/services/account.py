"""Account deletion — `DELETE /v1/me`.

plan/07-milestone-3-commercial.md §5.3, which is mostly a legal specification
rather than a product one. Apple rejects any app that lets someone create an
identity without an in-app way to remove it, and a GDPR/CCPA erasure request
has a statutory response window; this is the mechanism behind both.

§5.3's asset table decides everything here, and two of its rows are the reason
this is not a `DELETE FROM ... CASCADE`:

* **Stored objects are hard-deleted.** Every original, every version, every
  derivative, every export rendition, every abandoned upload.
* **Credit ledger rows are *not* deleted.** Financial records generally carry a
  statutory retention period, so those rows are *anonymised*: the device and
  edit links are severed and the amounts and timestamps stay. That is why
  `CreditLedger.device_id` is nullable, and it is the only thing that ever
  makes it NULL.

**Bytes go before rows, which is the opposite of every other write path in this
service** (`append_version` writes objects then the row; `gc` deletes the row
then the objects — both so the survivor of a crash is invisible rather than
broken). Deletion inverts it deliberately: the rows are the only index of which
objects exist, so deleting them first would strand any object whose delete
failed, with nothing left to find it by. Here a half-finished deletion has to
be *resumable*, and that means keeping the index until the bytes are provably
gone.

For the same reason this refuses to finish what it cannot finish: if any object
delete fails, the database is left untouched and the caller gets a 500. A
retried `DELETE /v1/me` then finds the same rows and tries again. The
alternative — deleting the rows anyway and reporting success — would tell a
user their photographs were erased while some of them remained, which is the
one outcome worth failing loudly to avoid.

One consequence to be honest about: nothing here stops the same physical device
from re-attesting afterwards and receiving a fresh monthly grant. That is the
same device-reset credit farming
[§7.4](../../plan/06-milestone-2-backend.md) already documents as a known
limitation of device-bound identity, with real accounts as the stated fix —
deletion is a new route to it, not a new problem, and closing it would mean
retaining a fingerprint of the account that just asked to be erased.
"""

from __future__ import annotations

from dataclasses import dataclass, fields
from typing import Any, cast

from sqlalchemy import CursorResult, delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import (
    AccountDevice,
    AdAttempt,
    AdRewardDailyCap,
    Asset,
    AuthProvider,
    CreditLedger,
    Device,
    Edit,
    GeneratedContentReport,
    Project,
    PurchaseGrant,
    SafetyBlock,
    User,
    Version,
)
from app.errors import ApiError, ErrorCategory
from app.logging import get_logger
from app.services import admin, identity
from app.storage.base import ObjectStore, ObjectStoreError
from app.storage.keys import all_version_keys

_log = get_logger(__name__)


@dataclass(frozen=True, slots=True)
class AccountDeletion:
    """What was destroyed, for the log line that is the only remaining record
    that this account existed."""

    objects_deleted: int = 0
    versions_deleted: int = 0
    projects_deleted: int = 0
    assets_deleted: int = 0
    edits_deleted: int = 0
    safety_blocks_deleted: int = 0
    ledger_rows_anonymised: int = 0
    devices_deleted: int = 0

    def __add__(self, other: AccountDeletion) -> AccountDeletion:
        return AccountDeletion(
            **{f.name: getattr(self, f.name) + getattr(other, f.name) for f in fields(self)}
        )


async def collect_object_keys(session: AsyncSession, device_id: str) -> list[str]:
    """Every stored object the device owns, from the rows that point at them.

    Enumerated from the database rather than by listing the bucket, because
    `ObjectStore` has no prefix listing — deliberately, since the narrow
    interface is what lets the filesystem store stand in for S3 at all. The
    cost is that an object whose row never landed is invisible here; those are
    what a bucket lifecycle rule on `u/` is for, and what
    `services/gc.py` sweeps for the abandoned-upload case.
    """
    keys: list[str] = []

    versions = (
        await session.execute(
            select(Version.id, Version.project_id, Version.storage_key).where(
                Version.device_id == device_id
            )
        )
    ).all()
    for version_id, project_id, storage_key in versions:
        keys.extend(
            all_version_keys(device_id, project_id, version_id, stored_full_key=storage_key)
        )

    assets = (
        await session.execute(select(Asset.storage_key).where(Asset.device_id == device_id))
    ).scalars()
    keys.extend(assets)

    return list(dict.fromkeys(keys))


async def delete_account(
    session: AsyncSession, store: ObjectStore, device_id: str
) -> AccountDeletion:
    """Erase everything this device owns. Leaves the transaction open for the
    caller to commit, so the row deletions are one atomic unit.

    Raises `ApiError(INTERNAL)` without touching the database if any object
    could not be deleted — see the module docstring.
    """
    keys = await collect_object_keys(session, device_id)
    objects_deleted = await _delete_objects(store, keys, owner={"device_id": device_id})
    summary = await _delete_device_rows(session, device_id)
    summary = summary + AccountDeletion(objects_deleted=objects_deleted)
    _finish(session, summary, device_id=device_id)
    return summary


async def delete_user_account(
    session: AsyncSession,
    store: ObjectStore,
    settings: Settings,
    user_id: str,
    device_id: str,
) -> AccountDeletion:
    """Erase a signed-in account: the account itself, every device it has
    signed in on and everything those devices own, and its Supabase login.

    Every linked device, not just the calling one, because the account is
    what was asked to be erased, and photographs uploaded from a second phone
    while signed in are that account's too. The cost, accepted: a phone the
    account once signed in on loses its server-side copies even if someone
    has used it anonymously since.

    Order is what makes this safe to retry. Objects go first and abort
    everything on failure, exactly as in `delete_account`. The Supabase user
    goes next, before any row: a failure there leaves the account whole for a
    retry to find, and a success followed by a later failure is harmless
    because that delete is idempotent. Rows last, in one transaction the
    caller commits.
    """
    user = await session.get(User, user_id)
    if user is None:
        # Already erased by an earlier attempt that committed; whatever the
        # calling device still owns is all that is left.
        return await delete_account(session, store, device_id)

    linked = (
        await session.execute(
            select(AccountDevice.device_id).where(AccountDevice.user_id == user_id)
        )
    ).scalars()
    device_ids = list(dict.fromkeys([device_id, *linked]))

    keys: list[str] = []
    for d in device_ids:
        keys.extend(await collect_object_keys(session, d))
    # The profile photo is the account's, under its own prefix, and named
    # only by this row — so it goes in the same all-or-nothing batch.
    if user.avatar_key:
        keys.append(user.avatar_key)
    objects_deleted = await _delete_objects(store, keys, owner={"user_id": user_id})

    if user.provider == AuthProvider.SUPABASE:
        await identity.delete_supabase_user(user.provider_subject, settings)

    # The account's own ledger rows first: they reference edits that the
    # device deletions below remove.
    anonymised = await _update_where(
        session, CreditLedger, CreditLedger.user_id == user_id, user_id=None, edit_id=None
    )
    await _update_where(
        session, Edit, Edit.credit_owner_user_id == user_id, credit_owner_user_id=None
    )
    # Purchases are financial records like the ledger, and their id is the
    # store transaction id that stops a replayed receipt crediting twice —
    # so they are anonymised, not deleted.
    await _update_where(session, PurchaseGrant, PurchaseGrant.user_id == user_id, user_id=None)
    await _delete_where(session, AdAttempt, AdAttempt.user_id == user_id)

    summary = AccountDeletion(objects_deleted=objects_deleted, ledger_rows_anonymised=anonymised)
    for d in device_ids:
        summary = summary + await _delete_device_rows(session, d)

    await _delete_where(session, AccountDevice, AccountDevice.user_id == user_id)
    await admin.forget_user(session, user_id)
    await _delete_where(session, User, User.id == user_id)
    _finish(session, summary, user_id=user_id, device_id=device_id)
    return summary


async def _delete_objects(store: ObjectStore, keys: list[str], *, owner: dict[str, str]) -> int:
    """Delete every key, or raise before the caller has touched a row."""
    deleted = 0
    failed: list[str] = []
    for key in keys:
        try:
            await store.delete(key)
            deleted += 1
        except ObjectStoreError as exc:
            failed.append(key)
            _log.warning("account.object_delete_failed", **owner, key=key, error=type(exc).__name__)

    if failed:
        # Nothing is committed, so every row survives and a retry can find the
        # same objects. Reported as `internal` because it is: the caller did
        # everything right and the storage backend did not.
        _log.error(
            "account.delete_aborted",
            **owner,
            objects_deleted=deleted,
            objects_failed=len(failed),
        )
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail=f"{len(failed)} of {len(keys)} objects could not be deleted; nothing removed",
        )
    return deleted


async def _delete_device_rows(session: AsyncSession, device_id: str) -> AccountDeletion:
    """Every row the device owns, in foreign-key order."""
    # The ledger goes first and is UPDATEd rather than DELETEd: its rows
    # reference both `devices` and `edits`, so severing those links has to
    # happen before either table loses the rows they point at.
    anonymised = await _update_where(
        session, CreditLedger, CreditLedger.device_id == device_id, device_id=None, edit_id=None
    )
    # Anonymised for the same reason as an account's — see
    # `delete_user_account`.
    await _update_where(
        session, PurchaseGrant, PurchaseGrant.device_id == device_id, device_id=None
    )
    await admin.forget_device(session, device_id)

    # Reports point at versions, ad attempts and daily caps at the device;
    # left in place, each one made the device delete below fail on its
    # foreign key.
    device_versions = select(Version.id).where(Version.device_id == device_id)
    await _delete_where(
        session,
        GeneratedContentReport,
        (GeneratedContentReport.device_id == device_id)
        | GeneratedContentReport.version_id.in_(device_versions),
    )
    await _delete_where(session, AdAttempt, AdAttempt.device_id == device_id)
    await _delete_where(session, AdRewardDailyCap, AdRewardDailyCap.device_id == device_id)
    safety_blocks = await _delete_where(session, SafetyBlock, SafetyBlock.device_id == device_id)
    edits = await _delete_where(session, Edit, Edit.device_id == device_id)
    versions = await _delete_where(session, Version, Version.device_id == device_id)
    projects = await _delete_where(session, Project, Project.device_id == device_id)
    assets = await _delete_where(session, Asset, Asset.device_id == device_id)
    await _delete_where(session, AccountDevice, AccountDevice.device_id == device_id)
    devices = await _delete_where(session, Device, Device.id == device_id)

    return AccountDeletion(
        versions_deleted=versions,
        projects_deleted=projects,
        assets_deleted=assets,
        edits_deleted=edits,
        safety_blocks_deleted=safety_blocks,
        ledger_rows_anonymised=anonymised,
        devices_deleted=devices,
    )


def _finish(session: AsyncSession, summary: AccountDeletion, **owner: str) -> None:
    # Every statement ran with `synchronize_session=False` — the fast path,
    # and the right one when the rows are on their way out. The cost is that
    # this session's identity map still holds the pre-deletion objects, so a
    # caller that kept a reference would read a `device_id` the database no
    # longer has. Expiring here means the next attribute access reloads from
    # the database instead of lying, which matters because the request
    # handler is not the only caller: a test, or a future admin path, may
    # well keep reading.
    session.expire_all()

    # The only surviving record that this account existed, which is the point:
    # §9.2 forbids logging a photograph or a prompt, and after this there is
    # nothing else left to log. The ids are here because request logs carry
    # them already and are purged on their own retention schedule (§5.3).
    _log.info(
        "account.deleted",
        **owner,
        objects_deleted=summary.objects_deleted,
        versions_deleted=summary.versions_deleted,
        projects_deleted=summary.projects_deleted,
        assets_deleted=summary.assets_deleted,
        edits_deleted=summary.edits_deleted,
        safety_blocks_deleted=summary.safety_blocks_deleted,
        ledger_rows_anonymised=summary.ledger_rows_anonymised,
        devices_deleted=summary.devices_deleted,
    )


async def _update_where(session: AsyncSession, model: type, condition: Any, **values: Any) -> int:
    result = cast(
        "CursorResult[Any]",
        await session.execute(
            update(model)
            .where(condition)
            .values(**values)
            .execution_options(synchronize_session=False)
        ),
    )
    return result.rowcount or 0


async def _delete_where(session: AsyncSession, model: type, condition: Any) -> int:
    result = cast(
        "CursorResult[Any]",
        await session.execute(
            delete(model).where(condition).execution_options(synchronize_session=False)
        ),
    )
    return result.rowcount or 0
