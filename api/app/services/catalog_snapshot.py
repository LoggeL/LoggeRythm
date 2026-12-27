"""Bounded last-complete catalog snapshots with nonblocking refresh and progress."""
import logging
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from threading import Lock
from time import monotonic

from fastapi import HTTPException

from .deezer_rate_limit import DeezerClientError, RateLimited

logger = logging.getLogger(__name__)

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
            oldest = None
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
            current = dict(signature=signature, state="loading", completed=0, total=total,
                           items=entry["items"] if entry else None,
                           updated_at=entry["updated_at"] if entry else None, error=None, expires=0,
                           missing=entry["missing"] if entry else [])
            # A rejected submission must neither evict a ready snapshot nor
            # publish a "loading" state with no worker to complete it.
            self._pool.submit(self._load, current, loader)
            if oldest is not None:
                del self._entries[oldest]
            self._entries[key] = current
            return self._public(current)

    def discard_where(self, predicate):
        """Forget matching entries. Pending workers only mutate their old object."""
        with self._lock:
            keys = [key for key in self._entries if predicate(key)]
            for key in keys:
                del self._entries[key]
            return len(keys)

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
            if not isinstance(result, CatalogResult):
                result = CatalogResult(result)
            if not isinstance(result.items, list):
                raise TypeError("Catalog loader must return a list of items")
        except Exception as exc:
            logger.exception("Catalog refresh failed")
            if isinstance(exc, RateLimited) or isinstance(exc, HTTPException) and exc.status_code == 429:
                message = "Deezer hat das Anfragelimit erreicht. Versuche es später erneut."
            elif isinstance(exc, (DeezerClientError, HTTPException)):
                message = "Der Katalog konnte nicht aktualisiert werden. Versuche es später erneut."
            else:
                message = str(exc) or type(exc).__name__
            with self._lock:
                entry.update(state="failed", error=message, expires=monotonic() + 60)
            return
        ttl = INCOMPLETE_TTL_SEC if result.missing else READY_TTL_SEC
        with self._lock:
            entry.update(state="ready", completed=entry["total"], items=result.items,
                         missing=list(result.missing), error=None,
                         updated_at=datetime.now(timezone.utc), expires=monotonic() + ttl)
