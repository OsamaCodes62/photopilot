"""Every request and response body the client can see.

plan/06-milestone-2-backend.md §6.3. Note what `VersionView` does *not* contain:
no model id, no interaction id, no prompt version, no provider name, no token
counts, no safety category, no timing. The design's rule — "No codes, no stack,
no model names" — is enforced at the schema, so it cannot be broken by a
careless `dict(**row)`. Every model here forbids extras for the same reason.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.errors import ApiErrorBody
from app.providers.base import MaskSpec

Quality = Literal["standard", "high"]


class Wire(BaseModel):
    model_config = ConfigDict(extra="forbid")


# --------------------------------------------------------------------- auth


class ChallengeView(Wire):
    challenge_id: str
    nonce: str
    expires_in: int


class DeviceInfo(Wire):
    """What the app says about the hardware it runs on — operator labelling
    only (simulator vs real device, model), never a security signal: it is
    unauthenticated client input and trivially spoofed."""

    is_simulator: bool | None = None
    model: str | None = Field(default=None, max_length=64)
    os_version: str | None = Field(default=None, max_length=32)


class AttestCreate(Wire):
    """Every field is bounded, because every field is unauthenticated client
    input on the one endpoint that must answer before a token exists.

    `key_id` in particular reaches `devices.attestation_key_id` (String(256))
    verbatim on the Android path — `_verify_play` returns what the client sent,
    since Play Integrity carries no device identifier of its own. Unbounded, it
    is a Postgres `StringDataRightTruncation` 500 that SQLite-backed tests can
    never reproduce. `attestation` is not stored, but it *is* base64-decoded and
    CBOR/JWE-parsed before anything else runs, and a real attestation object is
    a few kilobytes — the ceiling stops a multi-megabyte blob from being parsed
    at all.
    """

    platform: Literal["ios", "android"]
    attestation: str = Field(min_length=1, max_length=16_384)
    key_id: str = Field(min_length=1, max_length=256)
    challenge_id: str = Field(min_length=1, max_length=64)
    #: Optional so builds that predate it keep attesting unchanged.
    device: DeviceInfo | None = None


class TokenView(Wire):
    token: str
    expires_in: int
    device_id: str


# ------------------------------------------------------- sign in with a real account


class AppleSignInCreate(Wire):
    #: `expo-apple-authentication`'s `AppleAuthenticationCredential.identityToken`,
    #: base64url JWT text — a real one is under 2 KB; bounded generously so a
    #: garbage/oversized body is a 400 rather than a large decode attempt.
    identity_token: str = Field(min_length=1, max_length=8192)


class GoogleSignInCreate(Wire):
    #: `@react-native-google-signin/google-signin`'s `idToken`.
    id_token: str = Field(min_length=1, max_length=8192)


class SupabaseSignInCreate(Wire):
    #: A Supabase Auth access token. It is sent only over TLS to the API,
    #: which verifies it against the configured Supabase Auth project.
    access_token: str = Field(min_length=1, max_length=8192)
    #: The name the client already knows and Supabase may not — Sign in with
    #: Apple hands the app the person's name on their FIRST sign-in only, and
    #: never puts it in the identity token. Used only to seed an account that
    #: has no name yet; it never overwrites one.
    display_name: str | None = Field(default=None, max_length=80)


class SignInView(Wire):
    """Issued by both `POST /v1/auth/apple` and `POST /v1/auth/google` —
    identical shape, since from here on the client treats "signed in" as one
    thing regardless of which provider it went through."""

    token: str
    expires_in: int
    user_id: str
    device_id: str
    credits: int
    subscribed: bool
    #: True exactly once — the response that just granted the +20 signup
    #: bonus. Lets the client show that as a one-time toast without a
    #: separate call.
    bonus_granted: bool
    #: How many credits (if any) this call just moved from the converting
    #: anonymous device onto the account. Zero on every sign-in except the
    #: one that created the account.
    migrated_credits: int


# ------------------------------------------------------------------- assets


class AssetCreate(Wire):
    #: Exactly what the pipeline can decode — see `routers/assets.py`'s
    #: `DECODABLE`. HEIC is deliberately not here: declaring it only to refuse
    #: it at commit spent a whole upload to deliver a rejection the first
    #: response could have carried.
    mime_type: Literal["image/jpeg", "image/png"]
    byte_size: int = Field(gt=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class AssetCreated(Wire):
    asset_id: str
    upload_url: str
    expires_in: int


class AssetView(Wire):
    asset_id: str
    width: int
    height: int
    mime_type: str


# ------------------------------------------------------ projects / versions


class VersionView(Wire):
    id: str
    parent_version_id: str | None
    index: int
    kind: Literal["original", "ai_edit"]
    label: str
    """The user's prompt, or "Original photo"."""
    has_mask: bool
    width: int
    height: int
    byte_size: int
    created_at: datetime
    url: str
    """Signed GET, TTL = signed_get_ttl_s. Minted fresh on every read, so a
    client that opens a project after an hour needs no refresh endpoint."""
    thumb_url: str
    """192 px long edge (ADR-003 row 6)."""
    card_url: str
    """640 px long edge (ADR-003 row 6). Doc 06's single 512 px derivative is
    stale; the server emits the same two sizes the client stores."""


class ProjectSummary(Wire):
    id: str
    title: str
    created_at: datetime
    updated_at: datetime
    version_count: int
    cover_url: str


class ProjectView(Wire):
    id: str
    title: str
    created_at: datetime
    updated_at: datetime
    active_version_id: str
    versions: list[VersionView]


class ProjectCreate(Wire):
    #: Bounded to the width of the columns these land in — `projects.title` is
    #: String(200) and an asset id is a ULID or uuid. See `AttestCreate` for
    #: why an unbounded string into a bounded column is a production-only 500.
    asset_id: str = Field(min_length=1, max_length=64)
    title: str | None = Field(default=None, max_length=200)


class ProjectPage(Wire):
    projects: list[ProjectSummary]
    next_cursor: str | None = None


# -------------------------------------------------------------------- edits


class EditCreate(Wire):
    source_version_id: str = Field(min_length=1, max_length=64)
    """Which version's pixels to edit. Bounded like every other client-supplied
    identifier — this one only ever reaches a `WHERE`, so an over-long value is
    a 404 rather than a truncation error, but the ceiling keeps the rule
    uniform instead of case-by-case."""
    prompt: str = Field(default="", max_length=5000)
    """Raised from 1000 for long poster/branding templates. Apps older than the
    capability "longprompt@1" never see such a template, so they never send
    more than 1000."""
    mask: MaskSpec | None = None
    quality: Literal["standard", "high"] = "standard"
    reference_asset_ids: list[str] = Field(default_factory=list, max_length=3)
    """Committed asset ids for user-supplied reference photographs — "make it
    look like this". Bounded at three: each one is a whole image on the wire
    to the model, and the routing gate that finds a model with enough image
    slots (`ModelProfile.max_input_images`) gets narrower with every extra
    one. Each id is validated to be a committed asset owned by the calling
    device before the edit is created."""
    reference_role: Literal["style", "scene", "couple"] = "style"
    """How the references are used. `"style"` (the default, and every older
    client): each reference is guidance and the source version is the image
    being edited. `"scene"`: the FIRST reference is the picture being changed
    and the source supplies the person placed into it — templates like
    Character swap. Changes only the framing the model is given
    (`app.prompting.builder`), never the image order on the wire.

    A scene needs a reference to be, and cannot take a brush mask: the mask
    is painted on the source, which in a scene request is no longer the
    image being changed, so the region it marks would point at the wrong
    picture."""
    job_type: Literal["ai_edit", "background_removal"] = "ai_edit"
    """High requests the 4K generation path and costs twice what standard
    does (`Settings.edit_credit_cost_high`). The
    default keeps older clients on the one-credit standard path."""

    @model_validator(mode="after")
    def _scene_needs_a_reference_and_no_mask(self) -> EditCreate:
        if self.reference_role == "scene":
            if not self.reference_asset_ids:
                raise ValueError("reference_role 'scene' needs at least one reference_asset_id")
            if self.mask is not None:
                raise ValueError("reference_role 'scene' cannot be combined with a mask")
        if self.reference_role == "couple":
            if len(self.reference_asset_ids) < 2:
                raise ValueError(
                    "reference_role 'couple' needs two reference_asset_ids: the reference "
                    "picture, then the second person's photo"
                )
            if self.mask is not None:
                raise ValueError("reference_role 'couple' cannot be combined with a mask")
        return self


class EditAccepted(Wire):
    edit_id: str
    status: Literal["queued", "running", "succeeded", "failed"]
    poll_after_ms: int


class EditStatusView(Wire):
    edit_id: str
    status: Literal["queued", "running", "succeeded", "failed"]
    stage: Literal[0, 1, 2]
    poll_after_ms: int
    version: VersionView | None = None
    error: ApiErrorBody | None = None
    credits_remaining: int


# ------------------------------------------------------ generated-content reports


class GeneratedContentReportCreate(Wire):
    version_id: str = Field(min_length=1, max_length=64)
    category: Literal["offensive", "deceptive", "other"]


# ------------------------------------------------------------------ exports


class ExportView(Wire):
    url: str
    width: int
    height: int
    expires_in: int
    watermarked: bool
    """Decided by the server-side entitlement at export time, never by the
    client — if the client applied the mark, a patched client would not (§8.2)."""


# ----------------------------------------------------------------------- me


class ProfileView(Wire):
    """The signed-in account's own details, for the Profile and Account
    screens (Design/design_handoff_profile). Absent for an anonymous device."""

    #: As the person typed it; `None` when they never gave one.
    name: str | None = None
    email: str | None = None
    #: A short-lived signed URL, re-minted on every read — cache by
    #: `avatar_id`, not by this.
    avatar_url: str | None = None
    #: Changes exactly when the photo does.
    avatar_id: str | None = None


class ProfileUpdate(Wire):
    #: Empty or whitespace clears it (the initials fall back to the email).
    name: str = Field(max_length=80)


class AvatarSet(Wire):
    #: A committed upload (`POST /v1/assets` + commit) from this device.
    asset_id: str = Field(min_length=1, max_length=64)


class MeView(Wire):
    device_id: str
    #: Set once the caller has signed in (a user-typed bearer token); `None`
    #: for an anonymous device. `device_id` above is always the *current*
    #: installation's device id either way.
    user_id: str | None = None
    credits: int
    subscribed: bool
    plan: Literal["free", "subscribed"]
    resets_at: datetime | None
    """When the free tier's or (plan/16 §5.1) a subscriber's monthly credit
    grant next renews. 06 §6.2 calls this `resets_at` and 02 §5.4 calls it
    `renews_at`; both are emitted so neither client reading is wrong, and
    `renews_at` stays null — it names the *billing* renewal date, which lives
    in RevenueCat, not the credit grant date this field already covers."""
    renews_at: datetime | None = None
    #: Set only when signed in.
    profile: ProfileView | None = None
