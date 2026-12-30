"""Device attestation — the parts that can be tested without Apple's hardware.

`app/security/attest.py` is the one control standing between a public DNS name
and a bill, and an audit found it at 31% coverage with no test file at all. What
follows covers everything that does not require a genuine App Attest object or
a genuine Play Integrity token: the challenge lifecycle (issue, spend, replay,
expiry), the enforcement switch and its two independent guards, the shape
checks that run before any crypto, and the uniform failure mapping.

What these tests deliberately do **not** claim: that Apple's or Google's
verification is correct. `_verify_apple`'s certificate-chain walk and
`_verify_play`'s JWE unwrap can only be proven by a real device attesting
against real roots, and a hand-built fixture that satisfies our own parser
proves only that the parser accepts what we wrote. That gap is recorded as an
open item in `OPEN-ITEMS.md` rather than papered over here — see this file's
last test, which asserts the enforced path refuses to run on our fabricated
input instead of pretending to verify it.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import AttestChallenge
from app.errors import MESSAGE, ApiError, ErrorCategory
from app.security import attest

# ------------------------------------------------------------------ challenges


async def test_new_challenge_issues_a_urlsafe_nonce_with_a_deadline(
    session: AsyncSession, settings: Settings
) -> None:
    """Play Integrity needs URL-safe base64 of at least 16 bytes and App Attest
    hashes whatever it is given, so one encoding has to satisfy both."""
    row = await attest.new_challenge(session, settings)
    await session.commit()

    assert row.id
    assert len(row.nonce) >= 22, "32 random bytes, URL-safe encoded"
    assert row.nonce.replace("-", "").replace("_", "").isalnum()
    assert row.used_at is None
    remaining = attest._as_utc(row.expires_at) - datetime.now(UTC)
    assert (
        timedelta(seconds=0) < remaining <= timedelta(seconds=settings.attest_challenge_ttl_s + 1)
    )


async def test_each_challenge_is_distinct(session: AsyncSession, settings: Settings) -> None:
    first = await attest.new_challenge(session, settings)
    second = await attest.new_challenge(session, settings)
    await session.commit()
    assert first.nonce != second.nonce
    assert first.id != second.id


async def test_a_challenge_can_be_spent_once(session: AsyncSession, settings: Settings) -> None:
    row = await attest.new_challenge(session, settings)
    await session.commit()

    consumed = await attest.consume_challenge(session, row.id, settings)
    await session.commit()

    assert consumed.id == row.id
    assert consumed.used_at is not None


async def test_replaying_a_spent_challenge_is_refused(
    session: AsyncSession, settings: Settings
) -> None:
    """The attack the `UPDATE ... WHERE used_at IS NULL` exists to stop —
    replay *inside* the validity window, which an expiry check alone permits."""
    row = await attest.new_challenge(session, settings)
    await session.commit()
    await attest.consume_challenge(session, row.id, settings)
    await session.commit()

    with pytest.raises(ApiError) as excinfo:
        await attest.consume_challenge(session, row.id, settings)

    assert excinfo.value.category == ErrorCategory.UNAUTHORIZED
    assert "replayed" in excinfo.value.detail


async def test_an_expired_challenge_is_refused(session: AsyncSession, settings: Settings) -> None:
    row = await attest.new_challenge(session, settings)
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await session.commit()

    with pytest.raises(ApiError) as excinfo:
        await attest.consume_challenge(session, row.id, settings)

    assert excinfo.value.category == ErrorCategory.UNAUTHORIZED
    assert "expired" in excinfo.value.detail


async def test_an_unknown_challenge_id_is_refused(
    session: AsyncSession, settings: Settings
) -> None:
    with pytest.raises(ApiError) as excinfo:
        await attest.consume_challenge(session, "not-a-real-challenge", settings)
    assert excinfo.value.category == ErrorCategory.UNAUTHORIZED
    assert "unknown" in excinfo.value.detail


async def test_a_refused_challenge_leaves_no_row_behind(
    session: AsyncSession, settings: Settings
) -> None:
    """Nothing is minted on a failure path — an endpoint that creates a row per
    rejected attempt is the one an unauthenticated caller hammers."""
    before = (await session.execute(select(func.count(AttestChallenge.id)))).scalar_one()
    with pytest.raises(ApiError):
        await attest.consume_challenge(session, "nope", settings)
    after = (await session.execute(select(func.count(AttestChallenge.id)))).scalar_one()
    assert after == before


# ------------------------------------------------------- the enforcement switch


def test_unenforced_verification_marks_the_key_as_unverified(settings: Settings) -> None:
    """Local and CI accept an attestation after shape validation only, and the
    resulting identity says so in its own value — so a row minted in
    development is never mistaken for an attested one."""
    key = attest.verify_attestation(
        platform="ios",
        attestation="not-a-real-attestation",
        key_id="test-key",
        nonce="nonce",
        settings=settings,
    )
    assert key.startswith(attest.UNVERIFIED_KEY_PREFIX)
    assert "ios" in key
    assert "test-key" in key


def test_the_unverified_key_stays_inside_its_column(settings: Settings) -> None:
    """`devices.attestation_key_id` is String(256). The truncation here is what
    keeps a hostile 10KB `key_id` from becoming a Postgres truncation error on
    the one endpoint that runs before a token exists."""
    key = attest.verify_attestation(
        platform="android",
        attestation="x",
        key_id="k" * 5_000,
        nonce="nonce",
        settings=settings,
    )
    assert len(key) <= 256


@pytest.mark.parametrize(
    "attestation,key_id",
    [("", "key"), ("attestation", ""), ("", "")],
)
def test_empty_attestation_or_key_is_refused_before_anything_else(
    settings: Settings, attestation: str, key_id: str
) -> None:
    with pytest.raises(ApiError) as excinfo:
        attest.verify_attestation(
            platform="ios",
            attestation=attestation,
            key_id=key_id,
            nonce="nonce",
            settings=settings,
        )
    assert excinfo.value.category == ErrorCategory.UNAUTHORIZED


def test_an_unknown_platform_is_refused_on_both_paths(settings: Settings) -> None:
    """Checked before the enforcement branch on purpose: `AttestCreate` already
    narrows this to two values, and the unverified path must not be the one
    place that accepts a third."""
    for enforced in (False, True):
        with pytest.raises(ApiError) as excinfo:
            attest.verify_attestation(
                platform="windows-phone",
                attestation="x",
                key_id="k",
                nonce="n",
                settings=settings.model_copy(update={"attest_enforce": enforced}),
            )
        assert excinfo.value.category == ErrorCategory.UNAUTHORIZED
        assert "platform" in excinfo.value.detail


def test_enforcement_cannot_be_off_in_a_production_like_settings() -> None:
    """The first of the two guards: `Settings` refuses to construct at all, so
    the unverified branch is unreachable outside local/ci by configuration
    rather than by discipline."""
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        Settings(
            env="production",
            provider="gemini",
            gemini_api_key="k",
            jwt_signing_key="j",
            attest_enforce=False,
            database_url="postgresql+asyncpg://u:p@localhost/db",
        )


def test_testing_allows_unenforced_attestation_with_a_real_hosted_stack() -> None:
    """A directly installed test APK needs the real Gemini/Postgres/S3 path
    without pretending it already came through Play Integrity. This exception
    is named `testing`; staging and production remain covered by the guard
    above."""
    settings = Settings(
        env="testing",
        provider="gemini",
        gemini_api_key="k",
        jwt_signing_key="j",
        attest_enforce=False,
        database_url="postgresql+asyncpg://u:p@localhost/db",
    )

    assert settings.env == "testing"
    assert settings.attest_enforce is False


def test_enforced_verification_refuses_a_fabricated_attestation(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The honest boundary of this test file.

    With enforcement on, our hand-written input must be *rejected* — if it were
    accepted, the parser would be proving nothing. A real attestation object
    from real hardware is the only thing that can exercise the accept path, and
    that is an open item, not something a fixture can stand in for.
    """
    monkeypatch.setattr(
        attest,
        "get_attest_settings",
        lambda: attest.AttestSettings(
            attest_ios_bundle_id="com.example.photopilot",
            attest_apple_team_id="TEAMID1234",
        ),
    )
    enforced = settings.model_copy(update={"attest_enforce": True})

    with pytest.raises(ApiError) as excinfo:
        attest.verify_attestation(
            platform="ios",
            attestation="bm90LWNib3I=",  # valid base64, not valid CBOR
            key_id="a2V5",
            nonce="nonce",
            settings=enforced,
        )
    assert excinfo.value.category == ErrorCategory.UNAUTHORIZED


def test_enforced_verification_fails_loudly_on_missing_configuration(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Missing identifiers are an operator error, not a caller error: this must
    be `internal`, so it pages somebody instead of telling every user their
    device was rejected."""
    monkeypatch.setattr(attest, "get_attest_settings", lambda: attest.AttestSettings())
    enforced = settings.model_copy(update={"attest_enforce": True})

    with pytest.raises(ApiError) as excinfo:
        attest.verify_attestation(
            platform="android",
            attestation="eyJhIjoxfQ==",
            key_id="key",
            nonce="nonce",
            settings=enforced,
        )
    assert excinfo.value.category == ErrorCategory.INTERNAL


# -------------------------------------------------------------- failure shape


def test_every_attestation_failure_is_one_category_with_one_message() -> None:
    """§9.3: naming the failing step helps only whoever is probing, so `detail`
    carries the reason to the log and the body carries the same string always."""
    error = attest._unauthorized("some specific internal reason")
    body = error.body(request_id="01TEST")
    assert error.category == ErrorCategory.UNAUTHORIZED
    assert body.message == MESSAGE[ErrorCategory.UNAUTHORIZED]
    assert "some specific internal reason" not in body.message
    assert body.credit == "not_consumed"


def test_naive_and_aware_timestamps_compare_without_raising() -> None:
    """The SQLite-vs-Postgres asymmetry `_as_utc` exists to absorb."""
    naive = datetime(2026, 9, 8, 12, 0, 0)
    aware = datetime(2026, 9, 8, 12, 0, 0, tzinfo=UTC)
    assert attest._as_utc(naive) == aware
    assert attest._as_utc(aware) is aware


# ------------------------------------------------ Play Integrity nonce shape


def test_nonce_matches_exact_and_reencoded_spellings_of_the_same_bytes() -> None:
    import base64
    import secrets

    from app.security.attest import _nonce_matches

    issued = secrets.token_urlsafe(32)
    raw = base64.urlsafe_b64decode(issued + "=" * (-len(issued) % 4))
    assert _nonce_matches(issued, issued)
    # Play may hand the nonce back padded, or in the standard alphabet.
    assert _nonce_matches(base64.urlsafe_b64encode(raw).decode(), issued)
    assert _nonce_matches(base64.b64encode(raw).decode(), issued)
    assert _nonce_matches(base64.b64encode(raw).decode().rstrip("="), issued)


def test_nonce_rejects_a_different_challenge_or_a_non_string() -> None:
    import secrets

    from app.security.attest import _nonce_matches

    issued = secrets.token_urlsafe(32)
    assert not _nonce_matches(secrets.token_urlsafe(32), issued)
    assert not _nonce_matches("", issued)
    assert not _nonce_matches(None, issued)
    assert not _nonce_matches(12345, issued)
    assert not _nonce_matches("!!!not base64!!!", issued)


def test_nonce_description_names_the_shape_without_leaking_the_whole_value() -> None:
    from app.security.attest import _describe_nonce

    shown = _describe_nonce("token", "abcdefgh+/ijklmnopqrstuvwxyz0123456789ABCDEFG=")
    assert "len=46" in shown and "pad=1" in shown and "abc=std" in shown
    assert "ijklmnop" not in shown
