import asyncio
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db.models import Playlist, PlaylistTrack, User
from app.db.playlist_ids import migrate_playlist_ids
from app.db.session import Base
from app.routers import playlists
from app.schemas.playlist import (
    PlaylistEntriesRemove,
    PlaylistEntryReorder,
    PlaylistReorder,
    PlaylistUpdate,
)
from app.services import playlist_bus


class PlaylistIdentityMigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        self.addCleanup(self.engine.dispose)
        with self.engine.begin() as conn:
            conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            conn.exec_driver_sql("CREATE TABLE playlists (id INTEGER PRIMARY KEY, title TEXT)")
            conn.exec_driver_sql(
                "CREATE TABLE playlist_tracks (id INTEGER NOT NULL, "
                "playlist_id INTEGER REFERENCES playlists(id) ON DELETE CASCADE, "
                "title TEXT, PRIMARY KEY (id))"
            )
            conn.exec_driver_sql("CREATE INDEX ix_entry_title ON playlist_tracks(title)")
            conn.exec_driver_sql("INSERT INTO playlists VALUES (9, 'Saved')")
            conn.exec_driver_sql("INSERT INTO playlist_tracks VALUES (21, 9, 'First')")
            conn.exec_driver_sql(
                "CREATE TRIGGER mark_playlist AFTER INSERT ON playlist_tracks BEGIN "
                "UPDATE playlists SET title = 'Updated' WHERE id = NEW.playlist_id; END"
            )

    def test_existing_rows_dependencies_and_high_water_marks_survive_restarts(self) -> None:
        migrate_playlist_ids(self.engine)
        with self.engine.begin() as conn:
            self.assertEqual(conn.exec_driver_sql("PRAGMA foreign_keys").scalar(), 1)
            self.assertEqual(conn.exec_driver_sql("SELECT * FROM playlists").one(), (9, "Saved"))
            self.assertEqual(conn.exec_driver_sql("SELECT * FROM playlist_tracks").one(), (21, 9, "First"))
            self.assertEqual(conn.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='playlist_tracks'"
            ).scalar_one(), "ix_entry_title")
            conn.exec_driver_sql("DELETE FROM playlists")
            self.assertEqual(conn.exec_driver_sql("SELECT count(*) FROM playlist_tracks").scalar(), 0)
        migrate_playlist_ids(self.engine)
        with self.engine.begin() as conn:
            pid = conn.exec_driver_sql("INSERT INTO playlists (title) VALUES ('Second')").lastrowid
            eid = conn.exec_driver_sql(
                "INSERT INTO playlist_tracks (playlist_id, title) VALUES (?, 'Next')", (pid,)
            ).lastrowid
            self.assertGreater(pid, 9)
            self.assertGreater(eid, 21)
            self.assertEqual(conn.exec_driver_sql("SELECT title FROM playlists").scalar(), "Updated")

    def test_rebuild_failure_rolls_back_both_tables_and_restores_foreign_keys(self) -> None:
        from app.db import playlist_ids

        def fail_after_swap(conn, name):
            rebuild(conn, name)
            raise RuntimeError("Injected migration failure")

        rebuild = playlist_ids._rebuild
        with (
            patch.object(playlist_ids, "_rebuild", fail_after_swap),
            self.assertRaisesRegex(RuntimeError, "Injected migration failure"),
        ):
            migrate_playlist_ids(self.engine)
        with self.engine.connect() as conn:
            self.assertEqual(conn.exec_driver_sql("PRAGMA foreign_keys").scalar(), 1)
            self.assertEqual(conn.exec_driver_sql("PRAGMA legacy_alter_table").scalar(), 0)
            self.assertCountEqual(playlist_ids._legacy_tables(conn), ["playlist_tracks", "playlists"])
            self.assertEqual(conn.exec_driver_sql("SELECT * FROM playlist_tracks").one(), (21, 9, "First"))
        migrate_playlist_ids(self.engine)


class PlaylistStableEntryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:", future=True)
        with self.engine.connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.owner = User(
            email="owner@example.test",
            password_hash="unused",
            display_name="Owner",
            is_approved=True,
        )
        self.db.add(self.owner)
        self.db.flush()
        self.playlist = Playlist(user_id=self.owner.id, name="Duplicates")
        self.other_playlist = Playlist(user_id=self.owner.id, name="Other")
        self.db.add_all([self.playlist, self.other_playlist])
        self.db.flush()
        self.first = self.add_track(self.playlist.id, "42", "First", 0)
        self.second = self.add_track(self.playlist.id, "42", "Second", 1)
        self.third = self.add_track(self.playlist.id, "77", "Third", 2)
        self.foreign = self.add_track(self.other_playlist.id, "42", "Foreign", 0)
        self.db.commit()

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def add_track(
        self,
        playlist_id: int,
        deezer_id: str,
        title: str,
        position: int,
    ) -> PlaylistTrack:
        track = PlaylistTrack(
            playlist_id=playlist_id,
            deezer_id=deezer_id,
            title=title,
            artist="Artist",
            position=position,
        )
        self.db.add(track)
        self.db.flush()
        return track

    def ordered_rows(self) -> list[PlaylistTrack]:
        return list(
            self.db.scalars(
                select(PlaylistTrack)
                .where(PlaylistTrack.playlist_id == self.playlist.id)
                .order_by(PlaylistTrack.position, PlaylistTrack.id)
            )
        )

    def test_detail_exposes_stable_ids_for_duplicate_occurrences(self) -> None:
        detail = playlists.get_playlist(
            playlist_id=self.playlist.id,
            user=self.owner,
            db=self.db,
        )

        self.assertEqual([track.id for track in detail.tracks], ["42", "42", "77"])
        self.assertEqual(
            [track.playlist_entry_id for track in detail.tracks],
            [self.first.id, self.second.id, self.third.id],
        )

    def test_reorder_uses_complete_entry_snapshot_without_collapsing_duplicates(self) -> None:
        response = playlists.reorder_playlist_entries(
            playlist_id=self.playlist.id,
            body=PlaylistEntryReorder(
                entry_ids=[self.second.id, self.third.id, self.first.id],
            ),
            user=self.owner,
            db=self.db,
        )

        self.assertEqual(response.status_code, 204)
        self.db.expire_all()
        self.assertEqual(
            [(row.id, row.deezer_id, row.position) for row in self.ordered_rows()],
            [
                (self.second.id, "42", 0),
                (self.third.id, "77", 1),
                (self.first.id, "42", 2),
            ],
        )

    def test_stale_or_cross_playlist_reorder_fails_atomically(self) -> None:
        before = [(row.id, row.position) for row in self.ordered_rows()]
        with self.assertRaises(HTTPException) as raised:
            playlists.reorder_playlist_entries(
                playlist_id=self.playlist.id,
                body=PlaylistEntryReorder(
                    entry_ids=[self.first.id, self.second.id, self.foreign.id],
                ),
                user=self.owner,
                db=self.db,
            )

        self.assertEqual(raised.exception.status_code, 409)
        self.assertEqual([(row.id, row.position) for row in self.ordered_rows()], before)

    def test_remove_deletes_one_duplicate_and_normalizes_positions(self) -> None:
        response = playlists.remove_playlist_entry(
            playlist_id=self.playlist.id,
            entry_id=self.second.id,
            user=self.owner,
            db=self.db,
        )

        self.assertEqual(response.status_code, 204)
        self.db.expire_all()
        self.assertEqual(
            [(row.id, row.deezer_id, row.position) for row in self.ordered_rows()],
            [(self.first.id, "42", 0), (self.third.id, "77", 1)],
        )
        self.assertIsNotNone(self.db.get(PlaylistTrack, self.foreign.id))

    def test_remove_rejects_an_entry_from_another_playlist(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            playlists.remove_playlist_entry(
                playlist_id=self.playlist.id,
                entry_id=self.foreign.id,
                user=self.owner,
                db=self.db,
            )
        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(len(self.ordered_rows()), 3)

    def test_replacing_the_latest_entry_invalidates_stale_remove_and_reorder(self) -> None:
        pid = self.other_playlist.id
        stale = self.foreign.id
        playlists.remove_playlist_entry(pid, stale, user=self.owner, db=self.db)
        replacement = self.add_track(pid, "100", "Replacement", 0)
        self.db.commit()
        self.assertNotEqual(replacement.id, stale)
        with self.assertRaises(HTTPException) as deletion:
            playlists.remove_playlist_entry(pid, stale, user=self.owner, db=self.db)
        self.assertEqual(deletion.exception.status_code, 404)
        with self.assertRaises(HTTPException) as reorder:
            playlists.reorder_playlist_entries(
                pid, PlaylistEntryReorder(entry_ids=[stale]), user=self.owner, db=self.db
            )
        self.assertEqual(reorder.exception.status_code, 409)
        self.assertEqual([track.deezer_id for track in self.other_playlist.tracks], ["100"])

    def test_snapshot_edits_reject_a_changed_revision_even_with_same_entries(self) -> None:
        pid = self.playlist.id
        ids = [row.id for row in self.ordered_rows()]
        playlists.reorder_playlist_entries(
            pid, PlaylistEntryReorder(entry_ids=ids[::-1]), user=self.owner, db=self.db,
            expected_revision=0,
        )
        for action, args in (
            (playlists.remove_playlist_entry, ids[0]),
            (playlists.remove_playlist_entries, PlaylistEntriesRemove(entry_ids=ids[:2])),
            (playlists.reorder_playlist_entries, PlaylistEntryReorder(entry_ids=ids)),
        ):
            with self.subTest(action=action.__name__), self.assertRaises(HTTPException) as conflict:
                action(pid, args, user=self.owner, db=self.db, expected_revision=0)
            self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual([row.id for row in self.ordered_rows()], ids[::-1])
        self.assertEqual(self.playlist.revision, 1)

    def test_stale_session_cannot_apply_a_pending_delete_during_a_concurrent_edit(self) -> None:
        pid = self.playlist.id
        previous = self.playlist.revision
        ids = [row.id for row in self.ordered_rows()]
        with Session(self.engine) as other:
            playlists.update_playlist(
                pid, PlaylistUpdate(name="New name"), user=other.get(User, self.owner.id), db=other
            )
        self.assertEqual(self.playlist.revision, previous)
        with self.assertRaises(HTTPException) as conflict:
            playlists.remove_playlist_entry(
                pid, ids[0], user=self.owner, db=self.db, expected_revision=previous
            )
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual([row.id for row in self.ordered_rows()], ids)
        self.assertEqual(self.playlist.name, "New name")

    def test_overlapping_metadata_writers_publish_distinct_revisions(self) -> None:
        pid = self.playlist.id
        owner_id = self.owner.id

        async def edit() -> None:
            subscription = playlist_bus.subscribe(pid)
            try:
                with Session(self.engine) as first, Session(self.engine) as second:
                    # Keep both ORM snapshots alive while the first commit completes.
                    left, right = first.get(Playlist, pid), second.get(Playlist, pid)
                    self.assertEqual((left.revision, right.revision), (0, 0))
                    for db, body, expected in (
                        (first, PlaylistUpdate(name="Renamed"), 1),
                        (second, PlaylistUpdate(description="Description"), 2),
                    ):
                        playlists.update_playlist(pid, body, user=db.get(User, owner_id), db=db)
                        event = await asyncio.wait_for(subscription.queue.get(), timeout=1)
                        self.assertEqual(event.revision, expected)
            finally:
                playlist_bus.unsubscribe(pid, subscription)

        asyncio.run(edit())
        self.db.refresh(self.playlist)
        self.assertEqual(self.playlist.revision, 2)
        self.assertEqual(self.playlist.name, "Renamed")
        self.assertEqual(self.playlist.description, "Description")

    def test_legacy_deezer_contract_remains_available(self) -> None:
        response = playlists.reorder_tracks(
            playlist_id=self.playlist.id,
            body=PlaylistReorder(deezer_ids=["77", "42"]),
            user=self.owner,
            db=self.db,
        )
        self.assertEqual(response.status_code, 204)

        response = playlists.remove_track(
            playlist_id=self.playlist.id,
            deezer_id="42",
            user=self.owner,
            db=self.db,
        )
        self.assertEqual(response.status_code, 204)
        self.assertEqual([row.deezer_id for row in self.ordered_rows()], ["77"])


if __name__ == "__main__":
    unittest.main()
