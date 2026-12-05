"""SQLAlchemy 2.0 engine, session factory, declarative base and FastAPI dependency."""
import sqlite3
from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from ..config import DATABASE_URL

# SQLite needs check_same_thread=False because FastAPI may touch a session
# from a different thread (run_in_threadpool). Harmless for other backends.
_connect_args = (
    {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
)

# SQLite's built-in lower()/LIKE only fold ASCII, so "Ärzte" never matches
# "ärzte". Every SQLite connection (the app engine and test engines alike)
# gets a Unicode-aware casefold function for case-insensitive search instead.
SQLITE_CASEFOLD_FUNCTION = "lr_casefold"


def _sqlite_casefold(value: object) -> str | None:
    if value is None:
        return None  # SQL NULL stays NULL, like the built-in lower().
    if not isinstance(value, str):
        raise TypeError(
            f"{SQLITE_CASEFOLD_FUNCTION}() expects TEXT, got {type(value).__name__}"
        )
    return value.casefold()


@event.listens_for(Engine, "connect")
def _register_sqlite_functions(dbapi_connection, _connection_record) -> None:
    if isinstance(dbapi_connection, sqlite3.Connection):
        dbapi_connection.create_function(
            SQLITE_CASEFOLD_FUNCTION, 1, _sqlite_casefold, deterministic=True
        )


engine = create_engine(DATABASE_URL, connect_args=_connect_args, future=True)


def _sqlite_is_file_backed(database: str | None) -> bool:
    return bool(database) and database != ":memory:" and "mode=memory" not in database


# Production runs on a single SQLite file shared by threadpool request handlers,
# Connect persistence and daemon threads. The default rollback journal lets one
# writer lock out every reader and fsyncs several times per commit. WAL lets
# readers run during writes; synchronous=NORMAL under WAL survives app crashes
# (only an OS crash/power loss can drop the last commits); busy_timeout waits
# instead of failing with "database is locked" after pysqlite's 5 s default.
# Bound to the app engine only: test engines (often :memory:) keep their defaults.
_SQLITE_FILE_BACKED = engine.dialect.name == "sqlite" and _sqlite_is_file_backed(
    engine.url.database
)


@event.listens_for(engine, "connect")
def _configure_sqlite_connection(dbapi_connection, _connection_record) -> None:
    if not isinstance(dbapi_connection, sqlite3.Connection):
        return
    cursor = dbapi_connection.cursor()
    try:
        if _SQLITE_FILE_BACKED:
            cursor.execute("PRAGMA journal_mode=WAL")
            row = cursor.fetchone()
            mode = row[0] if row else None
            if not isinstance(mode, str) or mode.lower() != "wal":
                raise RuntimeError(
                    f"SQLite refused WAL journal mode (got {mode!r}) for "
                    f"{engine.url.render_as_string(hide_password=True)}"
                )
            cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=15000")
        cursor.execute("PRAGMA temp_store=MEMORY")
    finally:
        cursor.close()
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    """Declarative base for all ORM models."""


def get_db() -> Iterator[Session]:
    """Yield a database session, closing it when the request completes."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _ensure_columns() -> None:
    """Add columns introduced after a table was first created.

    ``create_all`` never ALTERs an existing table, so additive columns on the
    dev SQLite DB need a tiny explicit migration. Idempotent: only adds a column
    when ``PRAGMA table_info`` shows it missing.
    """
    if not DATABASE_URL.startswith("sqlite"):
        return
    from sqlalchemy import text

    wanted = {
        "playlist_tracks": [("album_id", "VARCHAR(32) NOT NULL DEFAULT ''")],
        "likes": [("album_id", "VARCHAR(32) NOT NULL DEFAULT ''")],
    }
    with engine.begin() as conn:
        for table, cols in wanted.items():
            existing = {
                row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))
            }
            for name, ddl in cols:
                if name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))


def init_db() -> None:
    """Create all tables (dev convenience; replace with Alembic later)."""
    from . import models  # noqa: F401 — register models on the metadata

    Base.metadata.create_all(engine)
    _ensure_columns()
