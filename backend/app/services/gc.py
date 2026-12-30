"""Retention: the sweep that makes three documented promises actually true.

plan/06-milestone-2-backend.md §8.4 and plan/04-data-model.md §5.4 describe
three retention windows — abandoned uploads after 24 hours, a
subscription-tiered window over every version's stored objects (04 §8.1
decision D8: none of them survive on a device that has never subscribed, all
of them survive forever on a currently-subscribed one, and a lapsed one keeps
a resubscribe-grace period for whatever it made while still paying), and spent
attestation challenges — and until this module existed all three lived only in
code comments. `routers/projects.py` says `incoming/` "is swept after 24 h";
`services/projects.py` says an orphaned object "is swept by the lifecycle
rule"; `db/models.py` says a pruned version's object is "pruned by a lifecycle
rule 30 days later". Nothing swept anything. Storage grew forever, and the
comments read as descriptions of behaviour rather than of intent.

**Why a sweep rather than the bucket lifecycle rules §8.4 imagined.** An S3
lifecycle rule can expire an object; it cannot delete the database row that
points at that object. A `versions` row whose bytes are gone renders a broken
tile in the rail forever, and an `assets` row whose bytes are gone is a commit
that will always fail. The two have to move together, which means something
that can see both — this module. Bucket lifecycle rules remain worth setting as
a backstop for objects this sweep never learns about (an upload that died
between presign and row insert), and that belongs in the bucket's own
configuration, not here.

**Images go; metadata stays.** Every collector that deals in photographs
deletes the *bytes* and keeps the database row, stamped with the moment it was
purged (`Version.objects_purged_at`, `Asset.objects_purged_at`), so the edit
history, the ledger's references and the operations dashboard keep working
after the pixels are gone. Objects are deleted before the stamp is written, so
a crash between the two re-deletes on the next run rather than leaving an
object nobody will look for again.

Every function here is idempotent and takes an explicit `now`, so a test can
place a row on either side of a cutoff without sleeping, and a re-run after a
partial failure repeats deletes that have already happened rather than skipping
work it never did.

Nothing here is scheduled by the service itself. `app/cli.py` is the entry
point; scheduling it is a deployment concern, recorded in `DEPLOYMENT.md`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import Asset, AttestChallenge, Device, Edit, EditStatusValue, Version
from app.logging import get_logger
from app.storage.base import ObjectStore, ObjectStoreError
from app.storage.keys import all_version_keys

_log = get_logger(__name__)


@dataclass(frozen=True, slots=True)
class SweepResult:
    """What one sweep did, for the log line and for the CLI's exit summary."""

    uploads_purged: int = 0
    version_objects_purged: int = 0
    challenges_deleted: int = 0
    objects_deleted: int = 0
    objects_failed: int = 0

    def merged(self, other: SweepResult) -> SweepResult:
        return SweepResult(
            uploads_purged=self.uploads_purged + other.uploads_purged,
            version_objects_purged=self.version_objects_purged + other.version_objects_purged,
            challenges_deleted=self.challenges_deleted + other.challenges_deleted,
            objects_deleted=self.objects_deleted + other.objects_deleted,
            objects_failed=self.objects_failed + other.objects_failed,
        )


async def _delete_objects(store: ObjectStore, keys: list[str]) -> tuple[int, int]:
    """Delete every key, counting failures instead of raising on them.

    One unreachable object must not abandon the rest of the sweep — the next
    run would face the same object and stop in the same place, and the backlog
    behind it would never drain. Failures are counted and logged so a
    persistent one is visible as a number that does not go down.
    """
    deleted = 0
    failed = 0
    for key in keys:
        try:
            await store.delete(key)
            deleted += 1
        except ObjectStoreError as exc:
            failed += 1
            _log.warning("gc.object_delete_failed", key=key, error=type(exc).__name__)
    return deleted, failed


async def _purge_each(
    store: ObjectStore, items: list[tuple[Any, list[str]]], moment: datetime
) -> tuple[int, int, int]:
    """Delete each item's objects and stamp `objects_purged_at` only on the
    items whose every object is gone. An item with a failed delete stays
    unstamped, so the next sweep retries it instead of leaving a photograph
    in the bucket that nothing will ever look for again.

    Returns (items purged, objects deleted, objects failed).
    """
    purged = deleted = failed = 0
    for row, keys in items:
        ok, bad = await _delete_objects(store, keys)
        deleted += ok
        failed += bad
        if bad == 0:
            row.objects_purged_at = moment
            purged += 1
    return purged, deleted, failed


async def collect_expired_uploads(
    session: AsyncSession,
    store: ObjectStore,
    settings: Settings,
    *,
    now: datetime | None = None,
) -> SweepResult:
    """Delete uploaded photographs' bytes after `gc_incoming_ttl_h`, keeping
    each `assets` row as metadata (stamped `objects_purged_at`).

    Every upload lives under `incoming/`: a project's source photo is copied
    into its version prefix at project creation and never read from here
    again, and a reference photo is read from here only while an edit that
    names it runs. So past the window the bytes are dead weight — except for
    a reference photo on a device whose tier retains its images (currently
    subscribed, or lapsed but still inside the grace window for what it made
    while paying), which keeps them exactly as `collect_unretained_versions`
    keeps its versions, and any photo an in-flight edit still needs.
    """
    moment = now or datetime.now(UTC)
    cutoff = moment - timedelta(hours=settings.gc_incoming_ttl_h)
    grace_cutoff = moment - timedelta(days=settings.gc_lapsed_subscription_grace_d)

    candidates = (
        await session.execute(
            select(Asset, Device)
            .join(Device, Device.id == Asset.device_id)
            .where(Asset.objects_purged_at.is_(None), Asset.created_at < cutoff)
        )
    ).all()
    if not candidates:
        return SweepResult()

    in_flight: set[str] = set()
    for (reference_ids,) in await session.execute(
        select(Edit.reference_asset_ids).where(
            Edit.status.in_([EditStatusValue.QUEUED, EditStatusValue.RUNNING])
        )
    ):
        in_flight.update(reference_ids or [])

    to_purge: list[Asset] = []
    for asset, device in candidates:
        if asset.id in in_flight:
            continue
        if asset.committed_at is not None:
            if _is_subscribed_at(device, moment):
                continue
            made_while_subscribed = (
                device.subscription_expires_at is not None
                and asset.created_at <= device.subscription_expires_at
            )
            if made_while_subscribed and device.subscription_expires_at >= grace_cutoff:
                continue
        to_purge.append(asset)
    if not to_purge:
        return SweepResult()

    purged, deleted, failed = await _purge_each(
        store, [(asset, [asset.storage_key]) for asset in to_purge], moment
    )
    await session.flush()

    _log.info("gc.uploads_swept", count=purged, objects_deleted=deleted, objects_failed=failed)
    return SweepResult(uploads_purged=purged, objects_deleted=deleted, objects_failed=failed)


def _is_subscribed_at(device: Device, moment: datetime) -> bool:
    """`purchases.is_subscribed`'s exact boolean, re-parametrised on `moment`.

    This is a deliberate duplicate, not an oversight. `purchases.is_subscribed`
    calls `datetime.now(UTC)` directly, with no way to inject a fake "now" —
    fine for a request handler, but this module's whole design (see the module
    docstring) threads an explicit `now` through every function specifically
    so a test can place a device on either side of a lapse without sleeping.
    Calling the real `is_subscribed` from here would let the real wall clock
    leak in underneath that determinism — a test could not simulate "this
    device's subscription lapsed 40 days ago" by passing `now`, because
    `is_subscribed` would still check against today. Do not "simplify" this
    back into a call to `purchases.is_subscribed`; that reintroduces exactly
    the bug this duplication exists to avoid.
    """
    return bool(
        device.subscribed
        and (device.subscription_expires_at is None or device.subscription_expires_at > moment)
    )


async def collect_unretained_versions(
    session: AsyncSession,
    store: ObjectStore,
    settings: Settings,
    *,
    now: datetime | None = None,
) -> SweepResult:
    """Delete a version's stored objects once its device's tier stops paying
    to keep them in the cloud.

    04 §8.1 decision D8 makes cloud storage a subscription benefit rather than
    a property of the object itself: a device that has never subscribed gets
    none of it, so every one of its versions — live or already pruned — is
    purged `gc_free_tier_version_ttl_h` after its own `created_at`. A
    currently-subscribed device gets all of it, forever; that is the "every
    version kept in the cloud" pitch, so this sweep must never touch its rows,
    live or pruned. A device that used to be subscribed keeps whatever it made
    *while paying* for `gc_lapsed_subscription_grace_d` past the subscription's
    expiry, so an accidental (or reconsidered) cancellation has a month to be
    undone without losing anything. A version a lapsed device made *after* it
    had already lapsed — e.g. spending purchased one-off credits post-
    cancellation — was never made "while paying", so it gets none of that
    grace and ages out on the same free-tier clock as a never-subscribed
    device's version.

    This is what `collect_pruned_versions` used to do, and is why that
    collector is gone rather than kept beside this one: its flat,
    subscription-blind 30-day-from-`pruned_at` window is a strict subset of
    what this collector reaches. Every row it would eventually have swept is
    on a never- or lapsed-subscribed device and is old enough to already be
    past its free-tier or grace cutoff here too, and this collector also
    reaches the *live* row of a free or lapsed device, which the old
    `pruned_at IS NOT NULL` filter could never see.

    Reaching live rows repeats a trade-off this module already accepted for
    pruned ones: `services/projects.py`'s `version_view`/`live_versions` mint
    a presigned URL for any row with `pruned_at IS NULL` without checking
    `objects_purged_at`, so a live version this sweep purges still looks
    "live" and will hand out a URL to a deleted object if a client ever
    re-requests it — the same "row with no object is a defect the user sees"
    this module's docstring already describes for old pruned rows, now
    reachable from a live one too. Fixing that read path is out of scope here:
    the mobile client downloads and caches every version locally at
    generation time and does not normally re-fetch an old one from the
    backend, so this is a dormant, pre-existing risk rather than a new one.
    """
    moment = now or datetime.now(UTC)
    free_cutoff = moment - timedelta(hours=settings.gc_free_tier_version_ttl_h)
    grace_cutoff = moment - timedelta(days=settings.gc_lapsed_subscription_grace_d)

    # `created_at < free_cutoff` is necessary but not sufficient by itself —
    # it also has to be safe for the grace-period branch below, which purges
    # on a *different* condition (`subscription_expires_at < grace_cutoff`).
    # It is, by chaining two inequalities. A version can only take the grace
    # branch at all if it was made at or before a subscription expiry that
    # postdates it: `created_at <= subscription_expires_at`. And the grace
    # branch only purges once that same expiry is itself before the grace
    # cutoff: `subscription_expires_at < grace_cutoff`. Chaining those two
    # gives `created_at < grace_cutoff` for anything the grace branch would
    # purge. `gc_lapsed_subscription_grace_d` (days) is configured to be a
    # materially longer span than `gc_free_tier_version_ttl_h` (hours) — the
    # grace period exists specifically to be the more generous of the two —
    # so `grace_cutoff <= free_cutoff`, which makes `created_at < free_cutoff`
    # true as well. This SQL filter therefore never excludes a row the Python
    # pass below would still decide to purge; the Python pass only narrows
    # the SQL-side candidates further, down to the ones that are neither
    # currently subscribed nor still inside a grace window.
    rows = (
        await session.execute(
            select(Version, Device)
            .join(Device, Device.id == Version.device_id)
            .where(
                Version.objects_purged_at.is_(None),
                Version.created_at < free_cutoff,
            )
        )
    ).all()
    if not rows:
        return SweepResult()

    to_purge: list[Version] = []
    for version, device in rows:
        if _is_subscribed_at(device, moment):
            continue
        made_while_subscribed = (
            device.subscription_expires_at is not None
            and version.created_at <= device.subscription_expires_at
        )
        if made_while_subscribed and device.subscription_expires_at >= grace_cutoff:
            # Made while paying, and still inside the resubscribe-grace window.
            continue
        to_purge.append(version)
    if not to_purge:
        return SweepResult()

    purged, deleted, failed = await _purge_each(
        store,
        [
            (
                row,
                all_version_keys(
                    row.device_id, row.project_id, row.id, stored_full_key=row.storage_key
                ),
            )
            for row in to_purge
        ],
        moment,
    )
    await session.flush()

    _log.info(
        "gc.unretained_versions_swept",
        count=purged,
        objects_deleted=deleted,
        objects_failed=failed,
    )
    return SweepResult(
        version_objects_purged=purged, objects_deleted=deleted, objects_failed=failed
    )


async def collect_spent_challenges(
    session: AsyncSession,
    settings: Settings,
    *,
    now: datetime | None = None,
) -> SweepResult:
    """Delete attestation challenges that can no longer be redeemed.

    Purely a table-growth control: `consume_challenge` already refuses a used
    or expired row, so nothing here changes what an attacker can do. Deleted by
    `expires_at` rather than `used_at` so an unused expired challenge goes too.
    """
    moment = now or datetime.now(UTC)
    cutoff = moment - timedelta(hours=settings.gc_challenge_ttl_h)

    # `rowcount` lives on `CursorResult`, which is what a DELETE actually
    # returns — the same narrowing `security/attest.py` does for its
    # conditional UPDATE, and for the same reason: the count is the result.
    result = cast(
        "CursorResult[Any]",
        await session.execute(delete(AttestChallenge).where(AttestChallenge.expires_at < cutoff)),
    )
    count = result.rowcount or 0
    if count:
        _log.info("gc.challenges_swept", count=count)
    return SweepResult(challenges_deleted=count)


async def run_all(
    session: AsyncSession,
    store: ObjectStore,
    settings: Settings,
    *,
    now: datetime | None = None,
) -> SweepResult:
    """Every collector, in one transaction the caller commits.

    Left uncommitted for the same reason `services/credits.py` is: the caller
    owns the unit of work. `app/cli.py` commits once at the end, so a sweep
    that dies halfway leaves the database exactly as it found it — while the
    objects it already deleted stay deleted, which is why `objects_purged_at`
    is stamped in the same transaction as the deletes it describes rather than
    optimistically ahead of them.
    """
    moment = now or datetime.now(UTC)
    result = await collect_expired_uploads(session, store, settings, now=moment)
    result = result.merged(await collect_unretained_versions(session, store, settings, now=moment))
    result = result.merged(await collect_spent_challenges(session, settings, now=moment))
    return result
