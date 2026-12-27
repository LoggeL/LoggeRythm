"""Short-lived coordination for synchronous request and worker threads."""
from __future__ import annotations

import threading
import weakref
from collections.abc import Callable, Hashable
from concurrent.futures import Future
from typing import Generic, TypeVar

V = TypeVar("V")


class ActiveLoads(Generic[V]):
    """Share one in-progress result or error per key, never cache it.

    The caller owns persistence and checks the database inside the leader.
    No lock is held during I/O or while waiting on another caller.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._active: dict[Hashable, Future[V]] = {}

    def run(self, key: Hashable, load: Callable[[], V]) -> V:
        with self._lock:
            future = self._active.get(key)
            leader = future is None
            if future is None:
                future = self._active[key] = Future()
        if not leader:
            return future.result()
        try:
            result = load()
        except BaseException as exc:
            future.set_exception(exc)
            raise
        else:
            future.set_result(result)
            return result
        finally:
            with self._lock:
                del self._active[key]


class TrackLocks:
    """A stable lock per track as long as any caller uses or waits for it."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._locks: weakref.WeakValueDictionary[str, threading.Lock] = weakref.WeakValueDictionary()

    def __call__(self, track_id: str) -> threading.Lock:
        with self._guard:
            lock = self._locks.get(track_id)
            if lock is None:
                lock = self._locks[track_id] = threading.Lock()
            return lock


# Primary lyrics, transcriptions and the karaoke worker all update the same
# row. Serialize their short read-modify-write transactions, never the fetches.
lyrics_write_lock = TrackLocks()
