"""SQLAlchemy 2.0 engine, session factory, declarative base and FastAPI dependency."""
import sqlite3
from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Connection, Engine, make_url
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



def _sqlite_is_file_backed(database: str | None) -> bool:
    return bool(database) and database != ":memory:" and "mode=memory" not in database


_url = make_url(DATABASE_URL)
_SQLITE_FILE_BACKED = _url.get_backend_name() == "sqlite" and _sqlite_is_file_backed(_url.database)

# A request keeps one pooled connection from its first query to its response.
# FastAPI runs sync endpoints on up to 40 threads (anyio's default limiter),
# storage bookkeeping opens a second session inside some of them, and async
# endpoints and daemon threads add their own. SQLAlchemy's default of 15
# connections is below that, so a few slow Deezer calls made unrelated requests
# wait up to 30 s for a connection. SQLite connections are only file handles:
# allow two per worker thread and keep a normal evening's worth open.
# In-memory databases and other servers keep SQLAlchemy's defaults.
_pool_args = {"pool_size": 20, "max_overflow": 60} if _SQLITE_FILE_BACKED else {}

engine = create_engine(DATABASE_URL, connect_args=_connect_args, future=True, **_pool_args)

# Production runs on a single SQLite file shared by threadpool request handlers,
# Connect persistence and daemon threads. The default rollback journal lets one
# writer lock out every reader and fsyncs several times per commit. WAL lets
# readers run during writes; synchronous=NORMAL under WAL survives app crashes
# (only an OS crash/power loss can drop the last commits); busy_timeout waits
# instead of failing with "database is locked" after pysqlite's 5 s default.
# Bound to the app engine only: test engines (often :memory:) keep their defaults.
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


def release_connection(db: Session) -> None:
    """Return the request's pooled connection before a slow external call.

    Loaded objects stay usable, and the next query checks a connection out
    again. That checkout can wait for the pool, so on the event loop call this
    only when no query follows. Meant for the end of a read-only phase:
    unsaved changes raise instead of being committed as a side effect.
    """
    if db.new or db.dirty or db.deleted:
        raise RuntimeError("Cannot release a database connection with unsaved changes")
    db.commit()


def _sqlite_in_transaction(connection: Connection) -> bool:
    driver = connection.connection.driver_connection
    if not isinstance(driver, sqlite3.Connection):
        raise RuntimeError("Expected an open sqlite3 connection")
    return driver.in_transaction


def begin_sqlite_write(db: Session) -> None:
    """Protect a read-before-write check where SQLite ignores FOR UPDATE."""
    connection = db.connection()
    if connection.dialect.name == "sqlite" and not _sqlite_in_transaction(connection):
        connection.exec_driver_sql("BEGIN IMMEDIATE")


def begin_read_snapshot(db: Session) -> None:
    """Let all following reads of this session see one state of the database.

    pysqlite opens a transaction only for writes, so every SELECT sees the
    newest commit: a play stored between two queries made totals and their
    breakdown disagree. For read-only requests; closing the session ends it.
    """
    connection = db.connection()
    if connection.dialect.name != "sqlite":
        raise RuntimeError(f"No read snapshot implemented for {connection.dialect.name}")
    if _sqlite_in_transaction(connection):
        raise RuntimeError("Cannot start a read snapshot inside an open transaction")
    connection.exec_driver_sql("BEGIN")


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
