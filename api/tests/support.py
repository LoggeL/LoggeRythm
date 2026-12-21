"""Shared helpers for the API tests: databases, and no way out to the network.

Importing this module blocks connections that leave the machine. Test discovery
imports every module before the first test runs, so one import covers the whole
suite. A blocked call means a mock is missing or does not reach the code.
"""
from __future__ import annotations

import ipaddress
import socket
import unittest
from collections.abc import Callable, Iterator
from functools import cache
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.db import models  # noqa: F401 - registers every table
from app.db.session import Base, get_db
from app.main import app


class OutsideConnectionBlocked(AssertionError):
    """A test tried to reach a host other than this machine.

    Deliberately not an ``OSError``: ``requests`` and the retry helpers would
    treat that as an ordinary outage and a test could pass because of it.
    """


_real_connect = socket.socket.connect
_real_connect_ex = socket.socket.connect_ex
_real_getaddrinfo = socket.getaddrinfo


def _require_local(host: object) -> None:
    name = host.decode("idna") if isinstance(host, bytes) else host
    if name in (None, "", "localhost"):
        return
    try:
        if ipaddress.ip_address(str(name)).is_loopback:
            return
    except ValueError:
        pass  # a host name, not an address
    raise OutsideConnectionBlocked(
        f"A test tried to reach {name!r}. API tests run offline: mock the client "
        "where the code looks it up at call time."
    )


def _require_local_address(sock: socket.socket, address: object) -> None:
    if sock.family in (socket.AF_INET, socket.AF_INET6):
        _require_local(address[0])  # type: ignore[index]


def _connect(sock: socket.socket, address):
    _require_local_address(sock, address)
    return _real_connect(sock, address)


def _connect_ex(sock: socket.socket, address):
    _require_local_address(sock, address)
    return _real_connect_ex(sock, address)


def _getaddrinfo(host, *args, **kwargs):
    _require_local(host)
    return _real_getaddrinfo(host, *args, **kwargs)


socket.socket.connect = _connect  # type: ignore[method-assign]
socket.socket.connect_ex = _connect_ex  # type: ignore[method-assign]
socket.getaddrinfo = _getaddrinfo


@cache
def _template() -> Engine:
    """One database with the current schema; every test gets a copy of it."""
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    return engine


def create_schema(engine: Engine) -> None:
    """Give an empty SQLite database every table.

    Same result as ``Base.metadata.create_all`` for a fraction of its CPU time.
    """
    source = _template().raw_connection()
    target = engine.raw_connection()
    try:
        if target.driver_connection.execute("SELECT count(*) FROM sqlite_master").fetchone()[0]:
            raise ValueError(f"create_schema would overwrite the tables in {engine.url}")
        source.driver_connection.backup(target.driver_connection)
    finally:
        target.close()
        source.close()


def memory_engine(*, foreign_keys: bool = False) -> Engine:
    """An in-memory database with every table; all threads share one connection."""
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    if foreign_keys:
        with engine.connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
    create_schema(engine)
    return engine


def file_engine(path: str | Path) -> Engine:
    """A database file with every table, for tests that need real parallel connections."""
    engine = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})
    create_schema(engine)
    return engine


def use_sessions(test: unittest.TestCase, sessions: Callable[[], Session]) -> None:
    """Let the app's requests use ``sessions`` until the test ends."""

    def override_db() -> Iterator[Session]:
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    test.addCleanup(app.dependency_overrides.pop, get_db, None)
