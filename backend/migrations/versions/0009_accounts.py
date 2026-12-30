"""Real accounts: users, the owner-generalised credit ledger, and the
rewarded-ad daily cap.

Accounts spec decisions #1, #2, #5, #8. `users` is new. Four existing tables
gain an optional `user_id` owner alongside their existing `device_id`:
`credit_ledger` (the ledger itself), `purchase_grants` (whose `device_id`
becomes nullable — a purchase now belongs to exactly one of `device_id` /
`user_id`, never both, never neither), `ad_attempts` (so the AdMob SSV
callback, which carries no bearer token, knows whose balance to credit), and
`edits` (`credit_owner_user_id`, so a refund returns credits to whoever
actually paid, not to whoever happens to be signed in when the job fails).

Existing device-keyed rows are untouched — accounts spec decision #7 is
explicit that a backfill for already-existing device-scoped purchasers is out
of scope; every new column here defaults to NULL, which for these tables
means "the legacy, device-owned shape," so no existing row's meaning changes.

`batch_alter_table` is used for every ALTER on an existing table — new check
constraints and a nullability change on SQLite are exactly the "cannot ALTER
a constraint" case `migrations/env.py`'s module docstring already names, and
batch mode is the one thing that makes the same migration script correct on
both SQLite and Postgres.

Revision ID: 0009
Revises: 0008
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: Wide enough for a ULID (26) or a uuid (36) — app/db/models.py's `ID`.
ID = sa.String(36)


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", ID, nullable=False),
        sa.Column("provider", sa.String(16), nullable=False),
        sa.Column("provider_subject", sa.String(256), nullable=False),
        sa.Column("email", sa.String(320), nullable=True),
        sa.Column("signup_bonus_claimed", sa.Boolean(), nullable=False),
        sa.Column("subscribed", sa.Boolean(), nullable=False),
        sa.Column("subscription_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("provider", "provider_subject", name="uq_user_provider_subject"),
    )
    op.create_index("ix_users_provider_subject", "users", ["provider_subject"], unique=False)

    with op.batch_alter_table("credit_ledger") as batch_op:
        batch_op.add_column(sa.Column("user_id", ID, nullable=True))
        batch_op.add_column(sa.Column("external_ref", sa.String(128), nullable=True))
        batch_op.create_foreign_key("fk_credit_ledger_user_id_users", "users", ["user_id"], ["id"])
        batch_op.create_unique_constraint(
            "uq_ledger_user_grant_period", ["user_id", "grant_period"]
        )
        batch_op.create_check_constraint(
            "ck_credit_ledger_single_owner",
            "NOT (device_id IS NOT NULL AND user_id IS NOT NULL)",
        )
    op.create_index("ix_credit_ledger_user_created", "credit_ledger", ["user_id", "created_at"])
    op.create_index(
        "uq_credit_ledger_reason_external_ref",
        "credit_ledger",
        ["reason", "external_ref"],
        unique=True,
        sqlite_where=sa.text("external_ref IS NOT NULL"),
        postgresql_where=sa.text("external_ref IS NOT NULL"),
    )

    with op.batch_alter_table("purchase_grants") as batch_op:
        batch_op.alter_column("device_id", existing_type=ID, nullable=True)
        batch_op.add_column(sa.Column("user_id", ID, nullable=True))
        batch_op.create_foreign_key(
            "fk_purchase_grants_user_id_users", "users", ["user_id"], ["id"]
        )
        batch_op.create_check_constraint(
            "ck_purchase_grant_single_owner",
            "NOT (device_id IS NOT NULL AND user_id IS NOT NULL) "
            "AND (device_id IS NOT NULL OR user_id IS NOT NULL)",
        )
    op.create_index("ix_purchase_grants_user_id", "purchase_grants", ["user_id"])

    with op.batch_alter_table("ad_attempts") as batch_op:
        batch_op.add_column(sa.Column("user_id", ID, nullable=True))
        batch_op.create_foreign_key("fk_ad_attempts_user_id_users", "users", ["user_id"], ["id"])

    with op.batch_alter_table("edits") as batch_op:
        batch_op.add_column(sa.Column("credit_owner_user_id", ID, nullable=True))
        batch_op.create_foreign_key(
            "fk_edits_credit_owner_user_id_users", "users", ["credit_owner_user_id"], ["id"]
        )

    op.create_table(
        "ad_reward_daily_caps",
        sa.Column("id", ID, nullable=False),
        sa.Column("device_id", ID, nullable=False),
        sa.Column("day", sa.String(10), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["device_id"], ["devices.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("device_id", "day", name="uq_ad_reward_daily_cap_device_day"),
    )
    op.create_index("ix_ad_reward_daily_caps_device_id", "ad_reward_daily_caps", ["device_id"])


def downgrade() -> None:
    op.drop_index("ix_ad_reward_daily_caps_device_id", table_name="ad_reward_daily_caps")
    op.drop_table("ad_reward_daily_caps")

    with op.batch_alter_table("edits") as batch_op:
        batch_op.drop_constraint("fk_edits_credit_owner_user_id_users", type_="foreignkey")
        batch_op.drop_column("credit_owner_user_id")

    with op.batch_alter_table("ad_attempts") as batch_op:
        batch_op.drop_constraint("fk_ad_attempts_user_id_users", type_="foreignkey")
        batch_op.drop_column("user_id")

    op.drop_index("ix_purchase_grants_user_id", table_name="purchase_grants")
    with op.batch_alter_table("purchase_grants") as batch_op:
        batch_op.drop_constraint("ck_purchase_grant_single_owner", type_="check")
        batch_op.drop_constraint("fk_purchase_grants_user_id_users", type_="foreignkey")
        batch_op.drop_column("user_id")
        batch_op.alter_column("device_id", existing_type=ID, nullable=False)

    op.drop_index("uq_credit_ledger_reason_external_ref", table_name="credit_ledger")
    op.drop_index("ix_credit_ledger_user_created", table_name="credit_ledger")
    with op.batch_alter_table("credit_ledger") as batch_op:
        batch_op.drop_constraint("ck_credit_ledger_single_owner", type_="check")
        batch_op.drop_constraint("uq_ledger_user_grant_period", type_="unique")
        batch_op.drop_constraint("fk_credit_ledger_user_id_users", type_="foreignkey")
        batch_op.drop_column("external_ref")
        batch_op.drop_column("user_id")

    op.drop_index("ix_users_provider_subject", table_name="users")
    op.drop_table("users")
