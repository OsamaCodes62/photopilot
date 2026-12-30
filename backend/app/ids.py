"""ULIDs — lexicographically sortable, 26 characters, no dependency.

Used for every primary key and for `request_id`. Sortability matters because
the version chain and the credit ledger are both read in creation order, and a
sortable key means the index that enforces uniqueness is also the index that
serves the ordered read.

Crockford base32 excludes I, L, O and U, so a ULID read aloud from a support
ticket cannot be mistyped into a different valid id.
"""

from __future__ import annotations

import os
import time

_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def _encode(value: int, length: int) -> str:
    out = [""] * length
    for i in range(length - 1, -1, -1):
        out[i] = _ALPHABET[value & 0x1F]
        value >>= 5
    return "".join(out)


def new_id() -> str:
    """A fresh ULID: 48 bits of millisecond timestamp, 80 bits of randomness."""
    return _encode(int(time.time() * 1000), 10) + _encode(int.from_bytes(os.urandom(10), "big"), 16)
