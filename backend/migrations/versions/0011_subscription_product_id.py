"""Record which subscription product an owner is actually on.

`devices` and `users` already carried `subscribed` / `subscription_expires_at`,
but not WHICH product. That was enough while every tier was granted the same
way, and became wrong once each tier got its own amount (plan/16 §5): a caller
holding only the row — `GET /me`, which has no RevenueCat snapshot — could not
tell a yearly subscriber from a monthly one, so it granted everyone on a
monthly period key. A yearly subscriber therefore received their entire yearly
allowance twelve times a year.

With the product id persisted, `Settings.pro_grant_credits_for_product` and
`Settings.grant_cadence_for_product` both resolve from the row alone, so the
grant is the right size AND renews on the right boundary.

Nullable, with no backfill: NULL means "no subscription, or one synced before
this column existed", and both fall back to the monthly amount and cadence —
exactly the behaviour those rows already had. `services/purchases.sync_purchases`
fills it on the next sync, which every subscribed client performs on launch.

Revision ID: 0011
Revises: 0010
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: Matches `app/db/models.py`'s column. Wide enough for any store product id.
PRODUCT_ID = sa.String(128)


def upgrade() -> None:
    for table in ("devices", "users"):
        op.add_column(table, sa.Column("subscription_product_id", PRODUCT_ID, nullable=True))


def downgrade() -> None:
    for table in ("devices", "users"):
        op.drop_column(table, "subscription_product_id")
