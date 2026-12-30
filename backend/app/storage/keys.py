"""The object-key scheme, as pure functions, in one place.

plan/04-data-model.md §8.2 owns the scheme and plan/06-milestone-2-backend.md
§8.2 adds the `device_id` segment (ADR-003 row 13 — there is no `users` table in
Milestone 2). Two corrections to 06 are folded in: the full-resolution object is
`full.jpg`, not `master.jpg`, and there are **two** derivatives — `thumb` at
192 px and `card` at 640 px (ADR-003 row 6) — not one at 512 px.

Nobody hand-formats a key. A key written inline in a router is a key that
disagrees with `owns()` the day somebody changes a segment, and the failure mode
of that disagreement is one device reading another device's photographs.

Three properties are load-bearing and every function here preserves them:

* Ownership is the **first** path segment, so an authorisation check is a prefix
  compare and nothing else.
* The variant is in the key, so a marked and a clean export are different
  objects that cannot be confused for one another.
* `incoming/` is separate from committed content, so the 24-hour GC of abandoned
  uploads is one lifecycle rule against one prefix (06 §8.4).

Keys are never overwritten: `version_id` and `asset_id` are freshly minted
ULIDs, so a key is never reused and a re-upload of the same version is
byte-identical or it is a bug.
"""

from __future__ import annotations

import re
from typing import Final, Literal

Derivative = Literal["thumb", "card"]
Quality = Literal["standard", "high"]
Variant = Literal["marked", "clean"]

#: The long edge each derivative is rendered at, so the one place that names the
#: kinds is also the place that says what they are (ADR-003 row 6).
DERIVATIVE_LONG_EDGE: Final[dict[Derivative, int]] = {"thumb": 192, "card": 640}

#: The long edge an export is rendered at (06 §13 defaults, in force). Exports
#: keep the **source aspect**; 06 §4.3's advertised 1536x2048 / 3024x4032 boxes
#: are not implemented, because cropping a user's photograph to a ratio they did
#: not choose is a worse outcome than a non-round pixel count.
EXPORT_LONG_EDGE: Final[dict[Quality, int]] = {"standard": 2048, "high": 4032}

#: A ULID (26 Crockford base32) or a uuid (36 with dashes) both fit; nothing
#: else is a legitimate identifier here, and anything containing `/`, `.` or a
#: percent escape is rejected before it can become a path segment.
#:
#: `\Z` and not `$` in all three patterns below: Python's `$` also matches
#: immediately *before* a trailing newline, so `^...$` accepts `"full.jpg\n"`
#: and the "positive whole-string match" would have had a hole in it exactly
#: where a header- or log-injection payload sits.
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")

_EXT = re.compile(r"^[a-z0-9]{1,8}\Z")

#: The full alphabet a minted key can contain. Deliberately narrow: it admits no
#: backslash, no percent escape, no control character and no leading slash, so
#: `is_safe_key` can be a whole-string match rather than a list of things
#: somebody remembered to ban.
_SAFE_KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,511}\Z")


def _segment(name: str, value: str) -> str:
    if not _ID.match(value):
        raise ValueError(f"{name} is not a usable key segment")
    return value


def is_safe_key(key: str) -> bool:
    """Whether `key` is shaped like something this module could have minted.

    Used by `owns()` and by the filesystem store's path mapping. The check is
    whole-string and positive — a key is safe because it matches the alphabet
    the scheme uses, not because it failed to contain today's list of dangerous
    substrings.
    """
    if not _SAFE_KEY.match(key):
        return False
    return all(segment not in ("", ".", "..") for segment in key.split("/"))


def device_prefix(device_id: str) -> str:
    """Everything one device owns, with the trailing slash that makes the prefix
    compare correct: without it `u/dev1` is a prefix of `u/dev10`."""
    return f"u/{_segment('device_id', device_id)}/"


def incoming_key(device_id: str, asset_id: str, ext: str) -> str:
    """An upload, before it is committed into a version (06 §8.2).

    `ext` is derived server-side from the declared mime type, never taken from a
    client-supplied filename.
    """
    normalised = ext.lstrip(".").lower()
    if not _EXT.match(normalised):
        raise ValueError("ext is not a usable file extension")
    return f"{device_prefix(device_id)}incoming/{_segment('asset_id', asset_id)}.{normalised}"


def avatar_key(user_id: str, avatar_id: str) -> str:
    """An account's profile photo.

    Under the ACCOUNT, not a device: the photo follows the person to every
    phone they sign in on, and a device prefix would tie it to whichever one
    happened to upload it. Nothing reads this through `owns()` — the server
    alone writes it and mints its read URL — so it needs no device segment.
    `avatar_id` is fresh per upload, so the key is never overwritten.
    """
    return f"acct/{_segment('user_id', user_id)}/avatar/{_segment('avatar_id', avatar_id)}.jpg"


def _version_prefix(device_id: str, project_id: str, version_id: str) -> str:
    return (
        f"{device_prefix(device_id)}"
        f"p/{_segment('project_id', project_id)}/"
        f"v/{_segment('version_id', version_id)}/"
    )


def full_key(device_id: str, project_id: str, version_id: str, *, extension: str = "jpg") -> str:
    """The normalised full-resolution object. `full.jpg`, not `master.jpg` —
    04 §8.2 owns the scheme and 06 is stale on this name."""
    if extension not in ("jpg", "png"):
        raise ValueError("extension must be 'jpg' or 'png'")
    return f"{_version_prefix(device_id, project_id, version_id)}full.{extension}"


def derivative_key(device_id: str, project_id: str, version_id: str, kind: Derivative) -> str:
    """`thumb.jpg` (192 px) or `card.jpg` (640 px).

    Derivatives are computed from the id triple rather than stored on the
    version row: a stored key and a computed key are two sources of truth that
    will eventually disagree (see `Version.storage_key` in app/db/models.py).
    """
    if kind not in DERIVATIVE_LONG_EDGE:
        raise ValueError("kind must be 'thumb' or 'card'")
    return f"{_version_prefix(device_id, project_id, version_id)}{kind}.jpg"


def export_key(
    device_id: str,
    project_id: str,
    version_id: str,
    quality: Quality,
    variant: Variant,
) -> str:
    """A rendered export.

    `variant` is chosen from the **server-side** entitlement at export time, not
    from anything the client sends: a client that applies its own watermark is a
    client that can be patched not to (04 §8.2).
    """
    if quality not in EXPORT_LONG_EDGE:
        raise ValueError("quality must be 'standard' or 'high'")
    if variant not in ("marked", "clean"):
        raise ValueError("variant must be 'marked' or 'clean'")
    prefix = _version_prefix(device_id, project_id, version_id)
    return f"{prefix}export/{quality}/{variant}.jpg"


#: Both export variants exist per quality (04 §8.2): a free save carries the
#: PhotoPilot mark and a subscriber's does not, and they are different objects
#: under different keys.
VARIANTS: Final[tuple[Variant, ...]] = ("marked", "clean")


def all_version_keys(
    device_id: str,
    project_id: str,
    version_id: str,
    *,
    stored_full_key: str | None = None,
) -> list[str]:
    """Every object one version can own — the master, both derivatives, and
    every export rendition that may have been generated from it.

    Used by anything that has to make a version's bytes go away: the retention
    sweep (`services/gc.py`) and account deletion (`services/account.py`). It
    lives here rather than in either of them because "what objects does a
    version own" is a property of the key scheme, and two copies of that answer
    would drift the first time a third derivative is added.

    Renditions are *named*, not looked up: nothing records which exports were
    ever generated, and both stores' `delete` is idempotent, so naming a
    rendition that was never rendered costs a no-op rather than an error.

    `stored_full_key` is `Version.storage_key`, and is included alongside the
    computed `full_key` and de-duplicated. They are the same value by
    construction; passing the stored one means a row whose key predates a
    change to the scheme still gets collected instead of being orphaned.
    """
    keys = [full_key(device_id, project_id, version_id)]
    if stored_full_key is not None:
        keys.append(stored_full_key)
    keys.extend(
        derivative_key(device_id, project_id, version_id, kind) for kind in DERIVATIVE_LONG_EDGE
    )
    keys.extend(
        export_key(device_id, project_id, version_id, quality, variant)
        for quality in EXPORT_LONG_EDGE
        for variant in VARIANTS
    )
    # dict.fromkeys rather than set(): the order is what a log line reads like.
    return list(dict.fromkeys(keys))


def owns(device_id: str, key: str) -> bool:
    """The whole authorisation check for object access.

    A prefix compare is only an authorisation check if the key cannot lie about
    its own prefix, so a key that is not `is_safe_key` is refused outright rather
    than normalised into something acceptable. That rejects the leading slash,
    the backslash, the percent escape and — the one that actually matters —
    `u/{other}/../{device}/...`, which starts with the wrong owner and would
    otherwise resolve into the right one.

    An invalid `device_id` returns False rather than raising: this is called on
    the request path with an id from a device JWT, and a caller who forgets to
    handle the exception would be granting access, not denying it.
    """
    if not is_safe_key(key):
        return False
    if not _ID.match(device_id):
        return False
    return key.startswith(device_prefix(device_id))
