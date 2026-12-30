"""Record every device an account signs in on, and give each device and
account a unique human-readable alias. Backfills both for existing rows.

Revision ID: 0018
Revises: 0017
"""

from __future__ import annotations

import secrets
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Frozen copies of app/services/aliases.py's word lists: a migration must not
# change behaviour when application code later does.
_ADJECTIVES = [
    "amber",
    "azure",
    "bold",
    "brave",
    "bright",
    "brisk",
    "calm",
    "clever",
    "cobalt",
    "coral",
    "cosmic",
    "crimson",
    "curious",
    "dapper",
    "eager",
    "early",
    "fancy",
    "fern",
    "fierce",
    "fleet",
    "gentle",
    "giddy",
    "golden",
    "grand",
    "happy",
    "hazel",
    "honest",
    "humble",
    "indigo",
    "ivory",
    "jade",
    "jolly",
    "keen",
    "kind",
    "lively",
    "lucky",
    "lunar",
    "mellow",
    "merry",
    "misty",
    "modest",
    "nimble",
    "noble",
    "olive",
    "plucky",
    "polar",
    "proud",
    "quick",
    "quiet",
    "rapid",
    "rosy",
    "royal",
    "rustic",
    "sage",
    "sandy",
    "silver",
    "smooth",
    "snowy",
    "solar",
    "spry",
    "steady",
    "sunny",
    "swift",
    "tidy",
]
_ANIMALS = [
    "alpaca",
    "badger",
    "beaver",
    "bison",
    "bobcat",
    "camel",
    "cheetah",
    "condor",
    "coyote",
    "crane",
    "dingo",
    "dolphin",
    "eagle",
    "falcon",
    "ferret",
    "finch",
    "fox",
    "gazelle",
    "gecko",
    "heron",
    "hippo",
    "ibis",
    "jackal",
    "jaguar",
    "koala",
    "lemur",
    "leopard",
    "lynx",
    "magpie",
    "marten",
    "meerkat",
    "mink",
    "moose",
    "narwhal",
    "ocelot",
    "osprey",
    "otter",
    "owl",
    "panda",
    "panther",
    "pelican",
    "penguin",
    "puffin",
    "quail",
    "rabbit",
    "raven",
    "robin",
    "salmon",
    "seal",
    "shark",
    "sparrow",
    "stork",
    "swan",
    "tapir",
    "tiger",
    "toucan",
    "turtle",
    "walrus",
    "weasel",
    "whale",
    "wolf",
    "yak",
    "zebra",
]


def upgrade() -> None:
    op.create_table(
        "account_devices",
        sa.Column("user_id", sa.String(36), nullable=False),
        sa.Column("device_id", sa.String(36), nullable=False),
        sa.Column("first_signed_in_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_signed_in_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["device_id"], ["devices.id"]),
        sa.PrimaryKeyConstraint("user_id", "device_id"),
    )
    op.create_index("ix_account_devices_device_id", "account_devices", ["device_id"])
    op.create_table(
        "owner_aliases",
        sa.Column("owner_kind", sa.String(8), nullable=False),
        sa.Column("owner_id", sa.String(36), nullable=False),
        sa.Column("alias", sa.String(40), nullable=False),
        sa.Column("alias_key", sa.String(40), nullable=False),
        sa.Column("set_by", sa.String(160), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("owner_kind", "owner_id"),
        sa.UniqueConstraint("alias_key", name="uq_owner_alias_key"),
    )

    bind = op.get_bind()
    now = datetime.now(UTC)

    # Links the ledger and edits already prove.
    pairs = bind.execute(
        sa.text(
            "SELECT user_id, external_ref FROM credit_ledger "
            "WHERE reason = 'device_migration' AND user_id IS NOT NULL "
            "UNION SELECT external_ref, device_id FROM credit_ledger "
            "WHERE reason = 'device_migration' AND device_id IS NOT NULL "
            "UNION SELECT credit_owner_user_id, device_id FROM edits "
            "WHERE credit_owner_user_id IS NOT NULL"
        )
    ).fetchall()
    users = {row[0] for row in bind.execute(sa.text("SELECT id FROM users"))}
    devices = {row[0] for row in bind.execute(sa.text("SELECT id FROM devices"))}
    for user_id, device_id in {tuple(pair) for pair in pairs}:
        if user_id in users and device_id in devices:
            bind.execute(
                sa.text(
                    "INSERT INTO account_devices "
                    "(user_id, device_id, first_signed_in_at, last_signed_in_at) "
                    "VALUES (:u, :d, :now, :now)"
                ),
                {"u": user_id, "d": device_id, "now": now},
            )

    used: set[str] = set()
    for kind, ids in (("device", sorted(devices)), ("user", sorted(users))):
        for owner_id in ids:
            while True:
                alias = (
                    f"{secrets.choice(_ADJECTIVES)}-{secrets.choice(_ANIMALS)}-"
                    f"{10 + secrets.randbelow(90)}"
                )
                if alias not in used:
                    used.add(alias)
                    break
            bind.execute(
                sa.text(
                    "INSERT INTO owner_aliases "
                    "(owner_kind, owner_id, alias, alias_key, set_by, updated_at) "
                    "VALUES (:k, :i, :a, :a, 'auto', :now)"
                ),
                {"k": kind, "i": owner_id, "a": alias, "now": now},
            )


def downgrade() -> None:
    op.drop_table("owner_aliases")
    op.drop_index("ix_account_devices_device_id", table_name="account_devices")
    op.drop_table("account_devices")
