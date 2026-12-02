import unittest

from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db.models import Playlist, PlaylistTrack, User
from app.db.session import Base
from app.routers import playlists
from app.schemas.track import Track


class PlaylistAddDuplicateCheckTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:", future=True)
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
        self.playlist = Playlist(user_id=self.owner.id, name="Mix")
        self.db.add(self.playlist)
        self.db.flush()
        self.by_id = self.add_entry("42", "Song", "Band", 200, "", 0)
        self.by_isrc = self.add_entry("77", "Single Edit", "Other", 180, "GBAAA0000001", 1)
        self.by_title = self.add_entry("90", "Nur Titel", "Künstlerin", 240, "", 2)
        self.db.commit()

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def add_entry(
        self, deezer_id: str, title: str, artist: str, duration: int, isrc: str, position: int
    ) -> PlaylistTrack:
        row = PlaylistTrack(
            playlist_id=self.playlist.id,
            deezer_id=deezer_id,
            title=title,
            artist=artist,
            duration_sec=duration,
            isrc=isrc,
            position=position,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def entry_ids(self) -> list[str]:
        return list(
            self.db.scalars(
                select(PlaylistTrack.deezer_id)
                .where(PlaylistTrack.playlist_id == self.playlist.id)
                .order_by(PlaylistTrack.position)
            )
        )

    def check(self, tracks: list[Track]):
        return playlists.check_add_duplicates(
            playlist_id=self.playlist.id, tracks=tracks, user=self.owner, db=self.db
        )

    def test_reports_id_isrc_and_title_matches_without_adding(self) -> None:
        result = self.check([
            Track(id="42", title="Song", artist="Band", duration_sec=200),
            Track(id="1001", title="Album Version", artist="Other", isrc="GB-AAA-00-00001"),
            Track(id="1002", title="Nur  Titel!", artist="Künstlerin", duration_sec=241),
            Track(id="1003", title="Brand new", artist="Band", duration_sec=200),
        ])

        self.assertEqual(result.checked, 4)
        self.assertEqual(result.duplicate_count, 3)
        self.assertEqual(
            [(d.track_id, d.entry_id, d.match) for d in result.duplicates],
            [
                ("42", self.by_id.id, "id"),
                ("1001", self.by_isrc.id, "recording"),
                ("1002", self.by_title.id, "recording"),
            ],
        )
        self.assertEqual(result.duplicates[1].title, "Single Edit")
        self.assertEqual(self.entry_ids(), ["42", "77", "90"])

    def test_distinct_isrcs_with_same_title_are_not_duplicates(self) -> None:
        self.add_entry("91", "Live", "Band", 300, "USAAA1111111", 3)
        self.db.commit()
        result = self.check([
            Track(id="2001", title="Live", artist="Band", duration_sec=300, isrc="USBBB2222222"),
        ])
        self.assertEqual(result.duplicate_count, 0)

    def test_empty_check_is_rejected(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            self.check([])
        self.assertEqual(raised.exception.status_code, 422)

    def test_bulk_add_skips_present_ids_unless_duplicates_are_allowed(self) -> None:
        tracks = [Track(id="42", title="Song", artist="Band"), Track(id="5", title="New")]

        skipped = playlists.add_tracks_bulk(
            playlist_id=self.playlist.id, tracks=tracks, user=self.owner, db=self.db
        )
        self.assertEqual(skipped, {"added": 1})
        self.assertEqual(self.entry_ids(), ["42", "77", "90", "5"])

        forced = playlists.add_tracks_bulk(
            playlist_id=self.playlist.id,
            tracks=tracks,
            allow_duplicates=True,
            user=self.owner,
            db=self.db,
        )
        self.assertEqual(forced, {"added": 2})
        self.assertEqual(self.entry_ids(), ["42", "77", "90", "5", "42", "5"])


if __name__ == "__main__":
    unittest.main()
