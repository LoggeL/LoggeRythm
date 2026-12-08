"""Bounded, in-process SSE delivery of Karaoke preparation status frames.

Each subscriber gets a 1-slot coalescing queue so slow clients never accumulate
stale progress frames and always observe the latest state (including terminal
``ready``, ``failed``, or ``not_prepared`` snapshots).

This bus is local to the single uvicorn worker process (matching ``party_bus``
and ``social_bus``).
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from threading import Lock
from typing import Any


@dataclass(frozen=True)
class StatusFrame:
    seq: int
    payload: dict[str, Any]


class Subscription:
    """One latest-status slot on either side of a subscriber's event loop."""

    def __init__(self) -> None:
        self.queue: asyncio.Queue[StatusFrame] = asyncio.Queue(maxsize=1)
        self.loop = asyncio.get_running_loop()
        self._lock = Lock()
        self._latest_seq: int = 0
        self._pending: StatusFrame | None = None
        self._scheduled = False
        self._closed = False

    def offer(self, frame: StatusFrame) -> None:
        """Coalesce from any worker thread before scheduling one loop delivery."""
        with self._lock:
            if self._closed or frame.seq <= self._latest_seq:
                return
            self._latest_seq = frame.seq
            self._pending = frame
            if not self._scheduled:
                self._scheduled = True
                try:
                    self.loop.call_soon_threadsafe(self._deliver)
                except RuntimeError:
                    # Event loop already closed during shutdown; drop cleanly.
                    self._scheduled = False
                    self._closed = True
                    self._pending = None

    def _deliver(self) -> None:
        with self._lock:
            frame = self._pending
            self._pending = None
            self._scheduled = False
            if self._closed or frame is None:
                return
            if self.queue.full():
                self.queue.get_nowait()
            self.queue.put_nowait(frame)

    def take_latest(self, initial: StatusFrame) -> StatusFrame:
        """Start from the newest frame, discarding older concurrent publishes."""
        with self._lock:
            candidates = [initial]
            if self._pending is not None:
                candidates.append(self._pending)
            if not self.queue.empty():
                candidates.append(self.queue.get_nowait())
            newest = max(candidates, key=lambda frame: frame.seq)
            self._pending = None
            self._latest_seq = max(self._latest_seq, newest.seq)
            return newest

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._pending = None
        if not self.queue.empty():
            self.queue.get_nowait()


_subscribers: dict[str, set[Subscription]] = {}
_lock = Lock()
_seq_counter = 0


def current_seq() -> int:
    with _lock:
        return _seq_counter


def subscribe(track_id: str) -> Subscription:
    sub = Subscription()
    with _lock:
        _subscribers.setdefault(track_id, set()).add(sub)
    return sub


def unsubscribe(track_id: str, sub: Subscription) -> None:
    sub.close()
    with _lock:
        subs = _subscribers.get(track_id)
        if subs is None:
            return
        subs.discard(sub)
        if not subs:
            del _subscribers[track_id]


def publish(track_id: str, payload: dict[str, Any]) -> int:
    """Broadcast a Karaoke status snapshot to all SSE listeners for ``track_id``."""
    global _seq_counter
    with _lock:
        _seq_counter += 1
        seq = _seq_counter
        subs = tuple(_subscribers.get(track_id, ()))
    frame = StatusFrame(seq=seq, payload=dict(payload))
    for sub in subs:
        sub.offer(frame)
    return seq


def subscriber_count(track_id: str) -> int:
    with _lock:
        return len(_subscribers.get(track_id, ()))
