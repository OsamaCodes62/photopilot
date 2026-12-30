"""Human-readable, unique aliases for devices and accounts.

Generated as `adjective-animal-NN` (64 x 64 x 90 = 368,640 combinations) when
a device first attests or an account is first created; an operator can rename
one from the dashboard. Uniqueness is the database's job
(`uq_owner_alias_key`): a generated collision is retried, an operator's is
refused. When a device signs in for the first time as a brand-new account, the
account takes over the device's alias (the device gets a fresh one), so the
name an operator already knows follows the person.
"""

from __future__ import annotations

import re
import secrets

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import utcnow
from app.db.models import OwnerAlias

ADJECTIVES = [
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
ANIMALS = [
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

ALIAS_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.'-]{1,39}$")


def alias_key(alias: str) -> str:
    return " ".join(alias.lower().split())


def generate() -> str:
    return f"{secrets.choice(ADJECTIVES)}-{secrets.choice(ANIMALS)}-{10 + secrets.randbelow(90)}"


async def get(session: AsyncSession, kind: str, owner_id: str) -> OwnerAlias | None:
    return await session.get(OwnerAlias, (kind, owner_id))


async def ensure(session: AsyncSession, kind: str, owner_id: str) -> str:
    """This identity's alias, generating a unique one if it has none."""
    existing = await get(session, kind, owner_id)
    if existing is not None:
        return existing.alias
    for _ in range(25):
        alias = generate()
        savepoint = await session.begin_nested()
        try:
            session.add(
                OwnerAlias(
                    owner_kind=kind, owner_id=owner_id, alias=alias, alias_key=alias_key(alias)
                )
            )
            await session.flush()
            await savepoint.commit()
            return alias
        except IntegrityError:
            await savepoint.rollback()
            raced = await get(session, kind, owner_id)
            if raced is not None:  # a concurrent request named it first
                return raced.alias
    raise RuntimeError("could not find a free alias")  # pragma: no cover — 368k combinations


async def transfer(
    session: AsyncSession, *, from_kind: str, from_id: str, to_kind: str, to_id: str
) -> None:
    """Give `to` the alias `from` has (if `to` has none), and `from` a new one."""
    if await get(session, to_kind, to_id) is not None:
        return
    source = await get(session, from_kind, from_id)
    if source is None:
        await ensure(session, to_kind, to_id)
        return
    alias, key, set_by = source.alias, source.alias_key, source.set_by
    await session.delete(source)
    await session.flush()
    session.add(
        OwnerAlias(
            owner_kind=to_kind,
            owner_id=to_id,
            alias=alias,
            alias_key=key,
            set_by=set_by,
            updated_at=utcnow(),
        )
    )
    await session.flush()
    await ensure(session, from_kind, from_id)


async def aliases_for(
    session: AsyncSession, keys: list[tuple[str, str]]
) -> dict[tuple[str, str], str]:
    if not keys:
        return {}
    ids = sorted({owner_id for _, owner_id in keys})
    rows = (await session.execute(select(OwnerAlias).where(OwnerAlias.owner_id.in_(ids)))).scalars()
    return {(row.owner_kind, row.owner_id): row.alias for row in rows}
