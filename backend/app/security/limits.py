"""In-process token buckets.

plan/06-milestone-2-backend.md §7.1 row 3: 6/min and 40/hour per device, 30/min
and 300/hour per IP. This is the third-cheapest limiter in the stack and the
least important of the three — the credit ledger (row 2) is the one that caps
spend, and upload validation (row 5) is the one that caps memory. These buckets
exist to stop one compromised device or one shared NAT from monopolising
throughput between two ledger debits.

**What this does not do**, stated here rather than only in §7.4:

* It does not survive a restart. A deploy hands every key a full bucket.
* It does not survive more than one instance. Two workers means two independent
  sets of buckets and therefore twice the advertised limit; N workers, N times.
  Redis replaces this the moment the deployment is not a single process.
* It does not stop a distributed scrape **at all**. A thousand IPs each staying
  under 30/min is a thousand times the intended rate, and no per-key counter of
  any kind can see that. That is edge WAF work, and §7.4 names it as a
  public-build blocker for exactly this reason.

The bucket table is bounded (see `max_keys`) because an unbounded dict keyed by
attacker-supplied values is a memory-exhaustion primitive dressed as a defence.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field

from app.config import Settings
from app.errors import ApiError, ErrorCategory

DEFAULT_MAX_KEYS: int = 20_000
"""~100 bytes of Python objects per entry, so a full table is a couple of MB.
Not a `Settings` field: it is a property of one process's memory, not of the
deployment, and nothing outside this module has an opinion about it."""


@dataclass(frozen=True, slots=True)
class Rule:
    """`capacity` requests per `per_seconds`, refilled continuously.

    Continuous refill rather than a fixed window because a fixed window lets a
    caller spend the whole allowance in the last second of one window and the
    whole allowance in the first second of the next.
    """

    capacity: int
    per_seconds: float

    @property
    def refill_per_second(self) -> float:
        return self.capacity / self.per_seconds


@dataclass(slots=True)
class _Entry:
    #: One level per rule, in the limiter's rule order.
    tokens: list[float]
    #: Monotonic seconds. Doubles as the idle clock the eviction sweep reads.
    seen: float = field(default=0.0)


class TokenBucketLimiter:
    """One scope's buckets — a device limiter and an IP limiter are two
    instances, not two configurations of one shared table.

    A key's rules are checked together and consumed together: a request that
    fails the hourly rule does not spend a minute-token on its way out, because
    a rejected request that still costs allowance turns a burst into a lockout.
    """

    def __init__(
        self,
        rules: list[Rule],
        *,
        scope: str,
        max_keys: int = DEFAULT_MAX_KEYS,
    ) -> None:
        if not rules:
            raise ValueError("a limiter with no rules limits nothing")
        self._rules = tuple(rules)
        self._scope = scope
        self._max_keys = max_keys
        self._idle_horizon = max(rule.per_seconds for rule in self._rules)
        self._entries: dict[str, _Entry] = {}
        # FastAPI runs sync dependencies in a threadpool, so two threads can
        # reach the same key. The critical section is a few dict lookups and
        # some float arithmetic; a plain lock is cheaper than the bugs.
        self._lock = threading.Lock()

    def check(self, key: str) -> None:
        """Consume one token from every rule, or raise `RATE_LIMITED`."""
        now = time.monotonic()
        with self._lock:
            entry = self._refilled(key, now)
            deficit = self._retry_after(entry)
            if deficit is not None:
                raise ApiError(
                    ErrorCategory.RATE_LIMITED,
                    detail=f"{self._scope} bucket empty; retry_after_s={deficit:.1f}",
                )
            for index in range(len(self._rules)):
                entry.tokens[index] -= 1.0

    def retry_after_s(self, key: str) -> float:
        """Seconds until `check(key)` would succeed; 0.0 if it would succeed
        now. Exposed so a caller can set `Retry-After` — `ApiError` carries no
        header, and inventing a fixed one would be a guess."""
        now = time.monotonic()
        with self._lock:
            return self._retry_after(self._refilled(key, now)) or 0.0

    # -- internals ---------------------------------------------------------

    def _refilled(self, key: str, now: float) -> _Entry:
        entry = self._entries.get(key)
        if entry is None:
            self._evict(now)
            entry = _Entry(tokens=[float(rule.capacity) for rule in self._rules])
            self._entries[key] = entry
        else:
            elapsed = now - entry.seen
            for index, rule in enumerate(self._rules):
                entry.tokens[index] = min(
                    float(rule.capacity), entry.tokens[index] + elapsed * rule.refill_per_second
                )
        entry.seen = now
        return entry

    def _retry_after(self, entry: _Entry) -> float | None:
        wait = 0.0
        for index, rule in enumerate(self._rules):
            if entry.tokens[index] < 1.0:
                wait = max(wait, (1.0 - entry.tokens[index]) / rule.refill_per_second)
        return wait if wait > 0.0 else None

    def _evict(self, now: float) -> None:
        """Bound the table, forgiving as little as possible.

        First drop everything idle for a full window: such an entry has
        refilled to capacity and is indistinguishable from an absent one, so
        dropping it forgives nothing at all.

        If a key-space flood still leaves the table over its ceiling, drop the
        least recently seen. Those are the fullest buckets, so this is the
        smallest amount of allowance the process can hand back — but it *is*
        handing some back, and a flood large enough to reach this branch is
        already past what a per-key counter can answer. The WAF in §7.4 is the
        answer; this branch only ensures the process is still alive to be
        protected by it.
        """
        if len(self._entries) < self._max_keys:
            return
        cutoff = now - self._idle_horizon
        self._entries = {key: e for key, e in self._entries.items() if e.seen > cutoff}
        overflow = len(self._entries) - self._max_keys + 1
        if overflow > 0:
            oldest = sorted(self._entries, key=lambda k: self._entries[k].seen)[:overflow]
            for key in oldest:
                del self._entries[key]


def device_limiter(settings: Settings) -> TokenBucketLimiter:
    """§7.1 row 3, device half. Keyed by `device_id`, so it survives a device
    changing IP mid-session — which is the normal case on mobile."""
    return TokenBucketLimiter(
        [Rule(settings.device_rpm, 60.0), Rule(settings.device_rph, 3600.0)],
        scope="device",
    )


def ip_limiter(settings: Settings) -> TokenBucketLimiter:
    """§7.1 row 3, IP half. Deliberately looser than the device limit: a
    carrier NAT puts thousands of unrelated phones behind one address, so this
    is a monopolisation guard, not an identity."""
    return TokenBucketLimiter(
        [Rule(settings.ip_rpm, 60.0), Rule(settings.ip_rph, 3600.0)],
        scope="ip",
    )
