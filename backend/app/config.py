"""Typed configuration, and the boot-time assertions that make a misconfigured
production deploy a startup crash instead of a silent outage.

See plan/06-milestone-2-backend.md §2.1. The `_production_is_real` validator is
the point of the file: a service that boots in production against the mock
provider serves every user a Pillow-filtered copy of their own photograph while
charging real credits, and nobody notices for a day.
"""

from __future__ import annotations

import os
from functools import lru_cache
from typing import Literal

from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

Env = Literal["local", "ci", "testing", "staging", "production"]
ProviderName = Literal["gemini", "mock"]


def settings_env_file() -> str:
    """Return the explicitly selected local settings file.

    Hosted environments inject variables directly and do not set this. Local
    commands can select ``.env.development`` or ``.env.production`` without
    copying secrets between files or changing application code.
    """

    return os.environ.get("PHOTOPILOT_ENV_FILE", ".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="PHOTOPILOT_",
        frozen=True,
        extra="forbid",
    )

    env: Env = "local"
    provider: ProviderName = "mock"

    # --- provider -----------------------------------------------------------
    gemini_api_key: SecretStr | None = None
    gemini_model: str = "gemini-3.1-flash-image"
    gemini_timeout_s: float = 90.0
    #: §4.4 / §13 decision 3 — false, so the user's photograph is not retained
    #: for 55 days by a third party. PhotoPilot never uses multi-turn.
    gemini_store: bool = False
    #: §6.5 — the server marks a job failed at `gemini_timeout_s + grace`. The
    #: client's own ceiling is derived from this and is strictly later
    #: (ADR-003 row 11).
    job_grace_s: float = 15.0

    # --- ADR-004: additional router candidates (all optional) ---------------
    #: Unset by default. `registry.get_available_providers` only registers
    #: OpenAI's catalog rows when this is present, so an unconfigured deploy
    #: routes exactly like it did before ADR-004 — Gemini/Mock only.
    openai_api_key: SecretStr | None = None
    openai_timeout_s: float = 60.0
    #: Unset by default; same "additive, gated by presence" rule as above.
    #: One token authorises every Replicate-hosted model in `catalog.py`.
    replicate_api_token: SecretStr | None = None
    replicate_timeout_s: float = 150.0
    """Replicate's predictions API is poll-based and can cold-start a model
    that has not served a request recently — longer than Gemini's single
    synchronous call. See `model_router.provider_timeout_s`."""
    #: Leave false. `catalog.py`'s `qwen-image-edit` row is marked
    #: `verified=False` because its Replicate price rests on evidence ADR-004
    #: itself flagged as stale — this is the switch that would let
    #: `model_router.rank` route to it anyway, and it exists so that decision
    #: is a deliberate, named settings change, not a silent default.
    router_allow_unverified_models: bool = False

    # --- persistence --------------------------------------------------------
    database_url: str = "sqlite+aiosqlite:///./photopilot.db"

    # --- redacted operations projection ------------------------------------
    # Optional locally; set on Railway testing and production. The selected
    # database is derived from `env` so a production process cannot be pointed
    # at the testing namespace by a single mistyped variable.
    mongodb_uri: SecretStr | None = None
    mongodb_generations_collection: str = "generations"
    mongodb_queue_size: int = 1_000
    mongodb_batch_size: int = 50
    mongodb_testing_retention_days: int = 14
    mongodb_production_retention_days: int = 30

    # --- operator admin API -------------------------------------------------
    #: The bearer secret the private operations dashboard presents to
    #: `/v1/admin/*`. Unset means the admin routes are not mounted at all — a
    #: 404, not a 401 — so an environment that never configured it has no
    #: operator write surface to probe. Distinct from every other secret here,
    #: and different per environment, so a testing token can never move
    #: production credits.
    admin_api_token: SecretStr | None = None
    #: Largest single manual credit adjustment, in either direction. A typo
    #: of one extra zero is the realistic failure, and this turns it into a
    #: refused request instead of a thousand free edits.
    admin_max_credit_adjustment: int = 5_000

    # --- object storage -----------------------------------------------------
    s3_bucket: str = "photopilot-local"
    s3_region: str = "eu-west-1"
    s3_endpoint_url: str | None = None  # set for R2/MinIO; None means AWS
    s3_access_key_id: SecretStr | None = None
    s3_secret_access_key: SecretStr | None = None
    signed_get_ttl_s: int = 900
    signed_put_ttl_s: int = 300
    #: Where `LocalObjectStore` (local/ci only — see app/storage/local.py) keeps
    #: its files. Irrelevant once s3_endpoint_url or a production-like env
    #: selects S3ObjectStore instead.
    local_storage_dir: str = "./.data/objects"

    # --- auth ---------------------------------------------------------------
    jwt_signing_key: SecretStr | None = None
    jwt_ttl_s: int = 900
    attest_challenge_ttl_s: int = 120
    #: When false (local/ci only) the attestation payload is accepted without a
    #: cryptographic check so the flow is exercisable without Apple/Google
    #: hardware. Forced true in staging and production by the validator below.
    attest_enforce: bool = False
    # Mirrored here so strict dotenv validation accepts a complete local
    # profile. The attestation implementation reads the same values through
    # AttestSettings, whose smaller model keeps that subsystem independently
    # testable.
    attest_ios_bundle_id: str | None = None
    attest_apple_team_id: str | None = None
    attest_apple_root_ca_path: str | None = None
    attest_android_package_name: str | None = None
    attest_play_decryption_key: SecretStr | None = None
    attest_play_verification_key: str | None = None

    # --- sign in with Apple / Google (accounts spec) -----------------------
    #: The audience Apple's identity token must carry. For a native iOS app
    #: this is the app's bundle id — the same value App Attest already
    #: verifies against (`attest_ios_bundle_id`), reused here rather than
    #: duplicated, because Sign in with Apple issues its token to that same
    #: bundle id when the *native* `AuthenticationServices` flow is used
    #: (`expo-apple-authentication`, not a web/Services-ID redirect flow).
    apple_signin_client_id: str | None = None
    #: The OAuth 2.0 client id `google-auth`'s `verify_oauth2_token` checks
    #: the token's `aud` against. `@react-native-google-signin/google-signin`
    #: is configured with this same value's *Web* client id counterpart
    #: (`webClientId`) so the native SDK requests an id token audienced to it
    #: — see mobile/src/commerce/signIn.ts.
    google_oauth_client_id: str | None = None
    #: Supabase verifies the bearer access token at its Auth API before this
    #: service resolves it to a PhotoPilot account. Both values are public
    #: client configuration, never a service-role key.
    supabase_url: str | None = None
    supabase_publishable_key: str | None = None
    #: The one Supabase credential that is NOT public: account deletion uses
    #: it to delete the Auth user (`DELETE /auth/v1/admin/users/{id}`), so a
    #: deleted account cannot sign straight back in to a fresh one. Never
    #: sent anywhere but that endpoint. Deletion of a Supabase-backed account
    #: refuses to run outside local/ci without it.
    supabase_secret_key: SecretStr | None = None
    #: Supabase Auth's "Send Email" hook secret (`v1,whsec_...`, from the
    #: dashboard's Authentication → Hooks). Set together with
    #: `brevo_api_key`, it mounts `POST /v1/hooks/supabase/send-email`, and
    #: every auth email — sign-up confirmation, password reset, invite — is
    #: sent by this service through Brevo instead of by Supabase's mailer.
    supabase_email_hook_secret: SecretStr | None = None

    # --- email ---------------------------------------------------------------
    #: Brevo transactional-email API key (`xkeysib-...`), one per environment.
    #: The primary sender.
    brevo_api_key: SecretStr | None = None
    #: Resend API key (`re_...`). The fallback: used only when Brevo is unset
    #: or refuses a message. Set in production; the sender domain must be
    #: verified in Resend too.
    resend_api_key: SecretStr | None = None
    #: Must be a sender (or domain) verified in the Brevo account.
    email_sender_address: str = "no-reply@photopilot.art"
    email_sender_name: str = "PhotoPilot"

    # --- entitlement and spend ---------------------------------------------
    # First-launch offer: one standard edit's worth of credit, granted only
    # on first attestation.
    free_signup_credits: int = 10
    free_credits_per_month: int = 0
    #: plan/16-pricing-and-margin.md §3 — what one edit costs, by quality
    #: tier. Centralised here rather than as literals in
    #: `services/edits.start_edit`, so the credit denomination lives in one
    #: place: the tiers' *ratio* (high = 2x standard) is the pricing
    #: decision, and these absolute numbers are the denomination.
    edit_credit_cost_standard: int = 10
    edit_credit_cost_high: int = 20
    #: Background removal is deterministic local inference, priced separately
    #: from provider-backed generations.
    #: One backend credit; mobile renders the product's 10x display unit.
    background_removal_credit_cost: int = 1
    #: plan/16-pricing-and-margin.md §5.1/§5 — a subscribed device draws from
    #: this recurring grant through the same ledger and `debit_for_edit` path
    #: as everyone else, instead of bypassing the ledger entirely.
    #: Differentiated per tier (§5's table) rather than one flat number across
    #: monthly/quarterly/yearly: `services/purchases.sync_purchases` reads
    #: whichever of these three fields matches the product RevenueCat's
    #: subscriber snapshot shows active, via `pro_grant_credits_for_product`
    #: below, rather than this field alone.
    #: plan/16 §5 — `photopilot_pro_weekly`'s own recurring grant. Set
    #: slightly above a strict pro-rata quarter of the monthly grant
    #: (280/4.33 = 65), because a weekly subscriber pays a premium per unit
    #: time; monthly remains far better value per edit, which is the whole
    #: point of the ladder.
    pro_weekly_grant_credits: int = 70
    pro_monthly_grant_credits: int = 280
    #: plan/16-pricing-and-margin.md §5 — `photopilot_pro_quarterly`'s own
    #: recurring grant (750/quarter, not the same per-period amount as the
    #: monthly tier).
    pro_quarterly_grant_credits: int = 750
    #: plan/16-pricing-and-margin.md §5 — `photopilot_pro_yearly`'s own
    #: recurring grant (2,600/year).
    pro_yearly_grant_credits: int = 2600
    #: Accounts spec decision #2 — device-level ceilings on rewarded-ad
    #: credit grants (one per verified ad), enforced atomically by
    #: `services/ads.reserve_ad_reward`. The weekly cap keeps a free user's
    #: ad credits (6 x 10 = 60) below the cheapest plan, Weekly's 70.
    ad_reward_daily_cap: int = 2
    ad_reward_weekly_cap: int = 6
    #: What one verified rewarded ad is worth — one standard edit. Distinct
    #: from the AdMob SSV callback's own `reward_amount`, which is the ad
    #: unit's store-registered reward value and stays 1.
    ad_reward_grant_credits: int = 10
    #: Accounts spec decisions #4/#5 — granted once per account, the first
    #: time `User.signup_bonus_claimed` is set.
    signin_bonus_credits: int = 20
    admob_generate_ad_unit_id: str | None = None
    admob_download_ad_unit_id: str | None = None
    admob_ios_generate_ad_unit_id: str | None = None
    admob_ios_download_ad_unit_id: str | None = None
    admob_android_generate_ad_unit_id: str | None = None
    admob_android_download_ad_unit_id: str | None = None
    #: plan/19: the private Cloud Storage bucket the template catalogue and
    #: its pictures live in. Unset (local, CI, an environment not yet set up)
    #: and `/v1/templates/catalog` answers 404, so the app keeps its bundled
    #: shelf.
    templates_bucket: str | None = None
    #: How long a signed picture link is good for. The app downloads each
    #: picture once, right after it gets the catalogue, so this only has to
    #: outlast a slow connection.
    templates_url_ttl_seconds: int = 3600
    revenuecat_server_api_key: SecretStr | None = None
    revenuecat_credit_pack_5_id: str = "photopilot_credits_5"
    revenuecat_credit_pack_20_id: str = "photopilot_credits_20"
    #: plan/16-pricing-and-margin.md §4 — kept alongside the product ids above
    #: so `services/purchases.sync_purchases` builds its product-id→credits
    #: map from settings instead of a second, hand-duplicated literal.
    credit_pack_5_credits: int = 50
    credit_pack_20_credits: int = 200
    revenuecat_pro_weekly_id: str = "photopilot_pro_weekly"
    revenuecat_pro_monthly_id: str = "photopilot_pro_monthly"
    revenuecat_pro_quarterly_id: str = "photopilot_pro_quarterly"
    revenuecat_pro_yearly_id: str = "photopilot_pro_yearly"
    daily_spend_ceiling_usd: float = 25.0
    max_upload_bytes: int = 12 * 1024 * 1024
    #: §7.3 — safety blocks are refunded, but counted, and generation soft-locks
    #: after this many in 24 h so a refund is not an unlimited free retry loop
    #: against a moderation endpoint.
    safety_block_daily_limit: int = 5

    # --- retention (§8.4) ---------------------------------------------------
    #: How long an uploaded-but-never-committed asset survives before
    #: `app/services/gc.py` deletes it. 06 §8.4 describes these three windows
    #: as object-store lifecycle rules; they are implemented as a sweep instead
    #: because a lifecycle rule cannot also delete the database row that points
    #: at the object, and a row pointing at nothing renders a broken tile
    #: forever. The sweep has to be scheduled — see `app/cli.py`.
    gc_incoming_ttl_h: int = 24
    #: How long a version's stored objects survive on a device that has never
    #: subscribed — "no persistent cloud storage" on the free tier (04 §8.1
    #: decision D8). Measured from the version's own `created_at`, and applies
    #: equally to a live version and a pruned one; a currently-subscribed
    #: device is never reached by this window at all (D8's "every version kept
    #: in the cloud" is the point of paying).
    gc_free_tier_version_ttl_h: int = 24
    #: How long a lapsed subscriber keeps the versions they made *while
    #: paying*, measured from `Device.subscription_expires_at`. Thirty days so
    #: resubscribing within the month does not lose anything (04 §8.1 D8). A
    #: version made after the device had already lapsed gets none of this
    #: grace — it ages out on `gc_free_tier_version_ttl_h` from its own
    #: `created_at` like any other free-tier version.
    gc_lapsed_subscription_grace_d: int = 30
    #: How long a spent or expired attestation challenge row survives. Nothing
    #: reads it after `consume_challenge`; it is kept briefly so a replay is
    #: still *identifiable* in a log rather than merely absent.
    gc_challenge_ttl_h: int = 24

    # --- rate limits (§7.1 row 3) ------------------------------------------
    device_rpm: int = 6
    device_rph: int = 40
    ip_rpm: int = 30
    ip_rph: int = 300

    # --- mock provider (non-production only) -------------------------------
    #: ADR-003 row 12 — one name on both sides of the wire.
    mock_speed: float = 1.0
    mock_failure_rate: float = 0.0
    mock_failure_kind: str | None = None

    @model_validator(mode="after")
    def _production_is_real(self) -> Settings:
        # Every hosted environment exercises the real provider, database and
        # signing path. `testing` deliberately differs in exactly one place:
        # device attestation may be disabled so a directly installed APK can
        # reach the real backend before Play Console/App Attest credentials
        # exist. Staging and production retain the hard attestation guard.
        if self.env in ("testing", "staging", "production"):
            if self.provider != "gemini":
                raise ValueError(f"{self.env} must use the gemini provider")
            if not self.gemini_api_key:
                raise ValueError("PHOTOPILOT_GEMINI_API_KEY is required outside local/ci")
            if not self.jwt_signing_key:
                raise ValueError("PHOTOPILOT_JWT_SIGNING_KEY is required outside local/ci")
            if self.database_url.startswith("sqlite"):
                raise ValueError("sqlite is a local-development compromise only (§1.1)")
        if self.env in ("staging", "production") and not self.attest_enforce:
            raise ValueError("PHOTOPILOT_ATTEST_ENFORCE must be true in staging/production")
        if self.mongodb_queue_size < 1 or self.mongodb_batch_size < 1:
            raise ValueError("MongoDB queue and batch sizes must be positive")
        if self.mongodb_batch_size > self.mongodb_queue_size:
            raise ValueError("MongoDB batch size cannot exceed queue size")
        if self.admin_api_token is not None and len(self.admin_api_token.get_secret_value()) < 32:
            raise ValueError("PHOTOPILOT_ADMIN_API_TOKEN must be at least 32 characters")
        if self.admin_max_credit_adjustment < 1:
            raise ValueError("PHOTOPILOT_ADMIN_MAX_CREDIT_ADJUSTMENT must be positive")
        return self

    @property
    def is_production_like(self) -> bool:
        return self.env in ("staging", "production")

    @property
    def mongodb_database(self) -> str:
        return "photopilot_production" if self.env == "production" else "photopilot_testing"

    @property
    def mongodb_retention_days(self) -> int:
        return (
            self.mongodb_production_retention_days
            if self.env == "production"
            else self.mongodb_testing_retention_days
        )

    def pro_grant_credits_for_product(self, product_id: str | None) -> int:
        """plan/16-pricing-and-margin.md §5 — the recurring per-period Pro
        grant, differentiated by which of the three subscription products the
        subscriber is actually on. ``product_id=None`` (a caller that only
        knows the owner *is* subscribed, not to which product — see
        `services.credits.ensure_period_grant`'s callers outside
        `sync_purchases`) falls back to the monthly amount, the one number
        every tier used before the grants were split per plan.
        """
        if product_id == self.revenuecat_pro_weekly_id:
            return self.pro_weekly_grant_credits
        if product_id == self.revenuecat_pro_quarterly_id:
            return self.pro_quarterly_grant_credits
        if product_id == self.revenuecat_pro_yearly_id:
            return self.pro_yearly_grant_credits
        return self.pro_monthly_grant_credits

    def grant_cadence_for_product(self, product_id: str | None) -> str:
        """How often this product's grant RENEWS — and therefore how often
        its unused credits are wiped (ADR-003 A5: grants do not roll over).

        This has to match the product's real billing period. It previously
        did not exist and every tier was granted on a monthly key, which
        handed a yearly subscriber their whole yearly allowance twelve times
        a year. Returns one of `weekly` / `monthly` / `quarterly` / `yearly`;
        `None` falls back to monthly for the same reason
        `pro_grant_credits_for_product` does.
        """
        if product_id == self.revenuecat_pro_weekly_id:
            return "weekly"
        if product_id == self.revenuecat_pro_quarterly_id:
            return "quarterly"
        if product_id == self.revenuecat_pro_yearly_id:
            return "yearly"
        return "monthly"

    def jwt_key(self) -> str:
        """The signing key, with a fixed non-secret fallback for local/ci only.

        There is no fallback in a production-like environment — the validator
        above has already refused to boot without a real key.
        """
        if self.jwt_signing_key is not None:
            return self.jwt_signing_key.get_secret_value()
        if self.is_production_like:  # pragma: no cover — unreachable via validator
            raise RuntimeError("no JWT signing key outside local/ci")
        return "local-development-only-not-a-secret"


@lru_cache
def get_settings() -> Settings:
    return Settings(_env_file=settings_env_file())
