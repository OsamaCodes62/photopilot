"""Device attestation: the one control that stands between a public DNS name
and a `curl` loop billing a card that has no free tier.

plan/06-milestone-2-backend.md §7.1 row 1 and §7.2. The flow is two calls — a
server-issued nonce, then a platform attestation over it — and three
properties, each of which is load-bearing on its own:

* the nonce is **server-issued**, so an attacker cannot pre-compute;
* it is **one-shot**, rejected by `used_at` rather than by expiry alone, because
  a two-minute expiry window is two minutes of unlimited replay;
* the attestation is verified against Apple's / Google's roots, so a genuine
  binary on a genuine device is the only thing that can produce one.

Neither verification path makes a network call. Apple App Attest is a signature
chain plus a hash comparison, and Play Integrity's self-managed decryption is
AES key unwrapping plus an ES256 signature — so attestation cannot become an
outage because someone else's endpoint is slow.

### The identifiers this file does not have

`AttestSettings` below carries the values that verification needs and that the
plan has not decided. They are **required at use, not at boot**: a field with no
default would refuse to construct in local development, where `attest_enforce`
is false and the values are genuinely unnecessary. `_require` therefore raises
naming the exact environment variable that is absent, rather than faking a check
or letting a missing bundle id pass as a match.

* `PHOTOPILOT_ATTEST_IOS_BUNDLE_ID` / `PHOTOPILOT_ATTEST_ANDROID_PACKAGE_NAME` —
  ADR-003 §C3 records `com.<yourorg>.photopilot` as an open procurement
  decision. `<yourorg>` is unresolved. This is the same value `expo prebuild`
  is blocked on.
* `PHOTOPILOT_ATTEST_APPLE_TEAM_ID` — the ten-character team id. Not recorded
  anywhere in the plan.
* `PHOTOPILOT_ATTEST_APPLE_ROOT_CA_PATH` — the Apple App Attest Root CA, from
  https://www.apple.com/certificateauthority/. A trust anchor is pinned from a
  file rather than pasted into source, because a root certificate transcribed
  from memory is either wrong (every attestation fails) or, far worse, right
  enough to look verified while anchoring nothing.
* `PHOTOPILOT_ATTEST_PLAY_DECRYPTION_KEY` / `..._PLAY_VERIFICATION_KEY` — the
  base64 response keys from the Play Console. The self-managed path is chosen
  over Google-managed decryption precisely so this file needs no service
  account, no OAuth and no outbound call.

These live in a separate settings model instead of `app/config.py` only because
none of them has a value yet. They fold into `Settings` unchanged — same
`PHOTOPILOT_` prefix, same names — as soon as the identifiers exist, and
`_production_is_real` should then require them whenever `attest_enforce` is
true, which is the boot-time assertion this file cannot make for itself.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from itertools import pairwise
from typing import Any, Final, cast

import cbor2
import jwt
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.keywrap import InvalidUnwrap, aes_key_unwrap
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import CursorResult, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, settings_env_file
from app.db.base import utcnow
from app.db.models import AttestChallenge, Platform
from app.errors import ApiError, ErrorCategory
from app.logging import get_logger

_APPLE_NONCE_OID: Final = "1.2.840.113635.100.8.2"
_APPLE_FMT: Final = "apple-appattest"
_AAGUID_PRODUCTION: Final = b"appattest" + b"\x00" * 7
_AAGUID_DEVELOPMENT: Final = b"appattestdevelop"

_PLAY_ALG: Final = "A256KW"
_PLAY_ENC: Final = "A256GCM"
_PLAY_SIGNING_ALG: Final = "ES256"
_PLAY_APP_VERDICT: Final = "PLAY_RECOGNIZED"
_PLAY_DEVICE_VERDICT: Final = "MEETS_DEVICE_INTEGRITY"

UNVERIFIED_KEY_PREFIX: Final = "unverified:"
"""Stamped onto every key id minted while `attest_enforce` is false, so an
un-attested device row can never be mistaken for an attested one — including in
a database that someone promotes out of a development environment."""

_log = get_logger("photopilot.attest")


class AttestSettings(BaseSettings):
    """The identifiers listed in the module docstring. See there for why these
    are not in `app/config.py` and what folding them in requires."""

    model_config = SettingsConfigDict(
        env_prefix="PHOTOPILOT_",
        frozen=True,
        # Unlike `Settings`, this model reads a shared namespace it does not own,
        # so every other PHOTOPILOT_ variable must pass through it untouched.
        extra="ignore",
    )

    attest_ios_bundle_id: str | None = None
    attest_apple_team_id: str | None = None
    attest_apple_root_ca_path: str | None = None
    attest_android_package_name: str | None = None
    attest_play_decryption_key: SecretStr | None = None
    attest_play_verification_key: str | None = None


@lru_cache
def get_attest_settings() -> AttestSettings:
    return AttestSettings(_env_file=settings_env_file())


def _require(value: str | None, env_var: str) -> str:
    if not value:
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail=(
                f"attestation is enforced but {env_var} is unset — "
                "see app/security/attest.py's module docstring"
            ),
        )
    return value


def _unauthorized(reason: str) -> ApiError:
    """Every attestation failure is one category with one message. The client's
    response to `unauthorized` is to re-attest, so naming the failing step helps
    only whoever is probing; `detail` reaches the log and nothing else (§9.3)."""
    return ApiError(ErrorCategory.UNAUTHORIZED, detail=f"attestation rejected: {reason}")


# --------------------------------------------------------------- challenges


async def new_challenge(session: AsyncSession, settings: Settings) -> AttestChallenge:
    """Issue a one-shot nonce.

    32 bytes from `secrets`, URL-safe: Play Integrity requires the nonce be
    URL-safe base64 of at least 16 bytes, and App Attest hashes whatever it is
    given, so one encoding satisfies both platforms.
    """
    challenge = AttestChallenge(
        nonce=secrets.token_urlsafe(32),
        expires_at=utcnow() + timedelta(seconds=settings.attest_challenge_ttl_s),
    )
    session.add(challenge)
    await session.flush()
    return challenge


async def consume_challenge(
    session: AsyncSession, challenge_id: str, settings: Settings
) -> AttestChallenge:
    """Spend a challenge exactly once, or raise `UNAUTHORIZED`.

    The claim is written by a conditional `UPDATE ... WHERE used_at IS NULL`
    rather than by reading the row and assigning to it. Two attestations posted
    concurrently with the same `challenge_id` both pass a read-then-write check;
    only one of them wins a row count of 1. Expiry is checked as well, but it is
    the *weaker* rule — replay inside the two-minute window is the attack, and
    `used_at` is the thing that stops it.
    """
    del settings  # TTL was applied at issue; expiry is a property of the row.
    row = await session.get(AttestChallenge, challenge_id)
    if row is None:
        raise _unauthorized("unknown challenge")
    now = utcnow()
    if _as_utc(row.expires_at) <= now:
        raise _unauthorized("challenge expired")

    claimed = cast(
        "CursorResult[Any]",
        await session.execute(
            update(AttestChallenge)
            .where(AttestChallenge.id == challenge_id, AttestChallenge.used_at.is_(None))
            .values(used_at=now)
            .execution_options(synchronize_session=False)
        ),
    )
    if claimed.rowcount != 1:
        raise _unauthorized("challenge replayed")
    row.used_at = now
    return row


def _as_utc(value: datetime) -> datetime:
    """SQLite hands back a naive datetime for a `DateTime(timezone=True)`
    column while Postgres hands back an aware one, and comparing the two raises.
    The stored value is always UTC (`db.base.utcnow`), so attaching the zone is
    a correction, not an assumption."""
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


# ------------------------------------------------------------- attestation


def verify_attestation(
    platform: str,
    attestation: str,
    key_id: str,
    nonce: str,
    settings: Settings,
) -> str:
    """Return the attested key id — the value that, with `platform`, identifies
    a `Device` row.

    On iOS that id is derived from the credential public key and is therefore
    something the device proved it holds. On Android it is not; see
    `_verify_play`.
    """
    if not attestation or not key_id:
        raise _unauthorized("empty attestation or key id")
    # Checked before the enforcement branch, not inside it: `schemas.AttestCreate`
    # already narrows this to two values, and the unverified path must not be the
    # one place that accepts a third.
    if platform not in (Platform.IOS, Platform.ANDROID):
        raise _unauthorized("unknown platform")

    if not settings.attest_enforce:
        # Forced true outside local/ci by `Settings._production_is_real`, so
        # this branch cannot run in staging or production. It is loud anyway:
        # the failure mode being guarded against is somebody reading a green
        # test suite as evidence that attestation works.
        _log.warning(
            "attest.NOT_VERIFIED",
            platform=platform,
            env=settings.env,
            note="attestation accepted after shape validation only; no signature was checked",
        )
        return f"{UNVERIFIED_KEY_PREFIX}{platform}:{key_id[:200]}"

    config = get_attest_settings()
    if platform == Platform.IOS:
        return _verify_apple(attestation, key_id, nonce, config, settings)
    return _verify_play(attestation, key_id, nonce, config)


# --------------------------------------------------------- Apple App Attest


def _verify_apple(
    attestation: str,
    key_id: str,
    nonce: str,
    config: AttestSettings,
    settings: Settings,
) -> str:
    """Apple's published attestation-object procedure, in its published order.

    Every step is a separate `raise`, and the order is not cosmetic: the chain
    is validated before anything inside `credCert` is read, so an attacker's
    self-signed certificate never reaches the extension parser.
    """
    team_id = _require(config.attest_apple_team_id, "PHOTOPILOT_ATTEST_APPLE_TEAM_ID")
    bundle_id = _require(config.attest_ios_bundle_id, "PHOTOPILOT_ATTEST_IOS_BUNDLE_ID")

    obj = _cbor_object(attestation)
    if obj.get("fmt") != _APPLE_FMT:
        raise _unauthorized("attestation format is not apple-appattest")
    statement = obj.get("attStmt")
    auth_data = obj.get("authData")
    if not isinstance(statement, dict) or not isinstance(auth_data, bytes):
        raise _unauthorized("malformed attestation object")

    chain_der = statement.get("x5c")
    if (
        not isinstance(chain_der, list)
        or not chain_der
        or not all(isinstance(item, bytes) for item in chain_der)
    ):
        raise _unauthorized("attestation carries no certificate chain")

    try:
        chain = [x509.load_der_x509_certificate(bytes(item)) for item in chain_der]
    except ValueError as exc:
        raise _unauthorized("certificate chain is not parseable") from exc

    _verify_chain([*chain, _apple_root(config)])
    cred_cert = chain[0]

    # The client signs the raw challenge, so clientDataHash is its SHA-256 and
    # the attested nonce is SHA-256(authenticatorData || clientDataHash).
    client_data_hash = hashlib.sha256(nonce.encode("utf-8")).digest()
    expected_nonce = hashlib.sha256(auth_data + client_data_hash).digest()
    if not hmac.compare_digest(_apple_extension_nonce(cred_cert), expected_nonce):
        raise _unauthorized("attested nonce does not match the issued challenge")

    computed_key_id = _apple_key_id(cred_cert)
    if not hmac.compare_digest(computed_key_id, _b64_decode(key_id, "key id")):
        raise _unauthorized("key id does not match the credential public key")

    _verify_apple_auth_data(
        auth_data,
        app_id=f"{team_id}.{bundle_id}",
        key_id=computed_key_id,
        allow_development=not settings.is_production_like,
    )
    return base64.b64encode(computed_key_id).decode("ascii")


def _cbor_object(attestation: str) -> dict[str, Any]:
    try:
        decoded = cbor2.loads(_b64_decode(attestation, "attestation"))
    except Exception as exc:  # cbor2 raises a family of decode errors
        raise _unauthorized("attestation is not valid CBOR") from exc
    if not isinstance(decoded, dict):
        raise _unauthorized("attestation is not a CBOR map")
    return {str(key): value for key, value in decoded.items()}


def _verify_chain(chain: list[x509.Certificate]) -> None:
    """Verify each certificate against the next, ending at the pinned root.

    Deliberately not `cryptography.x509.verification`: that builder implements
    the web PKI profile and wants a server name, which App Attest's chain does
    not have. This is the whole of the check that matters here — issuer match,
    signature, validity window — with the trust anchor supplied by the caller
    rather than discovered.

    Not checked: revocation. App Attest's revocation story is the receipt sent
    to Apple's server, which is a network call this file deliberately does not
    make; a revoked device therefore keeps working until its key is rotated.
    """
    now = datetime.now(UTC)
    for child, parent in pairwise(chain):
        if not (child.not_valid_before_utc <= now <= child.not_valid_after_utc):
            raise _unauthorized("certificate outside its validity window")
        if child.issuer != parent.subject:
            raise _unauthorized("certificate chain does not link")
        public_key = parent.public_key()
        if not isinstance(public_key, ec.EllipticCurvePublicKey):
            raise _unauthorized("unexpected key type in certificate chain")
        algorithm = child.signature_hash_algorithm
        if algorithm is None:
            raise _unauthorized("certificate has no signature hash algorithm")
        try:
            public_key.verify(child.signature, child.tbs_certificate_bytes, ec.ECDSA(algorithm))
        except InvalidSignature as exc:
            raise _unauthorized("certificate signature does not verify") from exc


@lru_cache
def _load_root(path: str) -> x509.Certificate:
    with open(path, "rb") as handle:
        return x509.load_pem_x509_certificate(handle.read())


def _apple_root(config: AttestSettings) -> x509.Certificate:
    path = _require(config.attest_apple_root_ca_path, "PHOTOPILOT_ATTEST_APPLE_ROOT_CA_PATH")
    try:
        return _load_root(path)
    except (OSError, ValueError) as exc:
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail=f"Apple App Attest root CA at {path} is unreadable or not a PEM certificate",
        ) from exc


def _apple_extension_nonce(cred_cert: x509.Certificate) -> bytes:
    """Read the nonce out of credCert's 1.2.840.113635.100.8.2 extension.

    The extension is `SEQUENCE { [1] { OCTET STRING nonce } }` — 38 bytes, so
    every length is DER short form. Long form is rejected rather than parsed,
    because accepting a shape Apple does not emit is accepting a shape only an
    attacker would send.
    """
    try:
        extension = cred_cert.extensions.get_extension_for_oid(
            x509.ObjectIdentifier(_APPLE_NONCE_OID)
        )
    except x509.ExtensionNotFound as exc:
        raise _unauthorized("credential certificate carries no nonce extension") from exc
    value = extension.value
    if not isinstance(value, x509.UnrecognizedExtension):
        raise _unauthorized("nonce extension has an unexpected shape")

    body = _der_expect(value.value, 0x30, "outer sequence")
    body = _der_expect(body, 0xA1, "context tag [1]")
    nonce = _der_expect(body, 0x04, "octet string")
    if len(nonce) != 32:
        raise _unauthorized("attested nonce is not a SHA-256 digest")
    return nonce


def _der_expect(data: bytes, tag: int, label: str) -> bytes:
    if len(data) < 2 or data[0] != tag:
        raise _unauthorized(f"nonce extension: expected {label}")
    length = data[1]
    if length > 0x7F:
        raise _unauthorized("nonce extension: long-form DER length")
    if len(data) < 2 + length:
        raise _unauthorized(f"nonce extension: truncated {label}")
    return data[2 : 2 + length]


def _apple_key_id(cred_cert: x509.Certificate) -> bytes:
    public_key = cred_cert.public_key()
    if not isinstance(public_key, ec.EllipticCurvePublicKey):
        raise _unauthorized("credential key is not an elliptic curve key")
    point = public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return hashlib.sha256(point).digest()


def _verify_apple_auth_data(
    auth_data: bytes, *, app_id: str, key_id: bytes, allow_development: bool
) -> None:
    """rpIdHash, counter, aaguid, credentialId — in that order.

    The counter must be 0: this is an *attestation*, the first use of a freshly
    generated key. A non-zero counter means an assertion was replayed into the
    attestation endpoint.
    """
    if len(auth_data) < 55:
        raise _unauthorized("authenticator data is truncated")
    if not hmac.compare_digest(auth_data[:32], hashlib.sha256(app_id.encode("utf-8")).digest()):
        raise _unauthorized("attestation is for a different app id")
    if int.from_bytes(auth_data[33:37], "big") != 0:
        raise _unauthorized("attestation counter is not zero")

    aaguid = auth_data[37:53]
    allowed = (
        (_AAGUID_PRODUCTION, _AAGUID_DEVELOPMENT) if allow_development else (_AAGUID_PRODUCTION,)
    )
    if aaguid not in allowed:
        # A development attestation in production would let anyone with a free
        # Apple developer account mint devices against real credits.
        raise _unauthorized("attestation environment is not permitted here")

    cred_id_length = int.from_bytes(auth_data[53:55], "big")
    cred_id = auth_data[55 : 55 + cred_id_length]
    if len(cred_id) != cred_id_length or not hmac.compare_digest(cred_id, key_id):
        raise _unauthorized("credential id does not match the attested key")


# ---------------------------------------------------------- Play Integrity


def _verify_play(attestation: str, key_id: str, nonce: str, config: AttestSettings) -> str:
    """Verify a Play Integrity token, self-managed decryption path.

    Google-managed decryption would mean a service account, an OAuth token and
    an outbound call to `playintegrity.googleapis.com` on the critical path of
    every first launch. The self-managed path uses the two response keys from
    the Play Console and is pure computation, so Google being slow cannot make
    PhotoPilot unavailable.

    **The returned key id is self-asserted, and this is the weakest link in the
    whole file.** Play Integrity attests the *app binary and the device*; it
    carries no stable per-device identifier at all. So the token proves that a
    genuine PhotoPilot build on a genuine device made this request, and the id
    that request is filed under is whatever that build said it was. A modified
    build cannot get here, but a genuine build reinstalled produces a new id —
    which is the same farmability §7.4 already names as a public-build blocker
    ("device-bound credits are farmable by device reset"). Real accounts are the
    fix; nothing at this layer is.
    """
    package_name = _require(
        config.attest_android_package_name, "PHOTOPILOT_ATTEST_ANDROID_PACKAGE_NAME"
    )
    decryption_key = _b64_decode(
        _require(
            config.attest_play_decryption_key.get_secret_value()
            if config.attest_play_decryption_key
            else None,
            "PHOTOPILOT_ATTEST_PLAY_DECRYPTION_KEY",
        ),
        "play decryption key",
    )
    verification_key = _b64_decode(
        _require(config.attest_play_verification_key, "PHOTOPILOT_ATTEST_PLAY_VERIFICATION_KEY"),
        "play verification key",
    )

    payload = _play_payload(attestation, decryption_key, verification_key)

    request_details = _play_section(payload, "requestDetails")
    if request_details.get("requestPackageName") != package_name:
        raise _unauthorized("integrity token names a different package")
    token_nonce = request_details.get("nonce")
    if not _nonce_matches(token_nonce, nonce):
        raise _unauthorized(
            "integrity token nonce does not match the issued challenge "
            f"({_describe_nonce('token', token_nonce)}; {_describe_nonce('issued', nonce)})"
        )

    app_integrity = _play_section(payload, "appIntegrity")
    if app_integrity.get("appRecognitionVerdict") != _PLAY_APP_VERDICT:
        raise _unauthorized("app binary is not Play-recognised")

    device_integrity = _play_section(payload, "deviceIntegrity")
    verdicts = device_integrity.get("deviceRecognitionVerdict")
    if not isinstance(verdicts, list) or _PLAY_DEVICE_VERDICT not in verdicts:
        raise _unauthorized("device does not meet integrity")

    # `accountDetails.appLicensingVerdict` is deliberately not required: it is
    # LICENSED only for installs from Play, and it would reject every internal
    # build and every sideloaded QA install for no security gain here.
    return key_id


def _nonce_bytes(value: str) -> bytes | None:
    """The bytes a base64 nonce stands for, whichever alphabet and padding it
    was written in, or None if it is not base64 at all."""
    stripped = value.rstrip("=")
    try:
        return base64.urlsafe_b64decode(stripped + "=" * (-len(stripped) % 4))
    except ValueError:
        return None


def _nonce_matches(token_nonce: object, issued: str) -> bool:
    """Whether a Play Integrity token carries the challenge we issued.

    The nonce is sent to Play as URL-safe base64. Play decodes it and may hand
    it back re-encoded (padding added or dropped, standard rather than URL-safe
    alphabet), so a plain string comparison can fail for a token that is
    genuinely bound to our challenge. Equal *bytes* is the property that
    matters, and it is no weaker: the challenge is 32 random bytes, single-use
    and short-lived, so a different spelling of the same bytes is the same
    secret, not a way around it.
    """
    if not isinstance(token_nonce, str) or not token_nonce:
        return False
    if hmac.compare_digest(token_nonce, issued):
        return True
    token_bytes = _nonce_bytes(token_nonce)
    issued_bytes = _nonce_bytes(issued)
    return (
        token_bytes is not None
        and issued_bytes is not None
        and hmac.compare_digest(token_bytes, issued_bytes)
    )


def _describe_nonce(label: str, value: object) -> str:
    """The shape of a nonce for the log line, never the whole value: length,
    padding and alphabet say which encoding mismatch it is. The first characters
    are kept because the challenge is single-use and expires in two minutes."""
    if not isinstance(value, str):
        return f"{label}={type(value).__name__}"
    if "+" in value or "/" in value:
        alphabet = "std"
    elif "-" in value or "_" in value:
        alphabet = "url"
    else:
        alphabet = "plain"
    return f"{label}[len={len(value)} pad={value.count('=')} abc={alphabet} head={value[:6]!r}]"


def _play_payload(
    attestation: str, decryption_key: bytes, verification_key: bytes
) -> dict[str, Any]:
    """JWE(A256KW + A256GCM) wrapping a JWS(ES256), per Play's response-key
    format. Both layers are verified; neither is trusted before the other."""
    parts = attestation.split(".")
    if len(parts) != 5:
        raise _unauthorized("integrity token is not a compact JWE")
    header_b64, wrapped_key, iv, ciphertext, tag = parts

    try:
        header = json.loads(_b64url_decode(header_b64))
    except (ValueError, UnicodeDecodeError) as exc:
        raise _unauthorized("integrity token header is not JSON") from exc
    if (
        not isinstance(header, dict)
        or header.get("alg") != _PLAY_ALG
        or header.get("enc") != (_PLAY_ENC)
    ):
        raise _unauthorized("integrity token uses an unexpected JWE algorithm")

    try:
        content_key = aes_key_unwrap(decryption_key, _b64url_decode(wrapped_key))
        signed = AESGCM(content_key).decrypt(
            _b64url_decode(iv),
            _b64url_decode(ciphertext) + _b64url_decode(tag),
            header_b64.encode("ascii"),
        )
    except (InvalidUnwrap, InvalidSignature, ValueError) as exc:
        raise _unauthorized("integrity token does not decrypt") from exc

    try:
        public_key = serialization.load_der_public_key(verification_key)
    except ValueError as exc:
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail="PHOTOPILOT_ATTEST_PLAY_VERIFICATION_KEY is not a DER public key",
        ) from exc
    if not isinstance(public_key, ec.EllipticCurvePublicKey):
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail="PHOTOPILOT_ATTEST_PLAY_VERIFICATION_KEY is not an elliptic curve key",
        )

    try:
        # The payload carries no registered claims — Play's own `timestampMillis`
        # is inside `requestDetails` — so there is nothing here for PyJWT's time
        # and audience checks to read, and asking for them would fail every token.
        claims = jwt.decode(
            signed.decode("ascii"),
            public_key,
            algorithms=[_PLAY_SIGNING_ALG],
            options={"verify_aud": False, "verify_exp": False, "verify_iat": False},
        )
    except (jwt.InvalidTokenError, UnicodeDecodeError) as exc:
        raise _unauthorized(f"integrity token signature rejected: {type(exc).__name__}") from exc
    if not isinstance(claims, dict):
        raise _unauthorized("integrity payload is not an object")
    return claims


def _play_section(payload: dict[str, Any], name: str) -> dict[str, Any]:
    section = payload.get(name)
    if not isinstance(section, dict):
        raise _unauthorized(f"integrity payload has no {name}")
    return section


# ------------------------------------------------------------------ base64


def _b64_decode(value: str, label: str) -> bytes:
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, TypeError) as exc:
        raise _unauthorized(f"{label} is not base64") from exc


def _b64url_decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    try:
        return base64.urlsafe_b64decode(value + padding)
    except (ValueError, TypeError) as exc:
        raise _unauthorized("integrity token segment is not base64url") from exc
