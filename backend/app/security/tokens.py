"""The device token: fifteen minutes of "this request came from a device that
passed attestation", and nothing else.

plan/06-milestone-2-backend.md §7.1 row 1 and §7.2. The token deliberately
carries no entitlement, no credit balance and no `subscribed` flag. Those are
read from the database on every request that spends money, because a bearer
token is a cache, and a cache of somebody's balance is a cache an attacker
would happily hold for fifteen minutes after it stops being true.

`iss` and `aud` exist because signing keys get copied between environments far
more often than anyone admits. The audience check turns that mistake into a
401 instead of a staging device silently spending production credits.

Nothing here hands a token to a logger. `app/logging.py` also redacts the
`token` and `jwt` keys, but that is the second line, not the first (§9.2).
"""

from __future__ import annotations

import time
from typing import Any, Final, Literal, NamedTuple

import jwt

from app.config import Settings
from app.errors import ApiError, ErrorCategory
from app.ids import new_id

_ALGORITHM: Final = "HS256"
"""Symmetric, because the only verifier is the process that signed it. An
asymmetric key would buy key distribution nobody needs and a larger token."""

ISSUER: Final = "photopilot-api"

_REQUIRED_CLAIMS: Final = ("exp", "iat", "sub", "jti", "iss", "aud")
"""Required explicitly: PyJWT verifies a claim it finds and ignores one it does
not, so "no `exp`" is otherwise indistinguishable from "never expires"."""

PrincipalKind = Literal["device", "user"]


class DeviceToken(NamedTuple):
    """Maps field-for-field onto `schemas.TokenView`, so the auth router has no
    reason to recompute the TTL and get it wrong."""

    token: str
    expires_in: int
    device_id: str


class UserToken(NamedTuple):
    """A signed-in session token. Carries `device_id` too (the device that was
    signed in on) precisely so every existing device-scoped dependency —
    project/version/asset ownership, the per-device rate limiter — keeps
    working unchanged after a client switches to sending this token instead
    of its device token (accounts spec decision #10): `Principal.device_id`
    below reads this claim rather than the subject."""

    token: str
    expires_in: int
    user_id: str
    device_id: str


class Principal(NamedTuple):
    """What a verified bearer token names, generalised over both token kinds.

    * `kind` — which token this was.
    * `id` — the subject: a device id for a device token, a user id for a
      user token. This is the identity that owns credits and purchases
      (`deps.credit_owner` builds a `CreditOwner` from exactly this).
    * `device_id` — always present, always resolvable to a real `Device`
      row. For a device token this equals `id`; for a user token it is the
      `device_id` claim. Every dependency that only cares about device-scoped
      resources (a project, a version, the rate limiter) reads this and needs
      no change for either token kind.
    """

    kind: PrincipalKind
    id: str
    device_id: str


def audience(settings: Settings) -> str:
    """One audience per environment — see the module docstring."""
    return f"photopilot:{settings.env}"


def issue(device_id: str, settings: Settings) -> DeviceToken:
    """Mint a token for an already-attested device.

    Callers must have verified attestation first; this function has no way to
    tell an attested device id from an invented one.
    """
    issued_at = int(time.time())
    claims: dict[str, Any] = {
        "sub": device_id,
        "typ": "device",
        "iss": ISSUER,
        "aud": audience(settings),
        "iat": issued_at,
        # `jti` is not checked on the way back in — there is no revocation list
        # in M2, and a fifteen-minute TTL is the revocation story. It is here so
        # two tokens minted for one device in the same second are distinct, which
        # is what makes a replayed token identifiable in a log.
        "jti": new_id(),
        "exp": issued_at + settings.jwt_ttl_s,
    }
    return DeviceToken(
        token=jwt.encode(claims, settings.jwt_key(), algorithm=_ALGORITHM),
        expires_in=settings.jwt_ttl_s,
        device_id=device_id,
    )


def issue_user(user_id: str, device_id: str, settings: Settings) -> UserToken:
    """Mint a signed-in session token. Callers must have already resolved
    `user_id` (`services/identity.py`) and know `device_id` is the device
    that just signed in — this function trusts both inputs completely, same
    as `issue` trusts an already-attested device id.

    Same TTL as a device token: there is still no revocation list, so a short
    lifetime is still the whole revocation story, and a signed-out client
    simply stops minting new ones (`SessionManager.signOut` on the mobile
    side never calls this again until the next sign-in).
    """
    issued_at = int(time.time())
    claims: dict[str, Any] = {
        "sub": user_id,
        "typ": "user",
        "device_id": device_id,
        "iss": ISSUER,
        "aud": audience(settings),
        "iat": issued_at,
        "jti": new_id(),
        "exp": issued_at + settings.jwt_ttl_s,
    }
    return UserToken(
        token=jwt.encode(claims, settings.jwt_key(), algorithm=_ALGORITHM),
        expires_in=settings.jwt_ttl_s,
        user_id=user_id,
        device_id=device_id,
    )


def verify(token: str, settings: Settings) -> str:
    """Return the token's subject (a device id for a device token, a user id
    for a user token), or raise `UNAUTHORIZED`.

    Kept for the callers that only ever need the raw subject; `deps.py`'s
    dependencies use `verify_principal` below, which also resolves a usable
    `device_id` for a user token.
    """
    return verify_principal(token, settings).id


def verify_principal(token: str, settings: Settings) -> Principal:
    """Return the full `Principal`, or raise `UNAUTHORIZED`.

    Every failure — expired, forged, wrong environment, truncated, absent — is
    one category with one message. The client's response to `unauthorized` is
    to re-attest (`app/errors.py`), so telling it *which* way the token was
    wrong helps only whoever is probing.
    """
    try:
        claims = jwt.decode(
            token,
            settings.jwt_key(),
            algorithms=[_ALGORITHM],
            issuer=ISSUER,
            audience=audience(settings),
            options={"require": list(_REQUIRED_CLAIMS)},
        )
    except jwt.InvalidTokenError as exc:
        # The exception type, never the token and never PyJWT's message — its
        # text can echo claim values back into a log line.
        raise ApiError(
            ErrorCategory.UNAUTHORIZED, detail=f"device token rejected: {type(exc).__name__}"
        ) from exc

    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject:
        raise ApiError(ErrorCategory.UNAUTHORIZED, detail="device token has no usable subject")

    # `typ` did not exist before accounts shipped, so a token minted by an
    # older build of this same process (or by a test that hand-rolls claims)
    # has none — treated as "device", the only kind that ever existed then.
    typ = claims.get("typ", "device")
    if typ == "user":
        device_id = claims.get("device_id")
        if not isinstance(device_id, str) or not device_id:
            raise ApiError(
                ErrorCategory.UNAUTHORIZED, detail="user token carries no device id claim"
            )
        return Principal(kind="user", id=subject, device_id=device_id)
    if typ != "device":
        raise ApiError(ErrorCategory.UNAUTHORIZED, detail=f"unknown token type: {typ!r}")
    return Principal(kind="device", id=subject, device_id=subject)
