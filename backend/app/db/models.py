"""The tables.

plan/04-data-model.md §8.1 is the authority on server-side column names and on
the credit ledger's shape; plan/06-milestone-2-backend.md §6.6, §7.3 and §8.2
own the milestone's behaviour. Identity is device-only here (ADR-003 row 13):
the `users` table and the `user_id` foreign keys in 04 §8.1 are the Milestone 3
migration that lands with real accounts, so every `user_id` there is a
`device_id` here and nothing else changes.

Two naming notes, both deliberate:

* Columns follow 04's names (`ordinal`, `had_mask`, `parent_id`, `pruned_at`,
  `user_intent`) while `app/schemas.py` follows 06 §6.3's client-visible names
  (`index`, `has_mask`, `parent_version_id`, `prompt`). Each document is
  authoritative in its own half, and the mapping lives in exactly one place —
  `app/services/projects.py`'s view builder.
* Ids are server-generated ULIDs, not the client-generated uuids 04 §8.1
  describes. The shipped client `Version` already carries `remoteId` and
  `syncState` (mobile/src/domain/types.ts) precisely so a locally-created
  version can acquire a different server identity on upload, so nothing needs
  the two id spaces to be the same. The column is wide enough for a uuid
  either way.
"""

from __future__ import annotations

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, UTCDateTime, utcnow
from app.ids import new_id

ID = String(36)
"""Wide enough for a ULID (26) or a uuid (36)."""


class Platform(enum.StrEnum):
    IOS = "ios"
    ANDROID = "android"


class VersionKind(enum.StrEnum):
    ORIGINAL = "original"
    AI_EDIT = "ai_edit"


class EditStatusValue(enum.StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class EditJobType(enum.StrEnum):
    AI_EDIT = "ai_edit"
    BACKGROUND_REMOVAL = "background_removal"


class LedgerReason(enum.StrEnum):
    """04 §8.1's check constraint, verbatim."""

    SIGNUP_GRANT = "signup_grant"
    MONTHLY_GRANT = "monthly_grant"
    EDIT_DEBIT = "edit_debit"
    EDIT_REFUND = "edit_refund"
    MANUAL_ADJUSTMENT = "manual_adjustment"
    AD_REWARD_GRANT = "ad_reward_grant"
    PURCHASE_GRANT = "purchase_grant"
    #: The +20 sign-in bonus (accounts spec decision #4/#5), distinct from
    #: `SIGNUP_GRANT` (the anonymous first-launch credit) so the two can never
    #: collide on the same `(owner, grant_period)` idempotency key.
    SIGNUP_BONUS = "signup_bonus"
    #: Wipes the unspent remainder of a recurring allowance at the instant
    #: the next period is granted (ADR-003 A5: allowances do not roll over).
    #: A compensating row rather than an UPDATE, because this ledger is
    #: append-only — the expiry stays visible next to what it removed.
    GRANT_EXPIRY = "grant_expiry"
    #: The one-time move of a converting device's unspent balance onto the
    #: account that just signed in (decision #5). Written as a matched pair —
    #: a debit on the device side, a credit on the user side — both tagged
    #: with this reason so they are easy to find together in the ledger.
    DEVICE_MIGRATION = "device_migration"


class AuthProvider(enum.StrEnum):
    APPLE = "apple"
    GOOGLE = "google"
    SUPABASE = "supabase"


class Device(Base):
    """One attested device. Not a person — see 06 §7.4 for what that costs."""

    __tablename__ = "devices"
    __table_args__ = (
        UniqueConstraint("platform", "attestation_key_id", name="uq_device_platform_key"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    platform: Mapped[str] = mapped_column(String(16))
    #: Never logged — 06 §9.1 logs `device_id`, never the raw attestation key.
    attestation_key_id: Mapped[str] = mapped_column(String(256), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    #: Milestone 3 replaces this with a server-verified StoreKit / Play
    #: entitlement (04 §8.1's `entitlements` table). It is here so `GET /me`
    #: has one shape across milestones. Nothing sets it true in M2, and no
    #: client value is ever trusted — 04 §8.3: the server owns money.
    subscribed: Mapped[bool] = mapped_column(Boolean, default=False)
    subscription_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)
    #: Which RevenueCat product the active subscription is, so the grant's
    #: AMOUNT and its CADENCE can both be resolved by a caller that only has
    #: this row — `GET /me` has no RevenueCat snapshot in hand, and without
    #: this it granted every tier on a monthly key, handing a yearly
    #: subscriber their whole yearly allowance twelve times a year.
    #: NULL for a device/user that has never subscribed.
    subscription_product_id: Mapped[str | None] = mapped_column(String(128), default=None)
    #: Reported by the app at attestation (`schemas.DeviceInfo`) for the
    #: operations dashboard: simulator vs real hardware, and which model. NULL
    #: for builds that predate the field. Client-reported, so never trusted
    #: for anything but labelling.
    is_simulator: Mapped[bool | None] = mapped_column(Boolean, default=None)
    model: Mapped[str | None] = mapped_column(String(64), default=None)
    os_version: Mapped[str | None] = mapped_column(String(32), default=None)


class User(Base):
    """A real, federated PhotoPilot account (Sign in with Apple / Google).

    Identity layering (accounts spec decision #1): `Device` stays a device /
    security signal only — attestation, storage FKs, rate limiting. `User` is
    the thing that owns credits and purchases from the moment someone signs
    in. RevenueCat's `appUserID` is this row's id once a user has signed in,
    and stays `Device.id` for everyone who has not.

    One row per `(provider, provider_subject)`, not per person: someone who
    signs in with Apple once and Google once gets two separate `User` rows,
    each able to claim its own `signup_bonus`. That is a known, accepted
    residual risk (decision #5) — cross-provider identity dedup (e.g. by a
    verified email) is explicitly out of scope here.
    """

    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("provider", "provider_subject", name="uq_user_provider_subject"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    provider: Mapped[str] = mapped_column(String(16))
    #: Apple's/Google's `sub` claim — stable for this app (Apple) or this
    #: Google account, and never logged next to anything else identifying.
    provider_subject: Mapped[str] = mapped_column(String(256), index=True)
    email: Mapped[str | None] = mapped_column(String(320), default=None)
    #: What the Profile screen calls this person, and where its initials come
    #: from. Typed at sign-up, seeded from the provider's own name when the
    #: account is created (Google, Apple's first sign-in), editable on the
    #: Account screen. NULL means "never given" — the client falls back to
    #: the email's first letter (Design/design_handoff_profile, "Initials").
    display_name: Mapped[str | None] = mapped_column(String(80), default=None)
    #: The profile photo's object key (`storage.keys.avatar_key`), or NULL for
    #: the initials. Freshly minted per upload, never overwritten, so a
    #: client can cache by key; the previous object is deleted on replace.
    avatar_key: Mapped[str | None] = mapped_column(String(512), default=None)
    #: Decision #5(c): set exactly once, inside the same transaction that
    #: grants the +20 bonus. Read-then-branch-on is not how it is enforced —
    #: `services/identity.py` claims it with a conditional `UPDATE ...
    #: WHERE signup_bonus_claimed = false`, so two concurrent sign-ins for the
    #: same identity cannot both win the bonus.
    signup_bonus_claimed: Mapped[bool] = mapped_column(Boolean, default=False)
    #: Same shape as `Device.subscribed` / `Device.subscription_expires_at`
    #: deliberately — `services/purchases.is_subscribed` reads either
    #: structurally. Set by `services/purchases.sync_purchases` once
    #: RevenueCat's `appUserID` is this row's id (i.e. once signed in).
    subscribed: Mapped[bool] = mapped_column(Boolean, default=False)
    subscription_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)
    #: Which RevenueCat product the active subscription is, so the grant's
    #: AMOUNT and its CADENCE can both be resolved by a caller that only has
    #: this row — `GET /me` has no RevenueCat snapshot in hand, and without
    #: this it granted every tier on a monthly key, handing a yearly
    #: subscriber their whole yearly allowance twelve times a year.
    #: NULL for a device/user that has never subscribed.
    subscription_product_id: Mapped[str | None] = mapped_column(String(128), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class AttestChallenge(Base):
    """A one-shot nonce. Replay is rejected by `used_at`, not by expiry alone."""

    __tablename__ = "attest_challenges"

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    nonce: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime())
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)


class Asset(Base):
    """An upload, before it becomes a project's version 0.

    The client's declared mime, size and dimensions are recorded here and then
    re-validated against the actual object at commit (06 §7.1 row 5) — a
    declaration is a claim, not a fact.

    Retention (`services/gc.py`) deletes the uploaded *bytes* 24 h after upload
    — sooner never, later only while a subscriber's tier retains them — and
    keeps this row as metadata, stamped with `objects_purged_at`. A purged
    upload can no longer be committed, turned into a project, or attached to
    an edit.
    """

    __tablename__ = "assets"

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    storage_key: Mapped[str] = mapped_column(String(512))
    declared_mime_type: Mapped[str] = mapped_column(String(32))
    declared_byte_size: Mapped[int] = mapped_column(Integer)
    declared_width: Mapped[int] = mapped_column(Integer)
    declared_height: Mapped[int] = mapped_column(Integer)
    mime_type: Mapped[str | None] = mapped_column(String(32), default=None)
    byte_size: Mapped[int | None] = mapped_column(Integer, default=None)
    width: Mapped[int | None] = mapped_column(Integer, default=None)
    height: Mapped[int | None] = mapped_column(Integer, default=None)
    committed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, index=True)
    #: When retention deleted this upload's object. The row stays as metadata.
    objects_purged_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)


class Project(Base):
    __tablename__ = "projects"
    #: `ix_projects_device_updated` leads with `device_id`, so it already serves
    #: every device-scoped read: the Projects list (device + updated_at DESC)
    #: uses both columns, and `require_project` finds a row by primary key. A
    #: second standalone index on `device_id` would be write amplification with
    #: no read it could serve that this one cannot.
    __table_args__ = (Index("ix_projects_device_updated", "device_id", "updated_at"),)

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"))
    title: Mapped[str] = mapped_column(String(200), default="")
    #: The project's geometry contract. Every version is normalised to exactly
    #: these dimensions (06 §4.3), so the before/after slider clips two images
    #: of identical size and the version rail does not jump.
    source_width: Mapped[int] = mapped_column(Integer)
    source_height: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    deleted_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)
    active_version_id: Mapped[str | None] = mapped_column(ID, default=None)

    versions: Mapped[list[Version]] = relationship(
        back_populates="project", order_by="Version.ordinal", lazy="selectin"
    )


class Version(Base):
    __tablename__ = "versions"
    __table_args__ = (
        # Not a plain UniqueConstraint: truncation is a soft delete (06 §6.6
        # amendment 2), so regenerating from an earlier version reuses the
        # ordinal a since-pruned version once held — a table-wide constraint
        # would raise IntegrityError on exactly the "go back and generate
        # again" flow §6.6 exists to describe. Scoping the uniqueness to
        # `pruned_at IS NULL` keeps "at most one *live* version per ordinal"
        # true, which is the invariant that actually matters — a pruned row
        # sharing an ordinal with its live replacement is not a conflict, it
        # is the history the soft delete was written to preserve.
        Index(
            "uq_versions_project_ordinal_live",
            "project_id",
            "ordinal",
            unique=True,
            sqlite_where=text("pruned_at IS NULL"),
            postgresql_where=text("pruned_at IS NULL"),
        ),
        Index("ix_versions_project_ordinal", "project_id", "ordinal"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(ID, ForeignKey("projects.id"), index=True)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    #: Null only for the original. A linear chain is a degenerate tree; the
    #: column costs one nullable string and makes branching a UI change later
    #: rather than a data migration (06 §6.6 amendment 1). Do not build branch UI.
    parent_id: Mapped[str | None] = mapped_column(ID, default=None)
    ordinal: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(16))
    label: Mapped[str] = mapped_column(Text, default="")
    had_mask: Mapped[bool] = mapped_column(Boolean, default=False)
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    byte_size: Mapped[int] = mapped_column(Integer)
    #: The `full.jpg` key. The two derivatives are *derived* from the id triple
    #: by `app/storage/keys.py` rather than stored, because a stored key and a
    #: computed key are two sources of truth that will eventually disagree.
    storage_key: Mapped[str] = mapped_column(String(512))

    # --- server-only provenance; never serialised into any client response ---
    # 04 §8.1: this is the enforcement of "the model is never named". The
    # client's VersionProvenance has no field for any of it.
    prompt_version: Mapped[str | None] = mapped_column(String(32), default=None)
    provider: Mapped[str | None] = mapped_column(String(32), default=None)
    provider_model: Mapped[str | None] = mapped_column(String(64), default=None)
    provider_request_id: Mapped[str | None] = mapped_column(String(128), default=None)
    credit_cost: Mapped[int] = mapped_column(Integer, default=0)

    #: The user's editing intent, kept rather than discarded after the call
    #: (ADR-002 §5). Normalised strokes plus the transform — ~2 KB of JSON,
    #: resolution-independent, re-renderable at any size a future mask-aware
    #: provider needs.
    mask_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)

    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    #: Truncation is a soft delete (06 §6.6 amendment 2). Every truncated
    #: version cost a real credit; the object is pruned by a lifecycle rule 30
    #: days later, not by the truncate call. Named to match the client's own
    #: `Version.prunedAt` — one name across both halves.
    pruned_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)
    #: When `app/services/gc.py` deleted this version's stored objects.
    #:
    #: The row itself survives that sweep: `edits.source_version_id` is a real
    #: foreign key, so deleting a version that some edit was generated from
    #: would either fail or force cascading deletes of job history that is
    #: still the audit trail behind a credit. Bytes are the cost that grows;
    #: a few hundred bytes of row is not. This column is what stops the sweep
    #: from re-issuing the same deletes on every run.
    objects_purged_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)

    project: Mapped[Project] = relationship(back_populates="versions")


class Edit(Base):
    """The job row.

    It is what makes the debit and the outcome share a transaction, which is
    what makes "No edit was used" a true sentence rather than a hopeful one.
    """

    __tablename__ = "edits"
    __table_args__ = (
        UniqueConstraint("device_id", "idempotency_key", name="uq_edit_device_idempotency"),
        Index("ix_edits_device_created", "device_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    project_id: Mapped[str] = mapped_column(ID, ForeignKey("projects.id"), index=True)
    source_version_id: Mapped[str] = mapped_column(ID, ForeignKey("versions.id"))
    idempotency_key: Mapped[str] = mapped_column(String(128))
    job_type: Mapped[str] = mapped_column(String(32), default=EditJobType.AI_EDIT)

    status: Mapped[str] = mapped_column(String(16), default=EditStatusValue.QUEUED, index=True)
    #: 0 | 1 | 2, mirroring the processing screen's three labels.
    stage: Mapped[int] = mapped_column(Integer, default=0)

    user_intent: Mapped[str] = mapped_column(Text)
    mask_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    #: Committed asset ids for the user's reference photographs, in the order
    #: they were attached. JSON rather than a join table for the same reason
    #: `mask_json` is: it is read once, whole, by the background task that
    #: runs the edit, and never queried across rows. NULL and [] both mean
    #: "no references" — older rows predate the column.
    reference_asset_ids: Mapped[list[str] | None] = mapped_column(JSON, default=None)
    #: "style" | "scene" — how those references are used (EditCreate's
    #: `reference_role`). Stored because the background task that builds the
    #: prompt reads the edit row, not the request that created it.
    reference_role: Mapped[str] = mapped_column(String(16), default="style", server_default="style")
    aspect_ratio: Mapped[str] = mapped_column(String(8))
    image_size: Mapped[str] = mapped_column(String(8))
    quality: Mapped[str] = mapped_column(String(16), default="standard")
    credit_cost: Mapped[int] = mapped_column(Integer, default=1)

    result_version_id: Mapped[str | None] = mapped_column(ID, default=None)
    failure_kind: Mapped[str | None] = mapped_column(String(32), default=None)
    #: Which ledger owner actually paid for this edit — `None` means the
    #: device did (the only case before accounts existed and the default for
    #: every anonymous edit since). Recorded at debit time rather than derived
    #: later, because "was the caller signed in" can change on the very next
    #: request and a refund must return credits to whoever actually paid,
    #: never to whoever happens to be signed in when the job fails.
    credit_owner_user_id: Mapped[str | None] = mapped_column(
        ID, ForeignKey("users.id"), default=None
    )
    #: Both are booleans rather than one enum because they are independently
    #: true: a refunded edit was also debited, and the pair is what the ledger
    #: is reconciled against.
    credit_debited: Mapped[bool] = mapped_column(Boolean, default=False)
    credit_refunded: Mapped[bool] = mapped_column(Boolean, default=False)

    # --- observability (06 §9.1); server-side only, never in a response ------
    provider: Mapped[str | None] = mapped_column(String(32), default=None)
    #: ADR-004. Set once at `create_edit` time to the router's actual pick —
    #: `Version.provider_model` (above) then copies this rather than
    #: re-deriving it, so a router that chose a non-default model is recorded
    #: correctly even if `settings.gemini_model` (or any single setting)
    #: disagrees with what actually ran.
    provider_model: Mapped[str | None] = mapped_column(String(64), default=None)
    prompt_version: Mapped[str | None] = mapped_column(String(32), default=None)
    provider_http_status: Mapped[int | None] = mapped_column(Integer, default=None)
    provider_latency_ms: Mapped[int | None] = mapped_column(Integer, default=None)
    error_category: Mapped[str | None] = mapped_column(String(32), default=None)
    #: Feeds the daily spend ceiling (06 §7.1 row 4) and the one dashboard that
    #: matters in M2 (§9.4).
    estimated_cost_usd: Mapped[float] = mapped_column(Float, default=0.0)

    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)


class CreditLedger(Base):
    """Append-only. The balance is a projection, never a mutable column, so a
    double-debit is visible rather than silent (04 §8.1, 06 §7.3).

    `uq_credit_ledger_one_per_edit` is the part that matters: it makes a
    double-debit and a double-refund impossible at the database level rather
    than impossible-if-the-code-is-right.
    """

    __tablename__ = "credit_ledger"
    __table_args__ = (
        Index("ix_credit_ledger_device_created", "device_id", "created_at"),
        Index("ix_credit_ledger_user_created", "user_id", "created_at"),
        UniqueConstraint("edit_id", "reason", name="uq_credit_ledger_one_per_edit"),
        #: One grant per device per period. `YYYY-MM` for a grant row and NULL
        #: for everything else — and NULLs are distinct in SQL, so this
        #: constrains only the grants.
        UniqueConstraint("device_id", "grant_period", name="uq_ledger_device_grant_period"),
        #: Same idea, for a signed-in owner's recurring (Pro) grant.
        UniqueConstraint("user_id", "grant_period", name="uq_ledger_user_grant_period"),
        #: Accounts spec decision #8: any transaction tied to an external
        #: event — a store `transaction_id`, an AdMob reward callback, a
        #: device migration keyed by the converting device's id, a signup
        #: bonus keyed by the user's own id — gets this uniqueness for free,
        #: so a retried callback or a retried sign-in can never double-grant.
        #: `external_ref` is NULL for `edit_debit`/`edit_refund`/manual rows,
        #: and NULLs don't constrain each other.
        Index(
            "uq_credit_ledger_reason_external_ref",
            "reason",
            "external_ref",
            unique=True,
            sqlite_where=text("external_ref IS NOT NULL"),
            postgresql_where=text("external_ref IS NOT NULL"),
        ),
        #: A row belongs to a device OR a user, never both — the anonymised
        #: (both-NULL) shape from account deletion is still allowed.
        CheckConstraint(
            "NOT (device_id IS NOT NULL AND user_id IS NOT NULL)",
            name="ck_credit_ledger_single_owner",
        ),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    #: Nullable *only* so account deletion can sever it. 07 §5.3 is explicit
    #: that ledger rows are not hard-deleted with the account — financial
    #: records carry statutory retention — so deletion anonymises instead:
    #: `device_id` and `edit_id` are nulled and the amounts and timestamps
    #: stay. Every row this service writes sets it; a NULL means "this
    #: belonged to an account that has since been deleted", and nothing but
    #: `services/account.py` ever produces one.
    #:
    #: Both unique constraints above tolerate that by construction, because
    #: NULLs are distinct in SQL: anonymised grant rows collapse to
    #: `(NULL, 'YYYY-MM')` and stop constraining each other, which is correct —
    #: they no longer describe a device whose grants could double.
    device_id: Mapped[str | None] = mapped_column(
        ID, ForeignKey("devices.id"), index=True, default=None
    )
    #: The signed-in owner, mutually exclusive with `device_id` (see
    #: `ck_credit_ledger_single_owner`). Nullable for the same reason
    #: `device_id` is: anonymisation on account deletion severs this too,
    #: were a `User` row ever hard-deleted (it is not, today — 04 §8.1's
    #: retention rule for the ledger applies here unchanged).
    user_id: Mapped[str | None] = mapped_column(ID, ForeignKey("users.id"), default=None)
    delta: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(String(32))
    edit_id: Mapped[str | None] = mapped_column(ID, ForeignKey("edits.id"), default=None)
    #: The external event this row corresponds to, when it corresponds to
    #: one at all — a RevenueCat `transaction_id`, an AdMob callback
    #: `transaction_id`, a converting device's id, or a user's own id for
    #: its one-shot signup bonus. See `uq_credit_ledger_reason_external_ref`.
    external_ref: Mapped[str | None] = mapped_column(String(128), default=None)
    #: Written inside the same transaction as the row itself. The balance is
    #: still the sum; this is the audit trail that says what the writer
    #: believed at the time, so a disagreement is detectable.
    balance_after: Mapped[int] = mapped_column(Integer)
    grant_period: Mapped[str | None] = mapped_column(String(7), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class AdAttempt(Base):
    """A single AdMob SSV callback can complete this attempt only once."""

    __tablename__ = "ad_attempts"
    __table_args__ = (
        UniqueConstraint("transaction_id", name="uq_ad_attempt_transaction"),
        Index("ix_ad_attempt_device_purpose", "device_id", "purpose"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    #: Who to credit when the SSV callback lands, captured at attempt-creation
    #: time from the caller's identity. AdMob's callback carries no bearer
    #: token at all (Google calls it, not the client), so this is the only
    #: place that can know whether the watcher was signed in. `None` means
    #: "credit the device" — the anonymous-tier default.
    user_id: Mapped[str | None] = mapped_column(ID, ForeignKey("users.id"), default=None)
    purpose: Mapped[str] = mapped_column(String(16))  # generate | download
    transaction_id: Mapped[str | None] = mapped_column(String(128), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)
    consumed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), default=None)


class AdRewardDailyCap(Base):
    """Accounts spec decision #2: a device-level daily ceiling on rewarded-ad
    *credit grants*, enforced by a single atomic UPSERT rather than a
    read-then-write — see `services/ads.reserve_daily_ad_reward`. Scoped to
    `device_id` regardless of sign-in state: it is an abuse limit on the
    device watching ads, not a statement about whose balance the reward
    eventually lands in.
    """

    __tablename__ = "ad_reward_daily_caps"
    __table_args__ = (
        UniqueConstraint("device_id", "day", name="uq_ad_reward_daily_cap_device_day"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    #: `YYYY-MM-DD`, UTC. A plain string key (like `CreditLedger.grant_period`)
    #: rather than a `Date` column, so the same upsert SQL string works
    #: unchanged on SQLite and Postgres.
    day: Mapped[str] = mapped_column(String(10))
    count: Mapped[int] = mapped_column(Integer, default=0)


class PurchaseGrant(Base):
    """One RevenueCat non-subscription transaction, credited exactly once.

    `id` (the RevenueCat `transaction_id`) is the real dedup key and is global
    — it does not care which owner column is set, which is what makes this
    table safe to leave exactly as-is for every purchase already recorded
    against a `device_id` (accounts spec decision #7: existing device-keyed
    purchasers are out of scope; this is not a backfill, it is the same table
    now also accepting the other kind of owner going forward).
    """

    __tablename__ = "purchase_grants"
    __table_args__ = (
        #: At most one owner. Neither is the anonymised shape account
        #: deletion leaves behind (migration 0019), as for the ledger.
        CheckConstraint(
            "NOT (device_id IS NOT NULL AND user_id IS NOT NULL)",
            name="ck_purchase_grant_single_owner",
        ),
    )
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    device_id: Mapped[str | None] = mapped_column(
        ID, ForeignKey("devices.id"), index=True, default=None
    )
    user_id: Mapped[str | None] = mapped_column(
        ID, ForeignKey("users.id"), index=True, default=None
    )
    product_id: Mapped[str] = mapped_column(String(128))
    credits: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class SafetyBlock(Base):
    """One row per content-blocked generation.

    Safety blocks are refunded (06 §13 decision 4), and an unconditional refund
    is an unlimited free retry loop against a moderation endpoint — so they are
    also counted, and generation soft-locks after five in 24 h.
    """

    __tablename__ = "safety_blocks"
    __table_args__ = (Index("ix_safety_blocks_device_created", "device_id", "created_at"),)

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    edit_id: Mapped[str | None] = mapped_column(ID, ForeignKey("edits.id"), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class GeneratedContentReport(Base):
    """A user's in-app flag of one AI-generated result.

    The report deliberately records only the result version and a compact
    category. It gives moderation an actionable pointer without duplicating
    the user's photograph or prompt into another retention surface.
    """

    __tablename__ = "generated_content_reports"
    __table_args__ = (
        UniqueConstraint("device_id", "version_id", name="uq_report_device_version"),
        Index("ix_generated_content_reports_created", "created_at"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ID, ForeignKey("devices.id"), index=True)
    version_id: Mapped[str] = mapped_column(ID, ForeignKey("versions.id"), index=True)
    category: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class OwnerKind(enum.StrEnum):
    """Which ledger owner column an operator record points at."""

    DEVICE = "device"
    USER = "user"


class AdminTag(Base):
    """An operator's label on a device or account — "tester", "vip", ...

    Polymorphic on purpose (`owner_kind` + `owner_id`, no foreign key): a tag
    has to be attachable to either identity the ledger knows, and it is
    operator metadata, not part of the user's own data model. Account deletion
    removes a device's tags explicitly (`services/account.py`).
    """

    __tablename__ = "admin_tags"
    __table_args__ = (
        UniqueConstraint("owner_kind", "owner_id", "label", name="uq_admin_tag_owner_label"),
        Index("ix_admin_tags_owner", "owner_kind", "owner_id"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    owner_kind: Mapped[str] = mapped_column(String(8))
    owner_id: Mapped[str] = mapped_column(ID)
    label: Mapped[str] = mapped_column(String(32))
    note: Mapped[str | None] = mapped_column(String(280), default=None)
    created_by: Mapped[str] = mapped_column(String(160))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class AdminAuditEvent(Base):
    """Append-only record of every operator write: who, what, to whom, why.

    A manual credit adjustment's ledger row says *that* the balance moved;
    this row says who moved it and the reason they typed, linked by
    `ledger_id`.
    """

    __tablename__ = "admin_audit_events"
    __table_args__ = (
        Index("ix_admin_audit_owner_created", "owner_kind", "owner_id", "created_at"),
        Index("ix_admin_audit_created", "created_at"),
    )

    id: Mapped[str] = mapped_column(ID, primary_key=True, default=new_id)
    actor: Mapped[str] = mapped_column(String(160))
    action: Mapped[str] = mapped_column(String(32))
    owner_kind: Mapped[str] = mapped_column(String(8))
    owner_id: Mapped[str] = mapped_column(ID)
    delta: Mapped[int | None] = mapped_column(Integer, default=None)
    detail: Mapped[str | None] = mapped_column(String(280), default=None)
    ledger_id: Mapped[str | None] = mapped_column(ID, default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class AccountDevice(Base):
    """A device a signed-in account has used, recorded at every sign-in.

    The ledger's `device_migration` pair only exists when there were credits
    to move, and an edit only links the two once the account pays for one;
    this row makes "this phone belongs to that account" true from the first
    sign-in, which is what lets the operations directory show one row per
    person instead of a separate anonymous-looking device.
    """

    __tablename__ = "account_devices"

    user_id: Mapped[str] = mapped_column(ID, ForeignKey("users.id"), primary_key=True)
    device_id: Mapped[str] = mapped_column(
        ID, ForeignKey("devices.id"), primary_key=True, index=True
    )
    first_signed_in_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    last_signed_in_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class OwnerAlias(Base):
    """A human-readable, unique name for a device or account — generated
    (`amber-otter-42`) when the identity is created, renamable by an
    operator. `alias_key` (lower-cased, whitespace-collapsed) is what is
    unique, so "Osama iPhone" and "osama  iphone" cannot both exist.
    Polymorphic like `AdminTag`; account deletion removes a device's."""

    __tablename__ = "owner_aliases"
    __table_args__ = (UniqueConstraint("alias_key", name="uq_owner_alias_key"),)

    owner_kind: Mapped[str] = mapped_column(String(8), primary_key=True)
    owner_id: Mapped[str] = mapped_column(ID, primary_key=True)
    alias: Mapped[str] = mapped_column(String(40))
    alias_key: Mapped[str] = mapped_column(String(40))
    #: "auto" for a generated alias, else the operator who set it.
    set_by: Mapped[str] = mapped_column(String(160), default="auto")
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
