"""Migrate original SQLite playlist keys to non-reusable row IDs."""
import re

from sqlalchemy import Connection, Engine


def _legacy_tables(conn: Connection) -> list[str]:
    return list(
        conn.exec_driver_sql(
            "SELECT name FROM sqlite_master WHERE type = 'table' "
            "AND name IN ('playlists', 'playlist_tracks') "
            "AND instr(upper(sql), 'AUTOINCREMENT') = 0"
        ).scalars()
    )


def _rebuild(conn: Connection, name: str) -> None:
    # Keep the original declarations verbatim apart from the ID. Reflecting
    # and recompiling can lose inline REFERENCES ... ON DELETE actions.
    ddl = conn.exec_driver_sql(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).scalar_one()
    body = ddl[ddl.index("("):]
    # Earlier releases used either inline INTEGER PRIMARY KEY or SQLAlchemy's
    # separate PRIMARY KEY (id). SQLite requires AUTOINCREMENT inline.
    body, separate = re.subn(
        r',\s*PRIMARY\s+KEY\s*\(\s*"?id"?\s*\)(?=\s*[,)])', "", body, flags=re.I
    )
    primary = "" if separate else r"\s+PRIMARY\s+KEY"
    body, changed = re.subn(
        r'^(\(\s*"?id"?\s+INTEGER(?:\s+NOT\s+NULL)?)' + primary + r"(?=\s*[,)])",
        r"\1 PRIMARY KEY AUTOINCREMENT", body, flags=re.I,
    )
    if changed != 1 or separate > 1:
        raise RuntimeError(f"Cannot migrate {name}: expected id INTEGER as the sole primary key")
    objects = conn.exec_driver_sql(
        "SELECT sql FROM sqlite_master WHERE tbl_name = ? "
        "AND type IN ('index', 'trigger') AND sql IS NOT NULL",
        (name,),
    ).scalars().all()
    # Names come from the fixed allowlist in _legacy_tables. table_info
    # excludes generated columns, which must not be copied explicitly.
    columns = ", ".join(
        conn.dialect.identifier_preparer.quote(row[1])
        for row in conn.exec_driver_sql(f"PRAGMA table_info({name})")
    )
    conn.exec_driver_sql(f"CREATE TABLE _new_{name} {body}")
    conn.exec_driver_sql(f"INSERT INTO _new_{name} ({columns}) SELECT {columns} FROM {name}")
    conn.exec_driver_sql(f"DROP TABLE {name}")
    conn.exec_driver_sql(f"ALTER TABLE _new_{name} RENAME TO {name}")
    for sql in objects:
        conn.exec_driver_sql(sql)


def migrate_playlist_ids(engine: Engine) -> None:
    """Rebuild both tables transactionally once. PostgreSQL already uses sequences."""
    if engine.dialect.name != "sqlite":
        return
    with engine.connect() as conn:
        if not _legacy_tables(conn):
            return
        # DROP TABLE would cascade into invitations and folders when foreign
        # keys are enabled. Restore this connection's setting even on failure.
        foreign_keys = conn.exec_driver_sql("PRAGMA foreign_keys").scalar_one()
        legacy_alter = conn.exec_driver_sql("PRAGMA legacy_alter_table").scalar_one()
        try:
            # Other tables' views and triggers reference the original name
            # during the brief interval between DROP and RENAME.
            if not legacy_alter:
                conn.exec_driver_sql("PRAGMA legacy_alter_table=ON")
            if foreign_keys:
                conn.exec_driver_sql("PRAGMA foreign_keys=OFF")
                if conn.exec_driver_sql("PRAGMA foreign_keys").scalar_one():
                    raise RuntimeError("Cannot suspend SQLite constraints for playlist migration")
            # pysqlite does not start a transaction for DDL by default. Include
            # the temporary tables in the rollback and serialize concurrent boots.
            conn.exec_driver_sql("BEGIN IMMEDIATE")
            for name in _legacy_tables(conn):
                _rebuild(conn, name)
            if foreign_keys:
                violation = conn.exec_driver_sql("PRAGMA foreign_key_check").first()
                if violation is not None:
                    raise RuntimeError(f"Playlist migration broke a foreign key: {violation}")
            conn.commit()
        finally:
            conn.rollback()
            if foreign_keys:
                conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            if not legacy_alter:
                conn.exec_driver_sql("PRAGMA legacy_alter_table=OFF")
