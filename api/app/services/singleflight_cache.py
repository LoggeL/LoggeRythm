"""Bounded, synchronous TTL cache that shares concurrent loads per key."""

from __future__ import annotations

import threading
import time
from concurrent.futures import Future
from typing import Callable, Generic, TypeVar


K = TypeVar("K")
V = TypeVar("V")


class SingleFlightTtlCache(Generic[K, V]):
    """Cache successful loads and let callers of an active key share its result.

    Entries expire ``ttl_seconds`` after they were loaded. At ``max_entries``
    the least recently used entry is evicted (a hit moves its key to the back
    of the insertion-ordered dict). Failed loads are never cached.

    The loader runs outside the lock, so unrelated keys can load concurrently.
    Active loads are capped; a caller for a new key waits for capacity while
    callers for an already active key can still join its future.
    """

    def __init__(
        self,
        *,
        ttl_seconds: float,
        max_entries: int,
        max_inflight: int,
        clock: Callable[[], float] = time.monotonic,
    ):
        if ttl_seconds <= 0 or max_entries < 1 or max_inflight < 1:
            raise ValueError("TTL and cache/in-flight limits must be positive")
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries
        self.max_inflight = max_inflight
        self._clock = clock
        self.lock = threading.Lock()
        self._capacity = threading.Condition(self.lock)
        self.cache: dict[K, tuple[float, V]] = {}
        self.inflight: dict[K, Future[V]] = {}

    def peek(self, key: K) -> tuple[bool, V | None]:
        """Return ``(True, value)`` on a live cache hit without invoking a loader."""
        with self._capacity:
            hit = self.cache.get(key)
            if hit is None:
                return False, None
            if self._clock() - hit[0] < self.ttl_seconds:
                self._touch(key)
                return True, hit[1]
            del self.cache[key]
            return False, None

    def discard(self, key: K) -> bool:
        """Drop the cached value of ``key``; True when there was one.

        An in-flight load of ``key`` is not cancelled and still stores its
        result when it completes; callers whose keys can be reused must make
        them unique (see :meth:`discard_where`).
        """
        with self._capacity:
            return self.cache.pop(key, None) is not None

    def discard_where(self, predicate: Callable[[K], bool]) -> int:
        """Drop every cached value whose key matches; returns how many.

        Like :meth:`discard`, in-flight loads are left alone: a key that may
        be reused after the discard (e.g. a deleted account's SQLite id) needs
        a component that is unique to its owner, so a late load lands under a
        key nobody asks for again.
        """
        with self._capacity:
            doomed = [key for key in self.cache if predicate(key)]
            for key in doomed:
                del self.cache[key]
            return len(doomed)

    def _touch(self, key: K) -> None:
        """Mark `key` as most recently used. Caller holds the lock."""
        self.cache[key] = self.cache.pop(key)

    def _evict_for_insert(self, now: float) -> None:
        """Drop expired entries, then least recently used ones until one fits."""
        expired = [
            cached_key
            for cached_key, (cached_at, _) in self.cache.items()
            if now - cached_at >= self.ttl_seconds
        ]
        for cached_key in expired:
            del self.cache[cached_key]
        while len(self.cache) >= self.max_entries:
            del self.cache[next(iter(self.cache))]

    def put(self, key: K, value: V) -> None:
        """Store an already-loaded value while respecting TTL and max_entries."""
        with self._capacity:
            now = self._clock()
            self.cache.pop(key, None)
            self._evict_for_insert(now)
            self.cache[key] = (now, value)

    def get(self, key: K, loader: Callable[[], V], *, refresh: bool = False) -> V:
        with self._capacity:
            if refresh:
                self.cache.pop(key, None)
            while True:
                hit = self.cache.get(key)
                if hit is not None:
                    if self._clock() - hit[0] < self.ttl_seconds:
                        self._touch(key)
                        return hit[1]
                    del self.cache[key]

                future = self.inflight.get(key)
                if future is not None:
                    leader = False
                    break

                if len(self.inflight) < self.max_inflight:
                    future = Future()
                    self.inflight[key] = future
                    leader = True
                    break

                self._capacity.wait()

        if not leader:
            return future.result()

        try:
            value = loader()
        except BaseException as exc:
            with self._capacity:
                future.set_exception(exc)
                del self.inflight[key]
                self._capacity.notify_all()
            raise

        with self._capacity:
            completed_at = self._clock()
            self.cache.pop(key, None)
            self._evict_for_insert(completed_at)
            self.cache[key] = (completed_at, value)
            future.set_result(value)
            del self.inflight[key]
            self._capacity.notify_all()
        return value
