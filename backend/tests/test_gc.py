"""The retention sweep.

plan/06-milestone-2-backend.md §8.4's three windows. These tests exist because
the previous implementation of all three was a sentence in a code comment, and
the failure mode of that is invisible: nothing breaks, storage just grows for
months until somebody reads a bill.

Every test drives `now` explicitly rather than sleeping, and each one checks
both halves — the row and the bytes — because the whole reason this is a sweep
rather than a bucket lifecycle rule is that the two have to move together.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import (
    Asset,
    AttestChallenge,
    Device,
    Edit,
    EditStatusValue,
    Project,
    Version,
    VersionKind,
)
from app.ids import new_id
from app.services import gc
from app.services.projects import append_version, truncate_after
from app.storage.keys import derivative_key, incoming_key
from app.storage.local import LocalObjectStore
from tests.conftest import make_jpeg


async def _make_uncommitted_asset(
    session: AsyncSession,
    store: LocalObjectStore,
    device_id: str,
    *,
    created_at: datetime,
) -> Asset:
    asset_id = new_id()
    key = incoming_key(device_id, asset_id, "jpg")
    await store.put_bytes(key, make_jpeg(40, 30), "image/jpeg")
    asset = Asset(
        id=asset_id,
        device_id=device_id,
        storage_key=key,
        declared_mime_type="image/jpeg",
        declared_byte_size=1234,
        declared_width=40,
        declared_height=30,
        created_at=created_at,
    )
    session.add(asset)
    await session.flush()
    return asset


# ------------------------------------------------------------------ uploads
#
# Images go, metadata stays: past the window an upload's object is deleted and
# its row is kept with `objects_purged_at` set.


async def test_abandoned_upload_past_the_window_loses_its_object_but_keeps_its_row(
    session: AsyncSession, store: LocalObjectStore, settings: Settings, device_id: str
) -> None:
    now = datetime.now(UTC)
    asset = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(hours=48)
    )
    key = asset.storage_key
    assert await store.head(key) is not None

    result = await gc.collect_expired_uploads(session, store, settings, now=now)
    await session.commit()

    assert result.uploads_purged == 1
    assert result.objects_failed == 0
    assert await store.head(key) is None
    kept = await session.get(Asset, asset.id)
    assert kept is not None
    assert kept.objects_purged_at == now


async def test_upload_inside_the_window_is_left_alone(
    session: AsyncSession, store: LocalObjectStore, settings: Settings, device_id: str
) -> None:
    now = datetime.now(UTC)
    asset = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(hours=1)
    )

    result = await gc.collect_expired_uploads(session, store, settings, now=now)

    assert result.uploads_purged == 0
    assert await store.head(asset.storage_key) is not None
    assert asset.objects_purged_at is None


async def test_committed_free_tier_upload_is_purged_and_not_repeated(
    session: AsyncSession, store: LocalObjectStore, settings: Settings, device_id: str
) -> None:
    """A committed upload — a project's source (already copied into the version
    prefix) or a reference photo — is deleted too once past the window."""
    now = datetime.now(UTC)
    asset = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(days=3)
    )
    asset.committed_at = now - timedelta(days=3)
    await session.flush()

    first = await gc.collect_expired_uploads(session, store, settings, now=now)
    again = await gc.collect_expired_uploads(session, store, settings, now=now)

    assert first.uploads_purged == 1
    assert again.uploads_purged == 0
    assert await store.head(asset.storage_key) is None
    assert (await session.get(Asset, asset.id)).committed_at is not None


async def test_subscribers_committed_uploads_are_kept(
    session: AsyncSession, store: LocalObjectStore, settings: Settings, device_id: str
) -> None:
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    device.subscribed = True
    device.subscription_expires_at = now + timedelta(days=10)
    asset = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(days=3)
    )
    asset.committed_at = now - timedelta(days=3)
    await session.flush()

    result = await gc.collect_expired_uploads(session, store, settings, now=now)

    assert result.uploads_purged == 0
    assert await store.head(asset.storage_key) is not None


async def test_a_reference_photo_an_in_flight_edit_needs_is_kept(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    now = datetime.now(UTC)
    project, original = project_with_original
    asset = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(days=3)
    )
    asset.committed_at = now - timedelta(days=3)
    session.add(
        Edit(
            id=new_id(),
            device_id=device_id,
            project_id=project.id,
            source_version_id=original.id,
            idempotency_key=new_id(),
            user_intent="swap the person",
            reference_asset_ids=[asset.id],
            aspect_ratio="4:3",
            image_size="1K",
            status=EditStatusValue.RUNNING,
        )
    )
    await session.flush()

    result = await gc.collect_expired_uploads(session, store, settings, now=now)

    assert result.uploads_purged == 0
    assert await store.head(asset.storage_key) is not None


# --------------------------------------------------------- unretained versions
#
# 04 §8.1 decision D8: cloud storage is a subscription benefit, not a fixed
# object lifetime. `device_id` / `project_with_original` build a
# never-subscribed device by default (`Device.subscribed` defaults to
# `False`), so most of these tests only need to mutate that device's
# subscription fields via `session.get(Device, device_id)` — the same
# pattern `test_account_deletion.py` already uses — rather than a bespoke
# device-building helper.


async def test_a_currently_subscribed_devices_live_version_is_never_swept(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """The marketed benefit: every version stays in the cloud for as long as
    the subscription is active, however old it is."""
    _project, original = project_with_original
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    device.subscribed = True
    device.subscription_expires_at = now + timedelta(days=10)
    original.created_at = now - timedelta(days=400)
    assert original.pruned_at is None
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)

    assert result.version_objects_purged == 0
    assert await store.head(original.storage_key) is not None
    assert original.objects_purged_at is None


async def test_a_currently_subscribed_devices_pruned_version_is_never_swept(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    _project, original = project_with_original
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    device.subscribed = True
    device.subscription_expires_at = now + timedelta(days=10)
    original.created_at = now - timedelta(days=400)
    original.pruned_at = now - timedelta(days=399)
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)

    assert result.version_objects_purged == 0
    assert await store.head(original.storage_key) is not None


async def test_never_subscribed_devices_live_version_past_the_free_ttl_is_swept(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    project_with_original: tuple[Project, Version],
) -> None:
    """No persistent storage on the free tier — and unlike the collector this
    replaces, that reaches the *live* version too, not only pruned ones."""
    _project, original = project_with_original
    now = datetime.now(UTC)
    original.created_at = now - timedelta(hours=settings.gc_free_tier_version_ttl_h + 1)
    assert original.pruned_at is None
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)
    await session.commit()

    assert result.version_objects_purged == 1
    assert await store.head(original.storage_key) is None
    assert await session.get(Version, original.id) is not None
    assert original.objects_purged_at is not None


async def test_never_subscribed_devices_live_version_inside_the_free_ttl_is_left_alone(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    project_with_original: tuple[Project, Version],
) -> None:
    _project, original = project_with_original
    now = datetime.now(UTC)
    original.created_at = now - timedelta(hours=1)
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)

    assert result.version_objects_purged == 0
    assert await store.head(original.storage_key) is not None


async def test_never_subscribed_devices_pruned_version_and_its_derivatives_are_swept(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """The asymmetry is the point: `edits.source_version_id` is a real foreign
    key, so the row has to outlive its bytes. Both derivatives go with the
    master, same as the collector this replaces already did."""
    project, original = project_with_original
    edited = await append_version(
        session,
        store,
        project=project,
        parent=original,
        kind=VersionKind.AI_EDIT,
        label="golden hour",
        image=make_jpeg(project.source_width, project.source_height),
        width=project.source_width,
        height=project.source_height,
    )
    await session.commit()

    full_key = edited.storage_key
    thumb = derivative_key(device_id, project.id, edited.id, "thumb")
    card = derivative_key(device_id, project.id, edited.id, "card")
    assert await store.head(full_key) is not None
    assert await store.head(thumb) is not None

    # Truncate back to the original, then age the truncated version's
    # `created_at` — not `pruned_at`, which no longer drives this sweep —
    # past the free-tier window.
    await truncate_after(session, project, original)
    now = datetime.now(UTC)
    edited.created_at = now - timedelta(hours=settings.gc_free_tier_version_ttl_h + 1)
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)
    await session.commit()

    assert result.version_objects_purged == 1
    assert await store.head(full_key) is None
    assert await store.head(thumb) is None
    assert await store.head(card) is None
    assert await session.get(Version, edited.id) is not None
    assert edited.objects_purged_at is not None


async def test_a_lapsed_devices_version_made_while_subscribed_keeps_its_grace_period(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """Still inside the resubscribe-grace window — cancelling ten days ago
    must not be irreversible today."""
    _project, original = project_with_original
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    # `subscribed` is left `True` on purpose: a device between RevenueCat
    # syncs can have a stale `True` alongside an already-past expiry, and the
    # sweep has to see through that rather than trust the column alone (see
    # `gc._is_subscribed_at`).
    device.subscribed = True
    device.subscription_expires_at = now - timedelta(days=10)
    original.created_at = device.subscription_expires_at - timedelta(days=5)
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)

    assert result.version_objects_purged == 0
    assert await store.head(original.storage_key) is not None


async def test_a_lapsed_devices_version_made_while_subscribed_is_swept_once_grace_ends(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    _project, original = project_with_original
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    device.subscribed = True
    device.subscription_expires_at = now - timedelta(
        days=settings.gc_lapsed_subscription_grace_d + 5
    )
    original.created_at = device.subscription_expires_at - timedelta(days=5)
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)
    await session.commit()

    assert result.version_objects_purged == 1
    assert await store.head(original.storage_key) is None
    assert original.objects_purged_at is not None


async def test_a_lapsed_devices_version_made_after_it_had_already_lapsed_gets_no_grace(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """A lapsed user spending purchased one-off credits: the generation
    happened after cancellation, so it was never made while paying, and the
    thirty-day grace does not apply — it is on the free-tier clock instead,
    even though the device's `subscription_expires_at` is old."""
    _project, original = project_with_original
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    device.subscribed = True
    device.subscription_expires_at = now - timedelta(
        days=settings.gc_lapsed_subscription_grace_d + 5
    )
    original.created_at = device.subscription_expires_at + timedelta(
        hours=settings.gc_free_tier_version_ttl_h + 1
    )
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)
    await session.commit()

    assert result.version_objects_purged == 1
    assert await store.head(original.storage_key) is None


async def test_a_resubscribed_device_is_not_swept_even_with_an_old_pruned_version(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """`subscription_expires_at` moved back into the future overrides
    everything else, including a pruned version old enough to otherwise be
    past both the free-tier and grace cutoffs from before the resubscribe."""
    _project, original = project_with_original
    now = datetime.now(UTC)
    device = await session.get(Device, device_id)
    assert device is not None
    device.subscribed = True
    device.subscription_expires_at = now + timedelta(days=10)
    original.created_at = now - timedelta(days=200)
    original.pruned_at = now - timedelta(days=100)
    await session.commit()

    result = await gc.collect_unretained_versions(session, store, settings, now=now)

    assert result.version_objects_purged == 0
    assert await store.head(original.storage_key) is not None


async def test_the_unretained_versions_sweep_does_not_repeat_itself(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    project_with_original: tuple[Project, Version],
) -> None:
    """`objects_purged_at` is what stops a nightly job from re-issuing the same
    deletes forever — an idempotent no-op is still a per-object round trip."""
    _project, original = project_with_original
    now = datetime.now(UTC)
    original.created_at = now - timedelta(hours=settings.gc_free_tier_version_ttl_h + 1)
    await session.commit()

    first = await gc.collect_unretained_versions(session, store, settings, now=now)
    await session.commit()
    second = await gc.collect_unretained_versions(session, store, settings, now=now)

    assert first.version_objects_purged == 1
    assert second.version_objects_purged == 0
    assert second.objects_deleted == 0


# ------------------------------------------------------------- challenge rows


async def test_expired_challenges_are_deleted(session: AsyncSession, settings: Settings) -> None:
    now = datetime.now(UTC)
    session.add(
        AttestChallenge(
            id=new_id(),
            nonce=new_id(),
            created_at=now - timedelta(days=3),
            expires_at=now - timedelta(days=3) + timedelta(seconds=120),
        )
    )
    session.add(
        AttestChallenge(
            id=new_id(),
            nonce=new_id(),
            created_at=now,
            expires_at=now + timedelta(seconds=120),
        )
    )
    await session.commit()

    result = await gc.collect_spent_challenges(session, settings, now=now)
    await session.commit()

    assert result.challenges_deleted == 1
    remaining = (await session.execute(select(func.count(AttestChallenge.id)))).scalar_one()
    assert remaining == 1


# ------------------------------------------------------------------- run_all


async def test_run_all_reports_every_collector_in_one_pass(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    now = datetime.now(UTC)
    await _make_uncommitted_asset(session, store, device_id, created_at=now - timedelta(days=2))
    _project, original = project_with_original
    original.created_at = now - timedelta(hours=settings.gc_free_tier_version_ttl_h + 1)
    session.add(
        AttestChallenge(
            id=new_id(),
            nonce=new_id(),
            created_at=now - timedelta(days=5),
            expires_at=now - timedelta(days=5),
        )
    )
    await session.commit()

    result = await gc.run_all(session, store, settings, now=now)
    await session.commit()

    assert result.uploads_purged == 1
    assert result.version_objects_purged == 1
    assert result.challenges_deleted == 1
    assert result.objects_failed == 0


async def test_one_unreachable_object_does_not_abandon_the_rest(
    session: AsyncSession, store: LocalObjectStore, settings: Settings, device_id: str
) -> None:
    """A single bad object must not wedge the backlog behind it — the next run
    would meet the same object and stop in the same place."""
    from app.storage.base import ObjectStoreError

    now = datetime.now(UTC)
    doomed = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(days=2)
    )
    healthy = await _make_uncommitted_asset(
        session, store, device_id, created_at=now - timedelta(days=2)
    )
    await session.commit()

    original_delete = store.delete

    async def flaky_delete(key: str) -> None:
        if key == doomed.storage_key:
            raise ObjectStoreError("bucket said no")
        await original_delete(key)

    store.delete = flaky_delete  # type: ignore[method-assign]
    try:
        result = await gc.collect_expired_uploads(session, store, settings, now=now)
        await session.commit()
    finally:
        store.delete = original_delete  # type: ignore[method-assign]

    assert result.objects_failed == 1
    assert result.objects_deleted == 1
    assert await store.head(healthy.storage_key) is None
    # Only the upload whose object is really gone is stamped; the other stays
    # unstamped so the next sweep retries it rather than stranding it.
    assert result.uploads_purged == 1
    assert (await session.get(Asset, healthy.id)).objects_purged_at == now
    assert (await session.get(Asset, doomed.id)).objects_purged_at is None
    retry = await gc.collect_expired_uploads(session, store, settings, now=now)
    assert retry.uploads_purged == 1
    assert await store.head(doomed.storage_key) is None
