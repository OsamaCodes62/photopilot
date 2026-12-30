"""Regressions for bugs a deployment-readiness audit found in working code.

Each test here corresponds to a defect that passed every existing test, review
and type check, and would have failed only in production. They are collected in
one file rather than scattered because what they have in common is more useful
than what they are about: all three are cases where the thing that made the bug
invisible was the test environment agreeing with the code.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.db.models import Edit, EditStatusValue, LedgerReason, Project, Version
from app.errors import MESSAGE, ErrorCategory
from app.providers.errors import ProviderError, ProviderFailure
from app.schemas import AssetCreate, AttestCreate, EditCreate, ProjectCreate
from app.services import credits
from app.services import edits as edit_service
from app.storage.local import LocalObjectStore
from tests.test_edits_state_machine import StubProvider, _grant_and_create_edit, _stub_result

# --------------------------------------------------------------------------
# 1. A provider rate-limit after the debit must refund, not claim it never
#    charged. FAILURE_MAP said `not_consumed`, which made `_fail` skip the
#    refund while the poll response still told the client "no edit was used".
# --------------------------------------------------------------------------


def test_every_provider_failure_disposition_refunds() -> None:
    """The table-level invariant, asserted directly.

    `FAILURE_MAP` is only ever read from `_terminal_failure`, which runs after
    `create_edit` debited — so a `not_consumed` row anywhere in it is a credit
    kept while reporting otherwise. Asserting the whole table means a future
    row cannot reintroduce the bug in a different failure kind.
    """
    for kind, (_category, disposition) in edit_service.FAILURE_MAP.items():
        assert disposition == "refunded", f"{kind} would keep a debited credit"


async def test_provider_rate_limit_refunds_the_debited_credit(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id
        balance_after_debit = await credits.balance(session, device_id)

    provider = StubProvider(
        error=ProviderError(ProviderFailure.RATE_LIMITED, retryable=True, detail="429 upstream")
    )
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, edit_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.RATE_LIMITED
        # The two halves of the promise: the ledger actually gave it back...
        assert refreshed.credit_refunded is True
        assert (
            await credits.balance(session, device_id) == balance_after_debit + refreshed.credit_cost
        )
        # ...and the row the poll response reads its `credit` field from agrees.
        refund_rows = [
            row
            for row in (await session.execute(_ledger_for(edit_id))).scalars()
            if row.reason == LedgerReason.EDIT_REFUND
        ]
        assert len(refund_rows) == 1


def _ledger_for(edit_id: str):  # type: ignore[no-untyped-def]
    from sqlalchemy import select

    from app.db.models import CreditLedger

    return select(CreditLedger).where(CreditLedger.edit_id == edit_id)


# --------------------------------------------------------------------------
# 2. Unbounded client strings into bounded columns. SQLite ignores a declared
#    VARCHAR width, so these were green forever; Postgres raises
#    StringDataRightTruncation on insert.
# --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "model,field,column_limit",
    [
        (AttestCreate, "key_id", 256),
        (ProjectCreate, "title", 200),
        (EditCreate, "source_version_id", 64),
    ],
)
def test_client_strings_are_bounded_at_or_below_their_column(
    model: type, field: str, column_limit: int
) -> None:
    """A schema field that outlives its column is a production-only 500."""
    constraint = model.model_fields[field]
    limit = next(
        (m.max_length for m in constraint.metadata if getattr(m, "max_length", None)),
        None,
    )
    assert limit is not None, f"{model.__name__}.{field} has no max_length"
    assert limit <= column_limit


def test_attest_payload_is_bounded() -> None:
    """`attestation` is never stored, but it is base64-decoded and CBOR-parsed
    on an unauthenticated endpoint before anything else runs."""
    limit = next(
        m.max_length
        for m in AttestCreate.model_fields["attestation"].metadata
        if getattr(m, "max_length", None)
    )
    assert limit <= 32_768


def test_column_widths_match_what_the_schemas_promise() -> None:
    """Reads the widths off the mapped columns rather than restating them, so
    widening a column without revisiting its schema bound shows up here."""
    device_cols = {c.name: c for c in inspect(Version).persist_selectable.columns}
    assert device_cols["storage_key"].type.length == 512

    project_cols = {c.name: c for c in inspect(Project).persist_selectable.columns}
    assert project_cols["title"].type.length == 200

    edit_cols = {c.name: c for c in inspect(Edit).persist_selectable.columns}
    assert edit_cols["idempotency_key"].type.length == 128


async def test_over_long_idempotency_key_is_rejected_as_invalid_request(client) -> None:  # type: ignore[no-untyped-def]
    """The header is bounded at the route, so the caller gets a 400 rather than
    a 500 from the database (or, on SQLite, silent success)."""
    from tests.test_api_integration import (
        _attest,
        _create_project,
        _upload_committed_asset,
    )

    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original = project["versions"][0]

    response = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": original["id"], "prompt": "hello"},
        headers={**headers, "Idempotency-Key": "k" * 129},
    )
    assert response.status_code == 400
    assert response.json()["error"]["category"] == "invalid_request"


# --------------------------------------------------------------------------
# 3. HEIC was accepted as a declared mime and then always refused at commit,
#    spending a presign and a full upload to deliver a rejection the first
#    response could have carried.
# --------------------------------------------------------------------------


def test_declared_mime_types_are_exactly_what_the_pipeline_can_decode() -> None:
    from app.routers.assets import DECODABLE, EXTENSION

    declared = set(AssetCreate.model_fields["mime_type"].annotation.__args__)  # type: ignore[union-attr]
    assert declared == DECODABLE
    assert set(EXTENSION) == DECODABLE


async def test_heic_is_refused_at_declaration_not_after_the_upload(client) -> None:  # type: ignore[no-untyped-def]
    from tests.test_api_integration import _attest

    headers = await _attest(client)
    response = await client.post(
        "/v1/assets",
        json={"mime_type": "image/heic", "byte_size": 1000, "width": 100, "height": 100},
        headers=headers,
    )
    assert response.status_code == 400
    assert response.json()["error"]["category"] == "invalid_request"


async def test_heic_bytes_under_a_jpeg_declaration_still_fail_at_commit(client) -> None:  # type: ignore[no-untyped-def]
    """The commit-time sniff remains the net for the other case: a caller that
    declared something decodable and uploaded something else."""
    from tests.test_api_integration import _attest

    headers = await _attest(client)
    created = (
        await client.post(
            "/v1/assets",
            json={"mime_type": "image/jpeg", "byte_size": 24, "width": 10, "height": 10},
            headers=headers,
        )
    ).json()
    # A minimal ISO base-media header with a `heic` brand — what `sniff_mime`
    # recognises, and what Pillow cannot open.
    heic_ish = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heicmif1"
    await client.put(created["upload_url"], content=heic_ish)

    committed = await client.post(f"/v1/assets/{created['asset_id']}/commit", headers=headers)
    assert committed.status_code == 400
    assert committed.json()["error"]["category"] == "invalid_request"


# --------------------------------------------------------------------------
# 4. §11 step 12's required leak test, which was specified and never written.
# --------------------------------------------------------------------------

_FORBIDDEN = (
    "gemini",
    "google",
    "generativelanguage",
    "nano",
    "banana",
    "traceback",
    "interaction",
    "sqlalchemy",
    "pydantic",
    "x-goog",
)


async def test_no_error_response_leaks_provider_or_stack_detail(client) -> None:  # type: ignore[no-untyped-def]
    """Every reachable error shape, checked as raw text.

    The guarantee is structural — `ApiErrorBody` lists its fields explicitly,
    `ImageEditResult` forbids extras, and the exception handlers discard
    `ProviderError.detail` — but §11 step 12 asks for it to be asserted, and a
    structural guarantee nobody tests is one a future `dict(**row)` can undo.
    """
    from tests.test_api_integration import _attest

    responses = [
        await client.get("/v1/me"),  # 401, unauthenticated
        await client.get("/v1/projects/does-not-exist"),  # 401 before lookup
    ]

    headers = await _attest(client)
    responses.extend(
        [
            await client.get("/v1/projects/does-not-exist", headers=headers),  # 404
            await client.get("/v1/versions/does-not-exist/export", headers=headers),  # 404
            await client.post(
                "/v1/assets",
                json={
                    "mime_type": "image/jpeg",
                    "byte_size": 13 * 1024 * 1024,
                    "width": 1,
                    "height": 1,
                },
                headers=headers,
            ),  # 413
            await client.post(
                "/v1/assets",
                json={"mime_type": "image/tiff", "byte_size": 10, "width": 1, "height": 1},
                headers=headers,
            ),  # 400, validation
        ]
    )

    for response in responses:
        assert response.status_code >= 400
        body = response.text.lower()
        for needle in _FORBIDDEN:
            assert needle not in body, f"{needle!r} leaked in {response.request.url}: {body[:200]}"
        # And the shape itself stays the one fixed envelope.
        error = response.json()["error"]
        assert set(error) == {"category", "message", "request_id", "retryable", "credit"}
        # Against the table itself, so adding or rewording a category's copy
        # does not silently turn this leak check into a copy assertion.
        assert error["message"] in set(MESSAGE.values())


async def test_failed_edit_poll_carries_no_provider_detail(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """The failure path that actually holds provider text: `ProviderError.detail`
    reaches the log line and must not reach the row the client reads."""
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id

    provider = StubProvider(
        error=ProviderError(
            ProviderFailure.UNAVAILABLE,
            retryable=True,
            detail="generativelanguage.googleapis.com returned 503 for gemini-3.1-flash-image",
        )
    )
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, edit_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        serialised = " ".join(
            str(value) for value in (refreshed.error_category, refreshed.failure_kind)
        ).lower()
        assert "gemini" not in serialised
        assert "generativelanguage" not in serialised


# --------------------------------------------------------------------------
# 5. The reaper's own honesty: an orphaned job refunds rather than stranding a
#    debited credit, which is what makes a rolling deploy survivable.
# --------------------------------------------------------------------------


async def test_orphaned_running_job_is_refunded_on_the_next_startup_sweep(
    session: AsyncSession,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)
    edit.status = EditStatusValue.RUNNING
    edit.created_at = datetime.now(UTC) - edit_service.job_deadline(settings) * 2
    await session.commit()
    balance_before = await credits.balance(session, device_id)

    await edit_service.reap_expired(session, settings)
    await session.commit()

    assert edit.status == EditStatusValue.FAILED
    assert edit.credit_refunded is True
    assert await credits.balance(session, device_id) == balance_before + edit.credit_cost


def test_stub_result_helper_is_shared_not_duplicated() -> None:
    """Guards the import above: these regressions reuse the state-machine
    suite's stub rather than growing a second, drifting copy of it."""
    assert _stub_result().mime_type == "image/jpeg"
