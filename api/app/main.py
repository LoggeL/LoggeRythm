"""LoggeRythm API — clean REST backend.

Wires together browse/stream/auth/likes/playlists routers, the SQLAlchemy DB,
cookie-based JWT auth and the Deezer adapter. The audio stream/Range logic
lives in routers/stream.py and is preserved verbatim from the verified spike.
"""
import logging
import os
import threading
import traceback
from contextlib import ExitStack, asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from sqlalchemy import insert, inspect, select, text, update
from sqlalchemy.schema import CreateColumn
from starlette.exceptions import HTTPException as StarletteHTTPException

from .api_version import API_VERSION
from .config import APP_ENV, CORS_ORIGINS, validate_runtime_config
from .db.models import (
    DataMigration,
    ImportJob,
    Like,
    OAuthExchangeCode,
    OAuthState,
    PartySession,
    PartyTrack,
    Play,
    Playlist,
    PlaylistTrack,
    StoredLyrics,
    StoredTrack,
    User,
)
from .db.playlist_ids import migrate_playlist_ids
from .db.session import SessionLocal, engine, init_db
from .http_failure import UpstreamFailure
from .openapi_security import install_auth_openapi
from .routers import (
    admin,
    agent,
    auth,
    browse,
    compatibility,
    connect,
    diagnostics,
    dj,
    download_templates,
    follows,
    hidden,
    home,
    karaoke,
    library_pins,
    inbox,
    likes,
    lyrics,
    party,
    passkeys,
    playlist_folders,
    playlists,
    profile,
    prompt_mix,
    radio,
    resolve,
    saved_albums,
    social,
    stats,
    stream,
)
from .services import (
    audio_analysis,
    cover_repair,
    deezer_client,
    import_jobs,
    likes_dedup,
    radar_preload,
    storage,
)
from .services import diagnostics as diagnostics_service
from .services import lyric_search, lyrics_jobs
from .services.dj import service as dj_service
from .services.karaoke import service as karaoke_service


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    with _startup():
        yield


app = FastAPI(title="LoggeRythm API", version=API_VERSION, lifespan=_lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Retry-After"],
)

# Outside production we surface the real exception type/message (and a trimmed
# traceback) to the client instead of an opaque "Internal Server Error", which
# makes debugging from the browser far easier.
_EXPOSE_ERROR_DETAILS = APP_ENV not in {"prod", "production"}

logger = logging.getLogger(__name__)


@app.exception_handler(StarletteHTTPException)
async def _log_server_errors(request: Request, exc: StarletteHTTPException):
    """Record why a request was answered with a deliberate 5xx.

    uvicorn's access log only has the status, so an upstream failure turned
    into an ``HTTPException`` left no cause anywhere.
    """
    if exc.status_code >= 500:
        logger.error(
            "%s %s -> %s: %s", request.method, request.url.path, exc.status_code,
            exc.log_detail if isinstance(exc, UpstreamFailure) else exc.detail,
        )
    return await http_exception_handler(request, exc)


@app.exception_handler(Exception)
async def _unhandled_exception_handler(
    request: Request, exc: Exception
) -> JSONResponse:
    """Return the real error detail to the client (verbose outside production).

    FastAPI handles ``HTTPException`` and request-validation errors itself, so
    this only fires for genuinely unexpected exceptions that would otherwise
    collapse into a detail-less 500.
    """
    tb = traceback.format_exc()
    print(f"Unhandled error on {request.method} {request.url.path}:\n{tb}")
    if _EXPOSE_ERROR_DETAILS:
        body: dict = {
            "detail": f"{type(exc).__name__}: {exc}",
            "error_type": type(exc).__name__,
            # Last frames are the most relevant for pinpointing the cause.
            "traceback": tb.rstrip().splitlines()[-15:],
        }
    else:
        body = {"detail": "Internal Server Error"}
    return JSONResponse(status_code=500, content=body)

_STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")


# Declarative SQLite column migrations — a stand-in for Alembic. Each entry adds
# one column to a pre-existing table when it's missing, with an optional one-off
# backfill statement. Tables created fresh by ``create_all`` already have every
# column, so those entries are simply skipped. Append new columns here; never
# edit/remove past entries (older DBs replay the whole list on each startup).
_COLUMN_MIGRATIONS: tuple[dict[str, str], ...] = (
    {"table": "users", "column": "is_admin", "ddl": "BOOLEAN NOT NULL DEFAULT 0"},
    {"table": "users", "column": "is_approved", "ddl": "BOOLEAN NOT NULL DEFAULT 0"},
    {"table": "users", "column": "avatar_url", "ddl": "VARCHAR(500)"},
    {"table": "users", "column": "crossfade_enabled", "ddl": "BOOLEAN NOT NULL DEFAULT 0"},
    {"table": "users", "column": "crossfade_duration_sec", "ddl": "INTEGER NOT NULL DEFAULT 5"},
    {"table": "playlists", "column": "is_public", "ddl": "BOOLEAN NOT NULL DEFAULT 0"},
    {
        "table": "stored_tracks",
        "column": "last_accessed",
        "ddl": "DATETIME",
        "backfill": "UPDATE stored_tracks SET last_accessed = created_at WHERE last_accessed IS NULL",
    },
    {"table": "stored_lyrics", "column": "source", "ddl": "VARCHAR(40) NOT NULL DEFAULT 'lrclib'"},
    {"table": "stored_lyrics", "column": "ai_generated", "ddl": "BOOLEAN NOT NULL DEFAULT 0"},
    # Full performer credit list for tracks with several artists.
    {"table": "playlist_tracks", "column": "artists_json", "ddl": "TEXT NOT NULL DEFAULT '[]'"},
    {"table": "likes", "column": "artists_json", "ddl": "TEXT NOT NULL DEFAULT '[]'"},
    {"table": "plays", "column": "artists_json", "ddl": "TEXT NOT NULL DEFAULT '[]'"},
    {"table": "party_tracks", "column": "artists_json", "ddl": "TEXT NOT NULL DEFAULT '[]'"},
    # Host-authoritative playback state for real-time party mode.
    {"table": "party_sessions", "column": "is_playing", "ddl": "BOOLEAN NOT NULL DEFAULT 0"},
    {"table": "party_sessions", "column": "position_sec", "ddl": "FLOAT NOT NULL DEFAULT 0"},
    {"table": "party_sessions", "column": "playback_updated_at", "ddl": "DATETIME"},
    # Whisper transcription cached next to the non-AI primary lyrics (variant=ai).
    {"table": "stored_lyrics", "column": "whisper_lines_json", "ddl": "TEXT"},
    {"table": "stored_lyrics", "column": "whisper_source", "ddl": "VARCHAR(40)"},
)

# New portable migrations use SQLAlchemy's dialect compiler so SQLite and
# PostgreSQL receive their native representation of types such as ``Uuid``.
# Keep the legacy SQLite DDL above untouched: deployed databases may still
# need to replay it, while fresh databases already contain every model field.
_PORTABLE_COLUMN_MIGRATIONS = (
    Play.__table__.c.event_id,
    PartyTrack.__table__.c.added_by_member,
    PartyTrack.__table__.c.loudness_gain_db,
    PartySession.__table__.c.guests_can_control,
    PartySession.__table__.c.playback_changed_by,
    PartySession.__table__.c.playback_revision,
    PartySession.__table__.c.auto_dj,
    PartySession.__table__.c.karaoke_json,
    StoredTrack.__table__.c.requested_by_user_id,
    StoredTrack.__table__.c.request_source,
    StoredTrack.__table__.c.audio_format,
    StoredTrack.__table__.c.loudness_gain_db,
    StoredTrack.__table__.c.loudness_lufs,
    StoredTrack.__table__.c.loudness_peak,
    StoredTrack.__table__.c.bpm,
    Playlist.__table__.c.is_collaborative,
    Playlist.__table__.c.revision,
    PlaylistTrack.__table__.c.added_by_user_id,
    PlaylistTrack.__table__.c.isrc,
    PlaylistTrack.__table__.c.loudness_gain_db,
    Like.__table__.c.isrc,
    Like.__table__.c.loudness_gain_db,
    User.__table__.c.share_listening_activity,
    User.__table__.c.preferred_quality,
    User.__table__.c.dj_transitions_enabled,
    User.__table__.c.gapless_albums_enabled,
    User.__table__.c.auto_radio_enabled,
    User.__table__.c.privacy_diagnostics_transitions,
    User.__table__.c.privacy_diagnostics_audio_performance,
    User.__table__.c.privacy_diagnostics_include_tracks,
    User.__table__.c.private_session_until,
    User.__table__.c.google_sub,
    User.__table__.c.webauthn_user_handle,
    User.__table__.c.sessions_valid_after,
    User.__table__.c.google_linked_at,
    OAuthState.__table__.c.link_user_id,
    OAuthExchangeCode.__table__.c.google_sub,
    StoredLyrics.__table__.c.instrumental,
    ImportJob.__table__.c.target_playlist_id,
    ImportJob.__table__.c.create_playlist_name,
    ImportJob.__table__.c.created_playlist_id,
    Playlist.__table__.c.is_blend,
    Playlist.__table__.c.blend_partner_user_id,
)
_PORTABLE_COLUMN_BACKFILLS: dict[tuple[str, str], str] = {
    (
        "playlist_tracks",
        "added_by_user_id",
    ): (
        "UPDATE playlist_tracks "
        "SET added_by_user_id = ("
        "SELECT playlists.user_id FROM playlists "
        "WHERE playlists.id = playlist_tracks.playlist_id"
        ") "
        "WHERE added_by_user_id IS NULL"
    ),
    # Blends created before ``is_blend`` existed are recognizable only by the
    # shape ``create_blend_playlist`` gave them: a playlist named "Blend: A × B"
    # that is collaborative or still has a collaborator (turning collaboration
    # off keeps collaborators as read-only members). The SQL avoids ``%``:
    # ``exec_driver_sql`` hands it to pyformat drivers (psycopg) verbatim, where
    # a bare ``%`` is a placeholder. SUBSTR/REPLACE/EXISTS and the TRUE literal
    # behave the same on SQLite and PostgreSQL.
    ("playlists", "is_blend"): (
        "UPDATE playlists SET is_blend = TRUE "
        "WHERE SUBSTR(name, 1, 7) = 'Blend: ' "
        "AND REPLACE(name, ' × ', '') <> name "
        "AND ("
        "is_collaborative = TRUE "
        "OR EXISTS ("
        "SELECT 1 FROM playlist_collaborators "
        "WHERE playlist_collaborators.playlist_id = playlists.id"
        ")"
        ")"
    ),
    # Legacy blends did not record their partner: the earliest-joined
    # collaborator at migration time is the best evidence of who it was. A
    # legacy blend without collaborators keeps NULL and shows only the owner.
    ("playlists", "blend_partner_user_id"): (
        "UPDATE playlists SET blend_partner_user_id = ("
        "SELECT playlist_collaborators.user_id FROM playlist_collaborators "
        "WHERE playlist_collaborators.playlist_id = playlists.id "
        "ORDER BY playlist_collaborators.joined_at, playlist_collaborators.id "
        "LIMIT 1"
        ") "
        "WHERE is_blend = TRUE"
    ),
}
# Backfills that read other tables. A database that predates such a table
# cannot hold the rows the backfill looks for (blends were introduced after
# collaborative playlists), so the backfill has nothing to do there.
_PORTABLE_BACKFILL_SOURCE_TABLES: dict[tuple[str, str], tuple[str, ...]] = {
    ("playlists", "is_blend"): ("playlist_collaborators",),
    ("playlists", "blend_partner_user_id"): ("playlist_collaborators",),
}
_PORTABLE_INDEX_MIGRATIONS = (
    *(
        index
        for index in Play.__table__.indexes
        if index.name
        in {"uq_play_user_event_id", "ix_plays_user_played_at", "ix_plays_user_cover_url", "ix_plays_user_deezer_id"}
    ),
    *(
        index
        for index in StoredTrack.__table__.indexes
        if index.name == "ix_stored_tracks_requested_by_user_id"
    ),
    *(
        index
        for index in PlaylistTrack.__table__.indexes
        if index.name
        in {"ix_playlist_tracks_added_by_user_id", "ix_playlist_tracks_deezer_id"}
    ),
    *(
        index
        for index in Like.__table__.indexes
        if index.name in {"ix_likes_user_isrc", "uq_like_user_isrc", "ix_likes_deezer_id"}
    ),
    *(
        index
        for index in User.__table__.indexes
        if index.name in {"uq_users_google_sub", "uq_users_webauthn_user_handle"}
    ),
)


def _run_column_migrations(target_engine=None) -> None:
    """Apply additive schema migrations idempotently.

    Historical entries are SQLite-only raw DDL. New portable entries are
    compiled by SQLAlchemy and exercised for both SQLite and PostgreSQL.
    """
    active_engine = target_engine if target_engine is not None else engine
    with active_engine.begin() as conn:
        cache: dict[str, set[str]] = {}

        def columns(table: str) -> set[str]:
            if table not in cache:
                inspector = inspect(conn)
                if not inspector.has_table(table):
                    cache[table] = set()
                else:
                    cache[table] = {
                        str(column["name"])
                        for column in inspector.get_columns(table)
                    }
            return cache[table]

        if active_engine.dialect.name == "sqlite":
            for spec in _COLUMN_MIGRATIONS:
                table, column = spec["table"], spec["column"]
                cols = columns(table)
                # Empty set → table doesn't exist yet; nothing to alter.
                if not cols or column in cols:
                    continue
                conn.exec_driver_sql(
                    f"ALTER TABLE {table} ADD COLUMN {column} {spec['ddl']}"
                )
                cols.add(column)
                if spec.get("backfill"):
                    conn.exec_driver_sql(spec["backfill"])

        preparer = conn.dialect.identifier_preparer
        for column in _PORTABLE_COLUMN_MIGRATIONS:
            table = column.table.name
            cols = columns(table)
            if not cols or column.name in cols:
                continue
            column_ddl = str(CreateColumn(column).compile(dialect=conn.dialect))
            conn.exec_driver_sql(
                "ALTER TABLE "
                f"{preparer.quote(table)} ADD COLUMN {column_ddl}"
            )
            cols.add(column.name)
            backfill_sql = _PORTABLE_COLUMN_BACKFILLS.get((table, column.name))
            source_tables = _PORTABLE_BACKFILL_SOURCE_TABLES.get(
                (table, column.name), ()
            )
            if backfill_sql is not None and all(
                columns(source) for source in source_tables
            ):
                conn.exec_driver_sql(backfill_sql)

        for index in _PORTABLE_INDEX_MIGRATIONS:
            table_name = index.table.name
            table_columns = columns(table_name)
            # A legacy table that predates an indexed column gets the index
            # once that column exists (queries on it fail loudly until then).
            if table_columns and all(col.name in table_columns for col in index.columns):
                index.create(bind=conn, checkfirst=True)

    migrate_playlist_ids(active_engine)


# Deezer's GAIN is integrated loudness (LUFS), but until 2026-11-30 it was stored
# as loudness_gain_db, which inverted normalization (quiet tracks were attenuated
# the most). stored_tracks rows without loudness_lufs hold that raw value; rows
# with loudness_lufs were measured by audio_analysis and are already correct.
# Per-user copies (likes, playlist_tracks, party_tracks) take the corrected
# stored_tracks gain when one exists and are converted in place otherwise.
_DEEZER_GAIN_MIGRATION = "2026-11-30-deezer-gain-is-integrated-loudness"
_PER_USER_LOUDNESS_TABLES = ("likes", "playlist_tracks", "party_tracks")


def _migrate_deezer_gain_to_lufs(conn) -> dict[str, int]:
    from .services.loudness import TARGET_LUFS

    converted: dict[str, int] = {}
    converted["stored_tracks"] = conn.execute(
        text(
            "UPDATE stored_tracks "
            "SET loudness_lufs = loudness_gain_db, "
            "loudness_gain_db = :target - loudness_gain_db "
            "WHERE loudness_lufs IS NULL AND loudness_gain_db IS NOT NULL"
        ),
        {"target": TARGET_LUFS},
    ).rowcount
    for table in _PER_USER_LOUDNESS_TABLES:
        stored = (
            "FROM stored_tracks st WHERE st.deezer_id = "
            f"{table}.deezer_id AND st.loudness_gain_db IS NOT NULL"
        )
        from_stored = conn.execute(
            text(
                f"UPDATE {table} SET loudness_gain_db = "
                f"(SELECT st.loudness_gain_db {stored}) "
                f"WHERE loudness_gain_db IS NOT NULL AND EXISTS (SELECT 1 {stored})"
            )
        ).rowcount
        in_place = conn.execute(
            text(
                f"UPDATE {table} SET loudness_gain_db = :target - loudness_gain_db "
                f"WHERE loudness_gain_db IS NOT NULL AND NOT EXISTS (SELECT 1 {stored})"
            ),
            {"target": TARGET_LUFS},
        ).rowcount
        converted[table] = from_stored + in_place
    return converted


# Groq transcriptions carry a timestamp on every line and word, but until
# 2026-12-03 they were stored as unsynced, so no client followed them.
_GROQ_LYRICS_SYNCED_MIGRATION = "2026-12-03-groq-lyrics-are-synced"


def _migrate_groq_lyrics_to_synced(conn) -> dict[str, int]:
    marked = conn.execute(
        update(StoredLyrics)
        .where(
            StoredLyrics.ai_generated.is_(True),
            StoredLyrics.source.like("groq%"),
            StoredLyrics.lines_json != "[]",
        )
        .values(synced=True)
    ).rowcount
    return {"stored_lyrics": marked}


_DATA_MIGRATIONS = (
    (_DEEZER_GAIN_MIGRATION, _migrate_deezer_gain_to_lufs),
    (_GROQ_LYRICS_SYNCED_MIGRATION, _migrate_groq_lyrics_to_synced),
)


def _run_data_migrations(target_engine=None) -> None:
    """Apply one-shot data rewrites recorded in ``data_migrations``.

    Each migration and its ledger row commit in one transaction, so a crash
    either leaves the data untouched or marks it done — never half-applied.
    """
    active_engine = target_engine if target_engine is not None else engine
    for name, migrate in _DATA_MIGRATIONS:
        with active_engine.begin() as conn:
            done = conn.execute(
                select(DataMigration.name).where(DataMigration.name == name)
            ).first()
            if done is not None:
                continue
            converted = migrate(conn)
            conn.execute(insert(DataMigration).values(name=name))
        print(f"Data migration {name}: converted rows {converted}", flush=True)


def _bootstrap_admin() -> None:
    """Promote the lowest-id user to admin if no admin exists yet."""
    with SessionLocal() as db:
        has_admin = db.scalar(
            select(User).where(User.is_admin.is_(True)).limit(1)
        )
        if has_admin is not None:
            return
        first = db.scalar(select(User).order_by(User.id).limit(1))
        if first is not None:
            first.is_admin = True
            first.is_approved = True
            db.commit()
            print(f"Bootstrapped admin: user id={first.id} ({first.email}).")


def _cleanup_loop(stop: threading.Event) -> None:
    """Daemon: every few hours, evict tracks past the retention window and
    delete client diagnostics past their 90-day retention.

    A failure stops the daemon (no silent retry loop). The failure is recorded
    so ``/api/admin/status`` reports that automatic cleanup is down until the
    next restart, and re-raised so the thread's traceback lands in the log.
    """
    while not stop.wait(6 * 3600):
        try:
            failures = []
            try:
                result = storage.cleanup_old()
                if result.get("removed"):
                    print(f"Storage cleanup: removed {result['removed']} stale tracks.")
            except Exception as exc:
                failures.append(exc)
            try:
                pruned = diagnostics_service.prune_all_expired()
                if pruned:
                    print(f"Diagnostics retention: removed {pruned} expired events.")
            except Exception as exc:
                failures.append(exc)
            if len(failures) == 1:
                raise failures[0]
            if failures:
                raise ExceptionGroup("Storage and diagnostics cleanup both failed", failures)
        except BaseException as exc:
            storage.record_cleanup_daemon_failure(exc)
            print(
                "Storage cleanup daemon STOPPED: automatic eviction of tracks and "
                "expired diagnostics is disabled until restart. "
                f"Cause: {type(exc).__name__}: {exc}",
                flush=True,
            )
            raise


def _startup() -> ExitStack:
    validate_runtime_config()
    audio_analysis.require_ffmpeg()  # loudness, exports and DJ transitions need it
    init_db()
    _run_column_migrations()
    _run_data_migrations()
    lyric_search.install_index(engine)
    _bootstrap_admin()
    import_jobs.fail_interrupted()  # jobs a previous process left running
    deezer_client.init_session()
    storage.reconcile()  # backfill DB rows for pre-existing files
    storage.cleanup_old()  # evict stale tracks on boot
    pruned = diagnostics_service.prune_all_expired()  # then every 6 h in _cleanup_loop
    if pruned:
        print(f"Diagnostics retention: removed {pruned} expired events.")
    # Pair each start with its stop immediately. If a later startup step
    # fails, unwind the workers already running, just like normal shutdown.
    with ExitStack() as workers:
        karaoke_service.startup()
        workers.callback(karaoke_service.shutdown)
        workers.callback(lyrics_jobs.queue.shutdown)
        workers.callback(dj_service.shutdown)
        radar_preload.start()
        workers.callback(radar_preload.stop)
        likes_dedup.start()
        workers.callback(likes_dedup.stop)
        cover_repair.start()
        workers.callback(cover_repair.stop)
        stop = threading.Event()
        cleanup = threading.Thread(
            target=_cleanup_loop, args=(stop,), name="storage-cleanup", daemon=True
        )
        storage.clear_cleanup_daemon_failure()
        cleanup.start()
        workers.callback(cleanup.join)
        workers.callback(stop.set)
        print("LoggeRythm API started: DB ready.")
        return workers.pop_all()


@app.get("/")
def index() -> FileResponse:
    return FileResponse(os.path.join(_STATIC_DIR, "test.html"))


app.include_router(browse.router)
app.include_router(agent.router)
app.include_router(compatibility.router)
app.include_router(stream.router)
app.include_router(auth.router)
app.include_router(passkeys.router)
app.include_router(passkeys.well_known_router)
app.include_router(likes.router)
app.include_router(playlists.router)
app.include_router(playlist_folders.router)
app.include_router(follows.router)
app.include_router(saved_albums.router)
app.include_router(library_pins.router)
app.include_router(resolve.router)
app.include_router(lyrics.router)
app.include_router(admin.router)
app.include_router(party.router)
app.include_router(connect.router)
app.include_router(profile.router)
app.include_router(download_templates.router)
app.include_router(radio.router)
app.include_router(prompt_mix.router)
app.include_router(hidden.router)
app.include_router(social.router)
app.include_router(inbox.router)
app.include_router(stats.router)
app.include_router(home.router)
app.include_router(dj.router)
app.include_router(karaoke.router)
app.include_router(diagnostics.router)

# Install after every router so the dependency walk sees the complete API.
install_auth_openapi(app)
