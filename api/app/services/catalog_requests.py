"""Count the public catalog GET attempts attributable to one operation.

The request executes on the worker that wins a shared cache load. Other
operations waiting on the same future make no request of their own.
"""
from __future__ import annotations

from contextvars import ContextVar
from functools import partial
from threading import Lock
from typing import Callable, ParamSpec, TypeVar

_P = ParamSpec("_P")
_T = TypeVar("_T")
_active: ContextVar[Counter | None] = ContextVar("catalog_requests", default=None)


class Counter:
    def __init__(self) -> None:
        self.attempts = 0
        self.lock = Lock()

    def run(self, fn: Callable[_P, _T], /, *args: _P.args, **kwargs: _P.kwargs) -> _T:
        token = _active.set(self)
        try:
            return fn(*args, **kwargs)
        finally:
            _active.reset(token)


def attempted() -> None:
    counter = _active.get()
    if counter is not None:
        with counter.lock:
            counter.attempts += 1


def worker(fn: Callable[_P, _T]) -> Callable[_P, _T]:
    """Pass only this counter through nested track-credit executor boundaries."""
    counter = _active.get()
    return partial(counter.run, fn) if counter is not None else fn
