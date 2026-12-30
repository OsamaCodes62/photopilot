"""Operator actions behind the private operations dashboard.

Three things an operator needs and nothing more: look an identity up, move
its credit balance with a stated reason, and label it. Every write lands in
`admin_audit_events` inside the same transaction as the change it describes,
so an adjustment without an audit row cannot exist.

Credits still go through the append-only ledger (04 §8.1) — a manual
adjustment is one `manual_adjustment` row, never an UPDATE — and the
`(reason, external_ref)` unique index makes a retried request land once:
`external_ref` is `admin:<idempotency key>`.

Nothing here commits; the router does, exactly like every other service.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    String,
    and_,
    case,
    cast,
    func,
    literal,
    null,
    or_,
    select,
    union,
    union_all,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import (
    AccountDevice,
    AdminAuditEvent,
    AdminTag,
    Asset,
    CreditLedger,
    Device,
    Edit,
    LedgerReason,
    OwnerAlias,
    OwnerKind,
    User,
    Version,
)
from app.ids import new_id
from app.services import aliases, credits
from app.services.credits import CreditOwner
from app.services.purchases import COMP_PRO_TAG, SANDBOX_TESTER_TAG, is_subscribed
from app.storage.base import ObjectNotFound, ObjectStore

TAG_LABEL = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_LEDGER_LIMIT = 25
_AUDIT_LIMIT = 20
_TAG_LIST_LIMIT = 500


class AdminActionError(Exception):
    """An operator request that is well-formed but cannot be applied.

    `status_code` is the HTTP answer; `message` is shown to the operator
    verbatim, so it names the problem and never contains user content.
    """

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


@dataclass(frozen=True, slots=True)
class OwnerRef:
    kind: OwnerKind
    id: str

    @property
    def credit_owner(self) -> CreditOwner:
        if self.kind == OwnerKind.USER:
            return CreditOwner(user_id=self.id)
        return CreditOwner(device_id=self.id)


def mask_email(email: str | None) -> str | None:
    """`o***@example.com` — enough for an operator to confirm "yes, that
    user", not enough to harvest an address from a screenshot."""
    if not email or "@" not in email:
        return None
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}"


async def _entity(session: AsyncSession, owner: OwnerRef) -> Device | User | None:
    model: type[Device] | type[User] = User if owner.kind == OwnerKind.USER else Device
    return await session.get(model, owner.id)


async def require_owner(session: AsyncSession, owner: OwnerRef) -> Device | User:
    entity = await _entity(session, owner)
    if entity is None:
        raise AdminActionError(404, f"No {owner.kind} with id {owner.id} exists here.")
    return entity


async def linked_owners(session: AsyncSession, owner: OwnerRef) -> list[OwnerRef]:
    """The other side of a device↔account relationship.

    There is no link table: the relationship is recorded by what happened —
    an edit a signed-in user paid for from this device, or the one-time
    `device_migration` ledger pair written at sign-in (the device row's
    `external_ref` is the user id and vice versa).
    """
    if owner.kind == OwnerKind.DEVICE:
        from_edits = select(Edit.credit_owner_user_id).where(
            Edit.device_id == owner.id, Edit.credit_owner_user_id.is_not(None)
        )
        from_migration = select(CreditLedger.external_ref).where(
            CreditLedger.device_id == owner.id,
            CreditLedger.reason == LedgerReason.DEVICE_MIGRATION,
        )
        ids = {row for row in (await session.execute(from_edits)).scalars() if row}
        ids |= {row for row in (await session.execute(from_migration)).scalars() if row}
        ids |= set(
            (
                await session.execute(
                    select(AccountDevice.user_id).where(AccountDevice.device_id == owner.id)
                )
            ).scalars()
        )
        users = (await session.execute(select(User.id).where(User.id.in_(ids)))).scalars()
        return [OwnerRef(OwnerKind.USER, user_id) for user_id in sorted(users)]

    edit_devices = select(Edit.device_id).where(Edit.credit_owner_user_id == owner.id)
    migrated = select(CreditLedger.external_ref).where(
        CreditLedger.user_id == owner.id,
        CreditLedger.reason == LedgerReason.DEVICE_MIGRATION,
    )
    ids = set((await session.execute(edit_devices)).scalars())
    ids |= {row for row in (await session.execute(migrated)).scalars() if row}
    ids |= set(
        (
            await session.execute(
                select(AccountDevice.device_id).where(AccountDevice.user_id == owner.id)
            )
        ).scalars()
    )
    devices = (await session.execute(select(Device.id).where(Device.id.in_(ids)))).scalars()
    return [OwnerRef(OwnerKind.DEVICE, device_id) for device_id in sorted(devices)]


async def _active_owner(session: AsyncSession, owner: OwnerRef) -> OwnerRef:
    """Whose balance this identity is actually spending right now: for a
    device, whoever paid for its most recent edit (a signed-in device spends
    its account's credits, not its own)."""
    if owner.kind == OwnerKind.USER:
        return owner
    latest = await session.execute(
        select(Edit.credit_owner_user_id)
        .where(Edit.device_id == owner.id)
        .order_by(Edit.created_at.desc())
        .limit(1)
    )
    user_id = latest.scalar_one_or_none()
    if user_id and await session.get(User, user_id) is not None:
        return OwnerRef(OwnerKind.USER, user_id)
    return owner


def _resets_at(entity: Device | User, settings: Settings) -> datetime | None:
    """Mirrors `GET /v1/me`: the instant the next recurring grant wipes the
    balance (ADR-003 A5 — allowances, and anything added on top of them, do
    not roll over)."""
    subscribed = is_subscribed(entity)
    if subscribed:
        cadence = settings.grant_cadence_for_product(entity.subscription_product_id)
        return credits.period_end(credits.current_period(cadence=cadence))
    if settings.free_credits_per_month > 0:
        return credits.period_end(credits.current_period())
    return None


def _owner_ledger_clause(owner: OwnerRef) -> Any:
    if owner.kind == OwnerKind.USER:
        return CreditLedger.user_id == owner.id
    return CreditLedger.device_id == owner.id


def _tag_view(tag: AdminTag) -> dict[str, Any]:
    return {
        "id": tag.id,
        "owner_kind": tag.owner_kind,
        "owner_id": tag.owner_id,
        "label": tag.label,
        "note": tag.note,
        "created_by": tag.created_by,
        "created_at": tag.created_at,
    }


async def profile(session: AsyncSession, settings: Settings, owner: OwnerRef) -> dict[str, Any]:
    entity = await require_owner(session, owner)

    tags = (
        await session.execute(
            select(AdminTag)
            .where(AdminTag.owner_kind == owner.kind, AdminTag.owner_id == owner.id)
            .order_by(AdminTag.created_at)
        )
    ).scalars()

    ledger_rows = (
        await session.execute(
            select(CreditLedger, AdminAuditEvent.detail, AdminAuditEvent.actor)
            .outerjoin(AdminAuditEvent, AdminAuditEvent.ledger_id == CreditLedger.id)
            .where(_owner_ledger_clause(owner))
            .order_by(CreditLedger.created_at.desc(), CreditLedger.id.desc())
            .limit(_LEDGER_LIMIT)
        )
    ).all()

    audit = (
        await session.execute(
            select(AdminAuditEvent)
            .where(AdminAuditEvent.owner_kind == owner.kind, AdminAuditEvent.owner_id == owner.id)
            .order_by(AdminAuditEvent.created_at.desc(), AdminAuditEvent.id.desc())
            .limit(_AUDIT_LIMIT)
        )
    ).scalars()

    edit_owner = (
        Edit.device_id == owner.id
        if owner.kind == OwnerKind.DEVICE
        else Edit.credit_owner_user_id == owner.id
    )
    by_status = dict(
        (
            await session.execute(
                select(Edit.status, func.count()).where(edit_owner).group_by(Edit.status)
            )
        )
        .tuples()
        .all()
    )
    last_edit_at = (
        await session.execute(select(func.max(Edit.created_at)).where(edit_owner))
    ).scalar_one_or_none()

    linked = []
    for other in await linked_owners(session, owner):
        entry: dict[str, Any] = {
            "kind": other.kind,
            "id": other.id,
            "balance": await credits.balance(session, other.credit_owner),
        }
        if other.kind == OwnerKind.DEVICE:
            linked_device = await session.get(Device, other.id)
            if linked_device is not None:
                entry.update(_device_view(linked_device))
        other_alias = await aliases.get(session, other.kind, other.id)
        entry["alias"] = other_alias.alias if other_alias else None
        linked.append(entry)

    active = await _active_owner(session, owner)
    alias_row = await aliases.get(session, owner.kind, owner.id)
    return {
        "kind": owner.kind,
        "id": owner.id,
        "alias": alias_row.alias if alias_row else None,
        "platform": entity.platform if isinstance(entity, Device) else None,
        "hardware": _hardware(entity.is_simulator) if isinstance(entity, Device) else None,
        "model": entity.model if isinstance(entity, Device) else None,
        "os_version": entity.os_version if isinstance(entity, Device) else None,
        "sign_in_provider": entity.provider if isinstance(entity, User) else None,
        "email_masked": mask_email(entity.email) if isinstance(entity, User) else None,
        "created_at": entity.created_at,
        "last_seen_at": entity.last_seen_at,
        "subscribed": is_subscribed(entity),
        "subscription_product_id": entity.subscription_product_id,
        "subscription_expires_at": entity.subscription_expires_at,
        "balance": await credits.balance(session, owner.credit_owner),
        "resets_at": _resets_at(entity, settings),
        "active_owner": {"kind": active.kind, "id": active.id},
        "linked": linked,
        "tags": [_tag_view(tag) for tag in tags],
        "edits": {
            "total": sum(by_status.values()),
            "succeeded": by_status.get("succeeded", 0),
            "failed": by_status.get("failed", 0),
            "last_at": last_edit_at,
        },
        "ledger": [
            {
                "id": row.id,
                "delta": row.delta,
                "reason": row.reason,
                "balance_after": row.balance_after,
                "edit_id": row.edit_id,
                "note": note,
                "actor": actor,
                "created_at": row.created_at,
            }
            for row, note, actor in ledger_rows
        ],
        "audit": [
            {
                "id": event.id,
                "actor": event.actor,
                "action": event.action,
                "delta": event.delta,
                "detail": event.detail,
                "created_at": event.created_at,
            }
            for event in audit
        ],
    }


async def search(session: AsyncSession, query: str) -> list[dict[str, Any]]:
    """Exact lookup only — an id, or a full email address. Deliberately no
    substring search over emails: this is a support tool for a named user,
    not a way to browse the user base."""
    needle = query.strip()
    if not needle:
        return []
    results: list[dict[str, Any]] = []
    device = await session.get(Device, needle)
    if device is not None:
        results.append({"kind": OwnerKind.DEVICE, "id": device.id, "label": device.platform})
    users = (
        await session.execute(
            select(User)
            .where(or_(User.id == needle, func.lower(User.email) == needle.lower()))
            .limit(10)
        )
    ).scalars()
    for user in users:
        results.append(
            {
                "kind": OwnerKind.USER,
                "id": user.id,
                "label": mask_email(user.email) or user.provider,
            }
        )
    return results


DIRECTORY_MAX_LIMIT = 100
DIRECTORY_SORTS = {"last_seen", "created", "balance", "edits"}
HARDWARE = {"any", "device", "simulator", "unknown"}


def _hardware(is_simulator: bool | None) -> str:
    return "unknown" if is_simulator is None else "simulator" if is_simulator else "device"


def _account_devices() -> Any:
    """(user_id, device_id) for every device an account has used: the
    `account_devices` row written at each sign-in, plus — for sign-ins that
    predate that table — the migration pair (both halves) and any edit the
    account paid for from that device."""
    return union(
        select(
            CreditLedger.user_id.label("user_id"), CreditLedger.external_ref.label("device_id")
        ).where(
            CreditLedger.reason == LedgerReason.DEVICE_MIGRATION,
            CreditLedger.user_id.is_not(None),
        ),
        select(
            CreditLedger.external_ref.label("user_id"), CreditLedger.device_id.label("device_id")
        ).where(
            CreditLedger.reason == LedgerReason.DEVICE_MIGRATION,
            CreditLedger.device_id.is_not(None),
        ),
        select(Edit.credit_owner_user_id.label("user_id"), Edit.device_id.label("device_id")).where(
            Edit.credit_owner_user_id.is_not(None)
        ),
        select(AccountDevice.user_id.label("user_id"), AccountDevice.device_id.label("device_id")),
    ).subquery("account_devices")


async def directory(
    session: AsyncSession,
    *,
    kind: str = "all",
    query: str = "",
    hardware: str = "any",
    sort: str = "last_seen",
    descending: bool = True,
    limit: int = 25,
    offset: int = 0,
) -> dict[str, Any]:
    """One row per person: every signed-in account, with the devices it has
    used folded into it, plus every device that has never signed in.

    `kind` is `all`, `user` (signed-in accounts) or `device` (devices with no
    account). Filtering (`query` over id, alias, email, platform, model and tag —
    and, for an account, its devices' ids, platforms and models), `hardware`
    (`device` / `simulator` / `unknown`), sorting and paging all happen in
    SQL, so the browser only ever holds one page. Emails stay masked."""
    limit = max(1, min(limit, DIRECTORY_MAX_LIMIT))
    offset = max(0, offset)
    if sort not in DIRECTORY_SORTS:
        sort = "last_seen"
    if hardware not in HARDWARE:
        hardware = "any"

    links = _account_devices()
    linked_device_ids = select(links.c.device_id).where(links.c.device_id.is_not(None))

    def balance_of(column: Any) -> Any:
        return (
            select(func.coalesce(func.sum(CreditLedger.delta), 0))
            .where(column)
            .correlate_except(CreditLedger)
            .scalar_subquery()
        )

    def alias_of(kind: str, column: Any) -> Any:
        return (
            select(OwnerAlias.alias)
            .where(OwnerAlias.owner_kind == kind, OwnerAlias.owner_id == column)
            .correlate_except(OwnerAlias)
            .scalar_subquery()
        )

    user_device_ids = select(links.c.device_id).where(links.c.user_id == User.id)
    device_seen = (
        select(func.max(Device.last_seen_at))
        .where(Device.id.in_(user_device_ids))
        .correlate(User)
        .scalar_subquery()
    )
    parts = []
    if kind in ("all", "device"):
        parts.append(
            select(
                literal(OwnerKind.DEVICE.value).label("kind"),
                Device.id.label("id"),
                alias_of(OwnerKind.DEVICE.value, Device.id).label("alias"),
                cast(null(), String(320)).label("email"),
                Device.platform.label("platform"),
                Device.model.label("model"),
                Device.is_simulator.label("is_simulator"),
                Device.created_at.label("created_at"),
                Device.last_seen_at.label("last_seen_at"),
                Device.subscribed.label("subscribed"),
                Device.subscription_expires_at.label("subscription_expires_at"),
                balance_of(CreditLedger.device_id == Device.id).label("balance"),
                select(func.count(Edit.id))
                .where(Edit.device_id == Device.id)
                .correlate_except(Edit)
                .scalar_subquery()
                .label("edits"),
            ).where(Device.id.not_in(linked_device_ids))
        )
    if kind in ("all", "user"):
        parts.append(
            select(
                literal(OwnerKind.USER.value).label("kind"),
                User.id.label("id"),
                alias_of(OwnerKind.USER.value, User.id).label("alias"),
                User.email.label("email"),
                cast(null(), String(16)).label("platform"),
                cast(null(), String(64)).label("model"),
                cast(null(), Boolean).label("is_simulator"),
                User.created_at.label("created_at"),
                case((device_seen > User.last_seen_at, device_seen), else_=User.last_seen_at).label(
                    "last_seen_at"
                ),
                User.subscribed.label("subscribed"),
                User.subscription_expires_at.label("subscription_expires_at"),
                balance_of(CreditLedger.user_id == User.id).label("balance"),
                select(func.count(Edit.id))
                .where(
                    or_(Edit.credit_owner_user_id == User.id, Edit.device_id.in_(user_device_ids))
                )
                .correlate_except(Edit)
                .scalar_subquery()
                .label("edits"),
            )
        )
    if not parts:
        return {"total": 0, "limit": limit, "offset": offset, "owners": []}
    owners = (union_all(*parts) if len(parts) > 1 else parts[0]).subquery("owners")

    def account_has_device(*conditions: Any) -> Any:
        return (
            select(Device.id)
            .join(links, links.c.device_id == Device.id)
            .where(links.c.user_id == owners.c.id, *conditions)
            .exists()
        )

    filtered = select(owners)
    needle = query.strip().lower()
    if needle:
        pattern = f"%{needle}%"
        tagged = select(AdminTag.id).where(
            AdminTag.owner_kind == owners.c.kind,
            AdminTag.owner_id == owners.c.id,
            func.lower(AdminTag.label).like(pattern),
        )
        filtered = filtered.where(
            or_(
                func.lower(owners.c.id).like(pattern),
                func.lower(func.coalesce(owners.c.alias, "")).like(pattern),
                func.lower(func.coalesce(owners.c.email, "")).like(pattern),
                func.lower(func.coalesce(owners.c.platform, "")).like(pattern),
                func.lower(func.coalesce(owners.c.model, "")).like(pattern),
                tagged.exists(),
                and_(
                    owners.c.kind == OwnerKind.USER.value,
                    account_has_device(
                        or_(
                            func.lower(Device.id).like(pattern),
                            func.lower(Device.platform).like(pattern),
                            func.lower(func.coalesce(Device.model, "")).like(pattern),
                        )
                    ),
                ),
            )
        )
    if hardware != "any":
        wanted = (
            Device.is_simulator.is_(None)
            if hardware == "unknown"
            else Device.is_simulator.is_(hardware == "simulator")
        )
        own = (
            owners.c.is_simulator.is_(None)
            if hardware == "unknown"
            else owners.c.is_simulator.is_(hardware == "simulator")
        )
        filtered = filtered.where(
            or_(
                and_(owners.c.kind == OwnerKind.DEVICE.value, own),
                and_(owners.c.kind == OwnerKind.USER.value, account_has_device(wanted)),
            )
        )
    total = (
        await session.execute(select(func.count()).select_from(filtered.subquery()))
    ).scalar_one()

    column = {
        "last_seen": owners.c.last_seen_at,
        "created": owners.c.created_at,
        "balance": owners.c.balance,
        "edits": owners.c.edits,
    }[sort]
    ordering = column.desc() if descending else column.asc()
    page = (
        await session.execute(filtered.order_by(ordering, owners.c.id).limit(limit).offset(offset))
    ).all()

    tags: dict[tuple[str, str], list[str]] = {}
    devices_of: dict[str, list[dict[str, Any]]] = {}
    if page:
        ids = [row.id for row in page]
        for tag in (
            await session.execute(
                select(AdminTag).where(AdminTag.owner_id.in_(ids)).order_by(AdminTag.created_at)
            )
        ).scalars():
            tags.setdefault((tag.owner_kind, tag.owner_id), []).append(tag.label)
        user_ids = [row.id for row in page if row.kind == OwnerKind.USER.value]
        if user_ids:
            for user_id, device in await session.execute(
                select(links.c.user_id, Device)
                .join(Device, Device.id == links.c.device_id)
                .where(links.c.user_id.in_(user_ids))
                .order_by(Device.last_seen_at.desc())
            ):
                devices_of.setdefault(user_id, []).append(_device_view(device))
            device_aliases = await aliases.aliases_for(
                session,
                [(OwnerKind.DEVICE.value, d["id"]) for ds in devices_of.values() for d in ds],
            )
            for ds in devices_of.values():
                for d in ds:
                    d["alias"] = device_aliases.get((OwnerKind.DEVICE.value, d["id"]))

    now = datetime.now(UTC)
    rows = []
    for row in page:
        if row.kind == OwnerKind.USER.value:
            devices = devices_of.get(row.id, [])
            kinds = {device["hardware"] for device in devices}
            hardware_label = kinds.pop() if len(kinds) == 1 else "mixed" if kinds else "unknown"
            platforms = sorted({device["platform"] for device in devices})
            email = mask_email(row.email)
        else:
            devices = []
            hardware_label = _hardware(row.is_simulator)
            platforms = [row.platform]
            email = None
        rows.append(
            {
                "kind": row.kind,
                "id": row.id,
                "alias": row.alias,
                "email": email,
                "platforms": platforms,
                "hardware": hardware_label,
                "model": row.model,
                "devices": devices,
                "subscribed": bool(row.subscribed)
                and (row.subscription_expires_at is None or row.subscription_expires_at > now),
                "balance": int(row.balance or 0),
                "edits": int(row.edits or 0),
                "tags": tags.get((row.kind, row.id), []),
                "created_at": row.created_at,
                "last_seen_at": row.last_seen_at,
            }
        )
    return {"total": total, "limit": limit, "offset": offset, "owners": rows}


def _device_view(device: Device) -> dict[str, Any]:
    return {
        "id": device.id,
        "platform": device.platform,
        "hardware": _hardware(device.is_simulator),
        "model": device.model,
        "os_version": device.os_version,
        "last_seen_at": device.last_seen_at,
    }


_IMAGE_TYPES = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


def _content_type(key: str, declared: str | None = None) -> str:
    return declared or _IMAGE_TYPES.get(key.rsplit(".", 1)[-1].lower(), "application/octet-stream")


async def _edit_images(session: AsyncSession, edit: Edit) -> list[dict[str, Any]]:
    """The edit's images in the order the model saw them: source, then each
    reference, then the result. `key`/`content_type` are internal — the
    router strips them before anything leaves the service."""
    images: list[dict[str, Any]] = []
    source = await session.get(Version, edit.source_version_id)
    if source is not None:
        images.append(
            {
                "id": source.id,
                "role": "source",
                "available": source.objects_purged_at is None,
                "key": source.storage_key,
                "content_type": _content_type(source.storage_key),
            }
        )
    for asset_id in edit.reference_asset_ids or []:
        asset = await session.get(Asset, asset_id)
        if asset is not None:
            images.append(
                {
                    "id": asset.id,
                    "role": "reference",
                    "available": asset.objects_purged_at is None,
                    "key": asset.storage_key,
                    "content_type": _content_type(asset.storage_key, asset.mime_type),
                }
            )
    if edit.result_version_id:
        result = await session.get(Version, edit.result_version_id)
        if result is not None:
            images.append(
                {
                    "id": result.id,
                    "role": "result",
                    "available": result.objects_purged_at is None,
                    "key": result.storage_key,
                    "content_type": _content_type(result.storage_key),
                }
            )
    return images


async def edit_content(session: AsyncSession, edit_id: str, *, actor: str) -> dict[str, Any]:
    """What a generation actually contained — the prompt and its images —
    for content moderation. Every view is audited, because this is the one
    operator path that reads a user's photographs and words."""
    edit = await session.get(Edit, edit_id)
    if edit is None:
        raise AdminActionError(404, "That generation no longer exists (deleted or never stored).")
    session.add(
        AdminAuditEvent(
            id=new_id(),
            actor=actor,
            action="content_viewed",
            owner_kind=OwnerKind.DEVICE,
            owner_id=edit.device_id,
            detail=f"generation {edit.id}",
        )
    )
    await session.flush()
    images = await _edit_images(session, edit)
    return {
        "edit_id": edit.id,
        "device_id": edit.device_id,
        "status": edit.status,
        "prompt": edit.user_intent,
        "reference_role": edit.reference_role,
        "had_mask": edit.mask_json is not None,
        "created_at": edit.created_at,
        "images": [
            {"id": image["id"], "role": image["role"], "available": image["available"]}
            for image in images
        ],
    }


async def edit_image(
    session: AsyncSession, store: ObjectStore, edit_id: str, image_id: str
) -> tuple[bytes, str]:
    """One of this edit's images, by id. An id that is not one of the edit's
    own images is refused, so the route cannot be used to read arbitrary
    objects."""
    edit = await session.get(Edit, edit_id)
    if edit is None:
        raise AdminActionError(404, "That generation no longer exists.")
    image = next((i for i in await _edit_images(session, edit) if i["id"] == image_id), None)
    if image is None:
        raise AdminActionError(404, "That image is not part of this generation.")
    try:
        return await store.get_bytes(image["key"]), image["content_type"]
    except ObjectNotFound as missing:
        raise AdminActionError(
            410, "This image is no longer stored (free-tier retention removed it)."
        ) from missing


async def adjust_credits(
    session: AsyncSession,
    settings: Settings,
    owner: OwnerRef,
    *,
    delta: int,
    note: str,
    idempotency_key: str,
    actor: str,
    expected_balance: int | None = None,
) -> dict[str, Any]:
    """Add (positive `delta`) or remove (negative) credits with a reason.

    `expected_balance` is the optimistic-concurrency check behind the
    dashboard's "set balance to N": the operator computed the delta from a
    number they saw, so if the balance moved since, refuse rather than land
    somewhere nobody chose.
    """
    if delta == 0:
        raise AdminActionError(400, "The adjustment must change the balance.")
    if abs(delta) > settings.admin_max_credit_adjustment:
        raise AdminActionError(
            400,
            f"A single adjustment is limited to ±{settings.admin_max_credit_adjustment} credits.",
        )
    await require_owner(session, owner)
    external_ref = f"admin:{idempotency_key}"

    replay = await _existing_adjustment(session, external_ref)
    if replay is not None:
        return _replayed(replay, owner, delta)

    credit_owner = owner.credit_owner
    await credits.lock_owner(session, credit_owner)
    before = await credits.balance(session, credit_owner)
    if expected_balance is not None and expected_balance != before:
        raise AdminActionError(
            409,
            f"The balance changed to {before} since it was loaded. Reload and try again.",
        )
    after = before + delta
    if after < 0:
        raise AdminActionError(
            409, f"That would make the balance negative (it is currently {before})."
        )

    ledger = CreditLedger(
        id=new_id(),
        device_id=credit_owner.device_id,
        user_id=credit_owner.user_id,
        delta=delta,
        reason=LedgerReason.MANUAL_ADJUSTMENT,
        external_ref=external_ref,
        balance_after=after,
    )
    savepoint = await session.begin_nested()
    try:
        session.add(ledger)
        session.add(
            AdminAuditEvent(
                id=new_id(),
                actor=actor,
                action="credit_adjustment",
                owner_kind=owner.kind,
                owner_id=owner.id,
                delta=delta,
                detail=note,
                ledger_id=ledger.id,
            )
        )
        await savepoint.commit()
    except IntegrityError:
        # A concurrent retry with the same key won the insert.
        await savepoint.rollback()
        replay = await _existing_adjustment(session, external_ref)
        if replay is None:  # pragma: no cover — the constraint says it exists
            raise
        return _replayed(replay, owner, delta)
    return {"ledger_id": ledger.id, "delta": delta, "balance": after, "replayed": False}


async def _existing_adjustment(session: AsyncSession, external_ref: str) -> CreditLedger | None:
    return (
        await session.execute(
            select(CreditLedger).where(
                CreditLedger.reason == LedgerReason.MANUAL_ADJUSTMENT,
                CreditLedger.external_ref == external_ref,
            )
        )
    ).scalar_one_or_none()


def _replayed(row: CreditLedger, owner: OwnerRef, delta: int) -> dict[str, Any]:
    owner_id = row.user_id if owner.kind == OwnerKind.USER else row.device_id
    if owner_id != owner.id or row.delta != delta:
        raise AdminActionError(409, "That idempotency key was already used for another change.")
    return {"ledger_id": row.id, "delta": row.delta, "balance": row.balance_after, "replayed": True}


async def rename(
    session: AsyncSession, owner: OwnerRef, *, alias: str, actor: str
) -> dict[str, Any]:
    """Set an operator-chosen alias. Unique regardless of case and spacing."""
    await require_owner(session, owner)
    alias = " ".join(alias.split())
    if not aliases.ALIAS_PATTERN.match(alias):
        raise AdminActionError(
            400,
            "Aliases are 2-40 characters: letters, digits, spaces, and . _ ' - "
            "(starting with a letter or digit).",
        )
    key = aliases.alias_key(alias)
    taken = (
        await session.execute(select(OwnerAlias).where(OwnerAlias.alias_key == key))
    ).scalar_one_or_none()
    if taken is not None and (taken.owner_kind, taken.owner_id) != (owner.kind, owner.id):
        other = "account" if taken.owner_kind == OwnerKind.USER.value else "device"
        raise AdminActionError(409, f"“{alias}” is already used by another {other}.")
    current = await aliases.get(session, owner.kind, owner.id)
    previous = current.alias if current else None
    if current is None:
        current = OwnerAlias(owner_kind=owner.kind, owner_id=owner.id, alias=alias, alias_key=key)
        session.add(current)
    current.alias, current.alias_key, current.set_by = alias, key, actor
    current.updated_at = datetime.now(UTC)
    session.add(
        AdminAuditEvent(
            id=new_id(),
            actor=actor,
            action="alias_changed",
            owner_kind=owner.kind,
            owner_id=owner.id,
            detail=f"{previous} → {alias}" if previous else alias,
        )
    )
    try:
        await session.flush()
    except IntegrityError as clash:  # a concurrent rename took it first
        raise AdminActionError(409, f"“{alias}” is already used.") from clash
    return {"kind": owner.kind, "id": owner.id, "alias": alias}


async def labels_for_devices(session: AsyncSession, device_ids: list[str]) -> dict[str, Any]:
    """For generation rows (which carry a device id): who each device is —
    the signed-in account it belongs to if any, else the device itself —
    with that identity's alias, so the dashboard names rows the same way the
    directory does."""
    device_ids = sorted(set(device_ids))[: DIRECTORY_MAX_LIMIT * 2]
    if not device_ids:
        return {}
    links = _account_devices()
    owner_of: dict[str, str] = {}
    for user_id, device_id in await session.execute(
        select(links.c.user_id, links.c.device_id).where(links.c.device_id.in_(device_ids))
    ):
        owner_of.setdefault(device_id, user_id)
    users = {
        user.id: user
        for user in (
            await session.execute(select(User).where(User.id.in_(set(owner_of.values()))))
        ).scalars()
    }
    keys = [(OwnerKind.DEVICE.value, d) for d in device_ids] + [
        (OwnerKind.USER.value, u) for u in users
    ]
    names = await aliases.aliases_for(session, keys)
    labels: dict[str, Any] = {}
    for device_id in device_ids:
        user = users.get(owner_of.get(device_id, ""))
        if user is not None:
            labels[device_id] = {
                "owner_kind": OwnerKind.USER.value,
                "owner_id": user.id,
                "alias": names.get((OwnerKind.USER.value, user.id)),
                "email": mask_email(user.email),
            }
        else:
            labels[device_id] = {
                "owner_kind": OwnerKind.DEVICE.value,
                "owner_id": device_id,
                "alias": names.get((OwnerKind.DEVICE.value, device_id)),
                "email": None,
            }
    return labels


async def add_tag(
    session: AsyncSession, owner: OwnerRef, *, label: str, note: str | None, actor: str
) -> dict[str, Any]:
    await require_owner(session, owner)
    label = label.strip().lower()
    if not TAG_LABEL.match(label):
        raise AdminActionError(
            400, "Tags are 1-32 lowercase letters, digits, hyphens or underscores."
        )
    if label == SANDBOX_TESTER_TAG:
        # Makes free test-card purchases count as real ones in production.
        raise AdminActionError(
            400,
            f"'{SANDBOX_TESTER_TAG}' is set with `python -m app.cli sandbox-tester`, not as a tag.",
        )
    if label == COMP_PRO_TAG:
        # This tag is a free subscription, not a label (services/purchases.py);
        # only `app.cli`, which writes it directly, may set it.
        raise AdminActionError(
            400, f"'{COMP_PRO_TAG}' is set with `python -m app.cli comp-pro`, not as a tag."
        )
    existing = (
        await session.execute(
            select(AdminTag).where(
                AdminTag.owner_kind == owner.kind,
                AdminTag.owner_id == owner.id,
                AdminTag.label == label,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return _tag_view(existing)

    tag = AdminTag(
        id=new_id(),
        owner_kind=owner.kind,
        owner_id=owner.id,
        label=label,
        note=note or None,
        created_by=actor,
    )
    session.add(tag)
    session.add(
        AdminAuditEvent(
            id=new_id(),
            actor=actor,
            action="tag_added",
            owner_kind=owner.kind,
            owner_id=owner.id,
            detail=f"{label}: {note}" if note else label,
        )
    )
    await session.flush()
    return _tag_view(tag)


async def remove_tag(session: AsyncSession, tag_id: str, *, actor: str) -> None:
    tag = await session.get(AdminTag, tag_id)
    if tag is None:
        raise AdminActionError(404, "That tag no longer exists.")
    session.add(
        AdminAuditEvent(
            id=new_id(),
            actor=actor,
            action="tag_removed",
            owner_kind=tag.owner_kind,
            owner_id=tag.owner_id,
            detail=tag.label,
        )
    )
    await session.delete(tag)
    await session.flush()


async def list_tags(session: AsyncSession) -> list[dict[str, Any]]:
    """Every tag, newest first, bounded — small enough for the dashboard to
    hold in memory and badge its generation rows with."""
    tags = (
        await session.execute(
            select(AdminTag).order_by(AdminTag.created_at.desc()).limit(_TAG_LIST_LIMIT)
        )
    ).scalars()
    return [_tag_view(tag) for tag in tags]


async def forget_device(session: AsyncSession, device_id: str) -> None:
    """Account deletion's share of operator data: the device's tags go, and
    free-text reasons naming it are cleared. The audit rows themselves stay —
    like the ledger they describe, they are the financial trail."""
    await _forget_owner(session, OwnerKind.DEVICE, device_id)


async def forget_user(session: AsyncSession, user_id: str) -> None:
    """`forget_device`, for a signed-in account being deleted."""
    await _forget_owner(session, OwnerKind.USER, user_id)


async def _forget_owner(session: AsyncSession, kind: OwnerKind, owner_id: str) -> None:
    tags = await session.execute(
        select(AdminTag).where(AdminTag.owner_kind == kind, AdminTag.owner_id == owner_id)
    )
    for tag in tags.scalars():
        await session.delete(tag)
    alias = await session.get(OwnerAlias, (kind.value, owner_id))
    if alias is not None:
        await session.delete(alias)
    await session.execute(
        update(AdminAuditEvent)
        .where(AdminAuditEvent.owner_kind == kind, AdminAuditEvent.owner_id == owner_id)
        .values(detail=None)
        .execution_options(synchronize_session=False)
    )
