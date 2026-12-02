"""Blend flag and blend members on playlist summaries/details, plus the legacy backfill."""
from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.schema import CreateColumn

from app.auth import create_token
from app.db.models import Play, Playlist, PlaylistCollaborator, User
from app.db.session import Base, get_db
from app.main import _PORTABLE_COLUMN_BACKFILLS, _run_column_migrations, app
from app.routers import playlists as playlists_router
from app.services import connect_hub
from app.services import deezer_client as dc
from app.services import deezer_discovery


def _bridge_track(sng_id: str, artist_id: str, artist: str, title: str) -> dict:
    """A Track-mix entry exactly as ``dc.track_mix`` returns it (normalized gw song)."""
    return dc.normalize_gw_song(
        {
            "SNG_ID": sng_id,
            "SNG_TITLE": title,
            "ART_ID": artist_id,
            "ART_NAME": artist,
            "ARTISTS": [
                {"ART_ID": artist_id, "ART_NAME": artist, "ROLE_ID": "0", "ARTISTS_SONGS_ORDER": "1"}
            ],
            "ALB_ID": f"7{sng_id}",
            "ALB_TITLE": f"{title} (Album)",
            "ALB_PICTURE": "d779ba5bc3bb32475a78909d97cf8964",
            "DURATION": "231",
            "RANK": "512000",
            "ISRC": f"FR0NT07{sng_id.zfill(5)}",
            "GAIN": "-7.8",
        }
    )


class BlendMembersTests(unittest.TestCase):
    def setUp(self) -> None:
        deezer_discovery.clear_caches()
        self.addCleanup(deezer_discovery.clear_caches)
        connect_hub.hub.reset_for_tests()
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'blend.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.alice = User(
                email="alice@example.test",
                password_hash="x",
                display_name="Alice",
                avatar_url="/api/users/1/avatar?v=7",
                is_approved=True,
            )
            # No profile picture: a legitimate state, surfaced as avatar_url=None.
            self.bob = User(
                email="bob@example.test",
                password_hash="x",
                display_name="Bob",
                is_approved=True,
            )
            self.carol = User(
                email="carol@example.test",
                password_hash="x",
                display_name="Carol",
                avatar_url="/api/users/3/avatar?v=1",
                is_approved=True,
            )
            db.add_all([self.alice, self.bob, self.carol])
            db.commit()
            for user in (self.alice, self.bob, self.carol):
                db.refresh(user)
            db.add_all(
                [
                    Play(user_id=self.alice.id, deezer_id="1", title="Shared", artist="Daft Punk", artist_id="27", duration_sec=200),
                    Play(user_id=self.alice.id, deezer_id="2", title="Alice Cut", artist="Justice", artist_id="28", duration_sec=190),
                    Play(user_id=self.bob.id, deezer_id="1", title="Shared", artist="Daft Punk", artist_id="27", duration_sec=200),
                    Play(user_id=self.bob.id, deezer_id="3", title="Bob Cut", artist="Kavinsky", artist_id="29", duration_sec=210),
                ]
            )
            db.commit()

        def override_db():
            s = self.SessionFactory()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.headers = {
            user.id: {"Cookie": f"sf_session={create_token(user.id)}"}
            for user in (self.alice, self.bob, self.carol)
        }

    def tearDown(self) -> None:
        app.dependency_overrides.pop(get_db, None)
        self.engine.dispose()
        self.tmp.cleanup()

    def _ref(self, user: User) -> dict:
        return {"id": user.id, "display_name": user.display_name, "avatar_url": user.avatar_url}

    def _create_blend(self) -> dict:
        # The blend is short and shares track "1", so it asks Deezer's Track mix
        # for bridges; these tests are about membership, so the mix is empty.
        # Track mixes are cached per song, so each blend starts from a cold cache.
        deezer_discovery.clear_caches()
        with patch.object(playlists_router.dc, "track_mix", return_value=[]) as mix:
            resp = self.client.post(
                f"/api/playlists/blend/{self.bob.id}", headers=self.headers[self.alice.id]
            )
        self.assertEqual(resp.status_code, 201, resp.text)
        mix.assert_called_once_with("1")
        return resp.json()["playlist"]

    def test_short_blend_appends_track_mix_bridges_of_the_shared_track(self) -> None:
        bridges = [
            # Already in the blend (Alice's unique cut): deduplicated, not repeated.
            _bridge_track("2", "28", "Justice", "Alice Cut"),
            _bridge_track("3135556", "27", "Daft Punk", "Harder, Better, Faster, Stronger"),
            _bridge_track("1152226", "6404", "Justice", "D.A.N.C.E."),
        ] + [
            _bridge_track(str(9000 + idx), "1000", "Mixer", f"Mix Pick {idx}")
            for idx in range(12)
        ]
        with patch.object(playlists_router.dc, "track_mix", return_value=bridges) as mix:
            resp = self.client.post(
                f"/api/playlists/blend/{self.bob.id}", headers=self.headers[self.alice.id]
            )
        self.assertEqual(resp.status_code, 201, resp.text)
        mix.assert_called_once_with("1")
        tracks = resp.json()["playlist"]["tracks"]
        # Own picks first (shared, then interleaved uniques), then at most ten
        # bridges from the mix, minus the one already in the blend.
        expected_bridge_ids = [t["id"] for t in bridges[1:10]]
        self.assertEqual([t["id"] for t in tracks], ["1", "2", "3", *expected_bridge_ids])
        bridge = tracks[3]
        self.assertEqual(bridge["title"], "Harder, Better, Faster, Stronger")
        self.assertEqual(bridge["artist"], "Daft Punk")
        self.assertEqual(bridge["album_id"], "73135556")
        self.assertIn("d779ba5bc3bb32475a78909d97cf8964", bridge["cover"])
        self.assertEqual(bridge["duration_sec"], 231)

    def test_track_mix_failure_fails_the_blend_loudly(self) -> None:
        with patch.object(
            playlists_router.dc,
            "track_mix",
            side_effect=dc.DeezerClientError("Track mix for 1: gw song.getSearchTrackMix failed"),
        ):
            resp = self.client.post(
                f"/api/playlists/blend/{self.bob.id}", headers=self.headers[self.alice.id]
            )
        self.assertEqual(resp.status_code, 500, resp.text)
        self.assertIn("Track mix for 1", resp.json()["detail"])
        # No half-built blend without its bridges is left behind.
        with self.SessionFactory() as db:
            self.assertEqual(db.scalars(select(Playlist)).all(), [])

    def test_blend_without_shared_tracks_asks_for_no_bridges(self) -> None:
        with self.SessionFactory() as db:
            db.add(Play(user_id=self.carol.id, deezer_id="4", title="Carol Cut", artist="Air", artist_id="30", duration_sec=180))
            db.commit()
        with patch.object(playlists_router.dc, "track_mix") as mix:
            resp = self.client.post(
                f"/api/playlists/blend/{self.carol.id}", headers=self.headers[self.alice.id]
            )
        self.assertEqual(resp.status_code, 201, resp.text)
        mix.assert_not_called()
        # Only the listeners' own picks; no bridge tracks were invented.
        self.assertCountEqual([t["id"] for t in resp.json()["playlist"]["tracks"]], ["1", "2", "4"])

    def _summary(self, viewer: User, playlist_id: int) -> dict:
        resp = self.client.get("/api/playlists", headers=self.headers[viewer.id])
        self.assertEqual(resp.status_code, 200, resp.text)
        matches = [item for item in resp.json() if item["id"] == playlist_id]
        self.assertEqual(len(matches), 1)
        return matches[0]

    def _detail(self, viewer: User, playlist_id: int) -> dict:
        resp = self.client.get(f"/api/playlists/{playlist_id}", headers=self.headers[viewer.id])
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def test_blend_creation_marks_blend_with_owner_then_partner(self) -> None:
        playlist = self._create_blend()
        expected = [self._ref(self.alice), self._ref(self.bob)]
        self.assertTrue(playlist["is_blend"])
        self.assertEqual(playlist["blend_members"], expected)
        self.assertIsNone(playlist["blend_members"][1]["avatar_url"])

        with self.SessionFactory() as db:
            stored = db.get(Playlist, playlist["id"])
            self.assertIsNotNone(stored)
            self.assertTrue(stored.is_blend)

        # Same order for both members and on every read path.
        for viewer in (self.alice, self.bob):
            summary = self._summary(viewer, playlist["id"])
            self.assertTrue(summary["is_blend"])
            self.assertEqual(summary["blend_members"], expected)
            detail = self._detail(viewer, playlist["id"])
            self.assertTrue(detail["is_blend"])
            self.assertEqual(detail["blend_members"], expected)

    def test_partner_is_the_recorded_partner(self) -> None:
        playlist = self._create_blend()
        with self.SessionFactory() as db:
            bob_row = db.scalar(
                select(PlaylistCollaborator).where(
                    PlaylistCollaborator.playlist_id == playlist["id"],
                    PlaylistCollaborator.user_id == self.bob.id,
                )
            )
            assert bob_row is not None
            # Carol joins after Bob, so Bob stays the blend partner.
            db.add(
                PlaylistCollaborator(
                    playlist_id=playlist["id"],
                    user_id=self.carol.id,
                    role="editor",
                    joined_at=bob_row.joined_at + timedelta(minutes=5),
                )
            )
            db.commit()
        expected = [self._ref(self.alice), self._ref(self.bob)]
        self.assertEqual(self._summary(self.alice, playlist["id"])["blend_members"], expected)
        self.assertEqual(self._detail(self.alice, playlist["id"])["blend_members"], expected)

    def test_later_collaborator_never_replaces_a_partner_who_left(self) -> None:
        playlist = self._create_blend()
        with self.SessionFactory() as db:
            db.add(
                PlaylistCollaborator(
                    playlist_id=playlist["id"],
                    user_id=self.carol.id,
                    role="editor",
                    joined_at=datetime.now(timezone.utc) + timedelta(minutes=5),
                )
            )
            db.commit()
        resp = self.client.post(
            f"/api/playlists/{playlist['id']}/leave", headers=self.headers[self.bob.id]
        )
        self.assertEqual(resp.status_code, 204, resp.text)
        only_owner = [self._ref(self.alice)]
        self.assertEqual(self._summary(self.alice, playlist["id"])["blend_members"], only_owner)
        self.assertEqual(self._detail(self.alice, playlist["id"])["blend_members"], only_owner)

        # Bob rejoins after Carol: he is the recorded partner again.
        with self.SessionFactory() as db:
            db.add(
                PlaylistCollaborator(
                    playlist_id=playlist["id"],
                    user_id=self.bob.id,
                    role="editor",
                    joined_at=datetime.now(timezone.utc) + timedelta(minutes=10),
                )
            )
            db.commit()
        expected = [self._ref(self.alice), self._ref(self.bob)]
        self.assertEqual(self._summary(self.alice, playlist["id"])["blend_members"], expected)
        self.assertEqual(self._detail(self.alice, playlist["id"])["blend_members"], expected)

    def test_invitation_to_a_blend_carries_blend_members(self) -> None:
        playlist = self._create_blend()
        resp = self.client.post(
            f"/api/playlists/{playlist['id']}/invitations",
            json={"user_id": self.carol.id},
            headers=self.headers[self.alice.id],
        )
        self.assertIn(resp.status_code, (200, 201), resp.text)
        incoming = self.client.get(
            "/api/playlists/invitations", headers=self.headers[self.carol.id]
        )
        self.assertEqual(incoming.status_code, 200, incoming.text)
        [invitation] = incoming.json()
        self.assertTrue(invitation["playlist"]["is_blend"])
        self.assertEqual(
            invitation["playlist"]["blend_members"],
            [self._ref(self.alice), self._ref(self.bob)],
        )

    def test_partner_left_leaves_only_owner(self) -> None:
        playlist = self._create_blend()
        resp = self.client.post(
            f"/api/playlists/{playlist['id']}/leave", headers=self.headers[self.bob.id]
        )
        self.assertEqual(resp.status_code, 204, resp.text)
        summary = self._summary(self.alice, playlist["id"])
        self.assertTrue(summary["is_blend"])
        self.assertEqual(summary["blend_members"], [self._ref(self.alice)])
        detail = self._detail(self.alice, playlist["id"])
        self.assertTrue(detail["is_blend"])
        self.assertEqual(detail["blend_members"], [self._ref(self.alice)])

    def test_regular_playlists_are_not_blends(self) -> None:
        created = self.client.post(
            "/api/playlists",
            json={"name": "Blend: Fake × Name", "is_collaborative": True},
            headers=self.headers[self.alice.id],
        )
        self.assertEqual(created.status_code, 201, created.text)
        body = created.json()
        self.assertFalse(body["is_blend"])
        self.assertEqual(body["blend_members"], [])
        # A collaborator on a regular collaborative playlist is not a blend member.
        with self.SessionFactory() as db:
            db.add(
                PlaylistCollaborator(
                    playlist_id=body["id"],
                    user_id=self.bob.id,
                    role="editor",
                    joined_at=datetime.now(timezone.utc),
                )
            )
            db.commit()
        summary = self._summary(self.alice, body["id"])
        self.assertFalse(summary["is_blend"])
        self.assertEqual(summary["blend_members"], [])
        detail = self._detail(self.alice, body["id"])
        self.assertFalse(detail["is_blend"])
        self.assertEqual(detail["blend_members"], [])

    def test_list_loads_blend_partners_without_per_playlist_queries(self) -> None:
        def count_summary_queries() -> int:
            statements: list[str] = []

            def record(conn, cursor, statement, parameters, context, executemany):
                statements.append(statement)

            with self.SessionFactory() as db:
                rows = list(db.scalars(select(Playlist)).all())
                event.listen(self.engine, "before_cursor_execute", record)
                try:
                    playlists_router.build_playlist_summaries(db, rows, viewer=self.alice)
                finally:
                    event.remove(self.engine, "before_cursor_execute", record)
            return len(statements)

        self._create_blend()
        one_blend = count_summary_queries()
        self._create_blend()
        self._create_blend()
        self.assertEqual(count_summary_queries(), one_blend)

    def test_blend_with_missing_owner_fails_loudly(self) -> None:
        with self.SessionFactory() as db:
            orphan = Playlist(user_id=9999, name="Blend: Ghost × Bob", is_collaborative=True, is_blend=True)
            db.add(orphan)
            db.commit()
            with self.assertRaisesRegex(RuntimeError, "missing owner user 9999"):
                playlists_router.build_playlist_summaries(db, [orphan], viewer=None)


class BlendMigrationTests(unittest.TestCase):
    def test_backfill_marks_only_legacy_blends(self) -> None:
        engine = create_engine("sqlite+pysqlite:///:memory:", future=True)
        try:
            with engine.begin() as conn:
                conn.exec_driver_sql(
                    "CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(320))"
                )
                conn.exec_driver_sql(
                    """
                    CREATE TABLE playlists (
                        id INTEGER PRIMARY KEY,
                        user_id INTEGER NOT NULL,
                        name VARCHAR(200) NOT NULL,
                        description TEXT,
                        cover_url VARCHAR(500),
                        is_public BOOLEAN NOT NULL DEFAULT 0,
                        is_collaborative BOOLEAN NOT NULL DEFAULT 0,
                        revision INTEGER NOT NULL DEFAULT 0,
                        created_at DATETIME
                    )
                    """
                )
                conn.exec_driver_sql(
                    """
                    CREATE TABLE playlist_collaborators (
                        id INTEGER PRIMARY KEY,
                        playlist_id INTEGER NOT NULL,
                        user_id INTEGER NOT NULL,
                        role VARCHAR(24) NOT NULL DEFAULT 'editor',
                        added_by_user_id INTEGER,
                        joined_at DATETIME NOT NULL
                    )
                    """
                )
                for user_id in (1, 2, 3):
                    conn.exec_driver_sql(
                        "INSERT INTO users (id, email) VALUES (?, ?)",
                        (user_id, f"u{user_id}@example.test"),
                    )
                rows = [
                    (10, "Blend: Alice × Bob", 1),  # legacy blend
                    (11, "Blend: Alice × Bob", 0),  # collaboration off, Bob still read-only member
                    (15, "Blend: Alice × Bob", 1),  # collaborative, partner already left
                    (16, "Blend: Alice × Bob", 0),  # collaboration off and nobody left: no evidence
                    (12, "Road Trip × Friends", 1),  # not a "Blend: " prefix
                    (13, "Blend: notes", 1),  # no " × " separator
                    (14, "blend: alice × bob", 1),  # different prefix case
                ]
                for playlist_id, name, collaborative in rows:
                    conn.exec_driver_sql(
                        "INSERT INTO playlists (id, user_id, name, is_collaborative) "
                        "VALUES (?, 1, ?, ?)",
                        (playlist_id, name, collaborative),
                    )
                collaborators = [
                    # Carol joined playlist 10 after Bob: Bob is the recorded partner.
                    (1, 10, 3, "2024-01-01 10:05:00"),
                    (2, 10, 2, "2024-01-01 10:00:00"),
                    (3, 11, 2, "2024-01-01 10:00:00"),
                    (4, 13, 2, "2024-01-01 10:00:00"),
                ]
                for row in collaborators:
                    conn.exec_driver_sql(
                        "INSERT INTO playlist_collaborators "
                        "(id, playlist_id, user_id, joined_at) VALUES (?, ?, ?, ?)",
                        row,
                    )

            _run_column_migrations(target_engine=engine)
            Base.metadata.create_all(engine)

            with Session(engine) as db:
                stored = {pl.id: pl for pl in db.scalars(select(Playlist)).all()}
                flags = {pid: pl.is_blend for pid, pl in stored.items()}
                partners = {pid: pl.blend_partner_user_id for pid, pl in stored.items()}
            self.assertEqual(
                flags,
                {10: True, 11: True, 15: True, 16: False, 12: False, 13: False, 14: False},
            )
            self.assertEqual(
                partners,
                {10: 2, 11: 2, 15: None, 16: None, 12: None, 13: None, 14: None},
            )

            # The backfill runs only when the column is added: an owner who later
            # renames a non-blend into the blend shape is not re-flagged.
            with engine.begin() as conn:
                conn.exec_driver_sql("UPDATE playlists SET name = 'Blend: X × Y' WHERE id = 12")
            _run_column_migrations(target_engine=engine)
            with Session(engine) as db:
                renamed = db.get(Playlist, 12)
                assert renamed is not None
                self.assertFalse(renamed.is_blend)
        finally:
            engine.dispose()

    def test_is_blend_column_ddl_is_portable(self) -> None:
        column = Playlist.__table__.c.is_blend
        sqlite_ddl = str(CreateColumn(column).compile(dialect=sqlite.dialect()))
        postgres_ddl = str(CreateColumn(column).compile(dialect=postgresql.dialect()))
        for ddl in (sqlite_ddl, postgres_ddl):
            self.assertIn("is_blend BOOLEAN", ddl)
            self.assertIn("NOT NULL", ddl)
        self.assertIn("DEFAULT false", postgres_ddl)
        self.assertIn(("playlists", "is_blend"), _PORTABLE_COLUMN_BACKFILLS)

    def test_blend_partner_column_ddl_is_portable(self) -> None:
        column = Playlist.__table__.c.blend_partner_user_id
        for dialect in (sqlite.dialect(), postgresql.dialect()):
            ddl = str(CreateColumn(column).compile(dialect=dialect))
            self.assertIn("blend_partner_user_id INTEGER", ddl)
            self.assertNotIn("NOT NULL", ddl)

    def test_backfills_survive_pyformat_drivers(self) -> None:
        # ``exec_driver_sql`` passes the SQL to psycopg (pyformat) unescaped, so a
        # bare ``%`` would be parsed as a placeholder and abort startup.
        for key, sql in _PORTABLE_COLUMN_BACKFILLS.items():
            self.assertNotIn("%", sql, f"backfill {key} contains a pyformat placeholder")


if __name__ == "__main__":
    unittest.main()
