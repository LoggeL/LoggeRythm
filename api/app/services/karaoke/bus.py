"""Bounded, in-process SSE delivery of Karaoke preparation status frames.

Supports both:
- Per-track subscribers (``subscribe(track_id)``) with a 1-slot coalescing queue.
- Global subscribers (``subscribe_all()``) for ``GET /api/karaoke/events``, which
  coalesce per ``track_id`` inside a bounded dict so multi-track progress bursts
  never drop updates belonging to distinct tracks.

This bus is local to the single uvicorn worker process (matching ``party_bus``
and ``social_bus``).
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from threading import Lock
from typing import Any

_MAX_GLOBAL_PENDING_TRACKS = 256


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


class GlobalSubscription:
    """Multi-track subscriber that coalesces pending updates per ``track_id``."""

    def __init__(self) -> None:
        self.loop = asyncio.get_running_loop()
        self._event = asyncio.Event()
        self._lock = Lock()
        self._pending: dict[str, StatusFrame] = {}
        self._latest_seq_by_track: dict[str, int] = {}
        self._closed = False

    def offer(self, track_id: str, frame: StatusFrame) -> None:
        """Store latest frame for ``track_id`` and wake the owning event loop."""
        with self._lock:
            if self._closed:
                return
            prev_seq = self._latest_seq_by_track.get(track_id, 0)
            if frame.seq <= prev_seq:
                return
            self._latest_seq_by_track[track_id] = frame.seq
            if track_id not in self._pending and len(self._pending) >= _MAX_GLOBAL_PENDING_TRACKS:
                oldest_key = next(iter(self._pending))
                del self._pending[oldest_key]
            self._pending[track_id] = frame
            try:
                self.loop.call_soon_threadsafe(self._event.set)
            except RuntimeError:
                self._closed = True
                self._pending.clear()

    def drain(self, *, after_seq: int = 0) -> list[StatusFrame]:
        """Drain pending frames ordered by ``seq`` (optionally filtering by ``after_seq``)."""
        with self._lock:
            if not self._pending:
                return []
            frames = [frame for frame in self._pending.values() if frame.seq > after_seq]
            self._pending.clear()
        frames.sort(key=lambda frame: frame.seq)
        return frames

    async def next_batch(self, timeout: float, *, after_seq: int = 0) -> list[StatusFrame]:
        """Wait up to ``timeout`` seconds for one or more coalesced track updates."""
        with self._lock:
            if self._pending:
                frames = [frame for frame in self._pending.values() if frame.seq > after_seq]
                self._pending.clear()
                if frames:
                    frames.sort(key=lambda frame: frame.seq)
                    return frames
            if self._closed:
                return []
            self._event.clear()

        await asyncio.wait_for(self._event.wait(), timeout=timeout)
        return self.drain(after_seq=after_seq)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._pending.clear()
        try:
            self.loop.call_soon_threadsafe(self._event.set)
        except RuntimeError:
            pass


_subscribers: dict[str, set[Subscription]] = {}
_global_subscribers: set[GlobalSubscription] = set()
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


def subscribe_all() -> GlobalSubscription:
    sub = GlobalSubscription()
    with _lock:
        _global_subscribers.add(sub)
    return sub


def unsubscribe_all(sub: GlobalSubscription) -> None:
    sub.close()
    with _lock:
        _global_subscribers.discard(sub)


def publish(track_id: str, payload: dict[str, Any]) -> int:
    """Broadcast a Karaoke status snapshot to per-track and global SSE listeners."""
    global _seq_counter
    with _lock:
        _seq_counter += 1
        seq = _seq_counter
        subs = tuple(_subscribers.get(track_id, ()))
        global_subs = tuple(_global_subscribers)
    frame = StatusFrame(seq=seq, payload=dict(payload))
    for sub in subs:
        sub.offer(frame)
    for gsub in global_subs:
        gsub.offer(track_id, frame)
    return seq


def subscriber_count(track_id: str) -> int:
    with _lock:
        return len(_subscribers.get(track_id, ()))


def global_subscriber_count() -> int:
    with _lock:
        return len(_global_subscribers)
