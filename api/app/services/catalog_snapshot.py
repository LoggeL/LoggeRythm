"""Bounded last-complete catalog snapshots with nonblocking refresh and progress."""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from threading import Lock
from time import monotonic

from fastapi import HTTPException

READY_TTL_SEC = 3600
# A snapshot with missing sources is rebuilt much sooner than a complete one.
INCOMPLETE_TTL_SEC = 300


@dataclass(frozen=True)
class CatalogResult:
    """A loader result; ``missing`` names the sources whose entries it lacks."""
    items: list
    missing: tuple[str, ...] = ()


class CatalogSnapshots:
    def __init__(self, max_entries=256, workers=3):
        self._entries = OrderedDict()
        self._lock = Lock()
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="catalog")
        self._max_entries = max_entries

    def read(self, key, signature, total, loader, *, refresh=False):
        with self._lock:
            entry = self._entries.get(key)
            if entry:
                self._entries.move_to_end(key)
                # One running job per owner, even if their watchlist changes during
                # a refresh. The next poll starts the new signature after this one.
                if entry["state"] == "loading" or (
                    entry["signature"] == signature and not refresh and monotonic() < entry["expires"]
                ):
                    return self._public(entry)
            elif len(self._entries) >= self._max_entries:
                oldest = next((k for k, v in self._entries.items() if v["state"] != "loading"), None)
                if oldest is None:
                    raise HTTPException(503, "All catalog refresh slots are in use")
                del self._entries[oldest]
            current = dict(signature=signature, state="loading", completed=0, total=total,
                           items=entry["items"] if entry else None,
                           updated_at=entry["updated_at"] if entry else None, error=None, expires=0,
                           missing=entry["missing"] if entry else [])
            self._entries[key] = current
            self._pool.submit(self._load, current, loader)
            return self._public(current)

    @staticmethod
    def _public(entry):
        return {key: entry[key] for key in ("state", "completed", "total", "items", "missing", "updated_at", "error")}

    def _load(self, entry, loader):
        def progressed(completed=1, additional=0):
            with self._lock:
                entry["completed"] += completed
                entry["total"] += additional
        try:
            result = loader(progressed)
        except Exception as exc:
            with self._lock:
                entry.update(state="failed", error=str(exc) or type(exc).__name__, expires=monotonic() + 60)
            return
        if not isinstance(result, CatalogResult):
            result = CatalogResult(result)
        ttl = INCOMPLETE_TTL_SEC if result.missing else READY_TTL_SEC
        with self._lock:
            entry.update(state="ready", completed=entry["total"], items=result.items,
                         missing=list(result.missing), error=None,
                         updated_at=datetime.now(timezone.utc), expires=monotonic() + ttl)
