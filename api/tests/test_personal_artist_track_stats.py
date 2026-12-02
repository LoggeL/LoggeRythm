"""„Du & {Künstler}": the caller's own artist and track listening stats."""
from __future__ import annotations

import json
import unittest
from datetime import datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import Play, User
from app.db.session import Base, get_db
from app.main import app

BASE = datetime(2026, 11, 30, 20, 0, 0)  # naive UTC, as stored


class PersonalArtistTrackStatsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            future=True,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.me = self._user("me@example.com", "Me")
        self.other = self._user("other@example.com", "Other")
        self.db.commit()

        SessionTesting = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

        def override_db():
            session = SessionTesting()
            try:
                yield session
            finally:
                session.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)  # no context manager: skip app startup

    def tearDown(self) -> None:
        app.dependency_overrides.pop(get_db, None)
        self.db.close()
        self.engine.dispose()

    def _user(self, email: str, name: str) -> User:
        user = User(email=email, password_hash="unused", display_name=name, is_approved=True)
        self.db.add(user)
        self.db.flush()
        return user

    def _headers(self, user: User | None = None) -> dict[str, str]:
        return {"Cookie": f"{SESSION_COOKIE}={create_token((user or self.me).id)}"}

    def _play(
        self,
        played_at: datetime,
        *,
        deezer_id: str = "100",
        artist_id: str = "9",
        user: User | None = None,
        title: str = "Song",
        artist: str = "Die Ärzte",
        duration_sec: int = 200,
        artists: list[dict] | None = None,
    ) -> Play:
        play = Play(
            user_id=(user or self.me).id,
            deezer_id=deezer_id,
            title=title,
            artist=artist,
            artist_id=artist_id,
            artists_json=json.dumps(artists or [{"id": artist_id, "name": artist}]),
            album="Album",
            album_id="7",
            cover_url="https://cdn.example/cover.jpg",
            duration_sec=duration_sec,
            played_at=played_at,
        )
        self.db.add(play)
        self.db.commit()
        return play

    def _artist(self, artist_id: str = "9", user: User | None = None) -> dict:
        res = self.client.get(f"/api/me/stats/artists/{artist_id}", headers=self._headers(user))
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def _track(self, deezer_id: str = "100", user: User | None = None) -> dict:
        res = self.client.get(f"/api/me/stats/tracks/{deezer_id}", headers=self._headers(user))
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    # ── auth and validation ─────────────────────────────────────────────

    def test_requires_auth(self) -> None:
        self.assertEqual(self.client.get("/api/me/stats/artists/9").status_code, 401)
        self.assertEqual(self.client.get("/api/me/stats/tracks/100").status_code, 401)

    def test_invalid_ids_are_rejected_with_422(self) -> None:
        for bad in ("abc", "0", "-1", "12a", "1" * 20, "%C3%A4"):
            with self.subTest(id=bad):
                self.assertEqual(
                    self.client.get(
                        f"/api/me/stats/artists/{bad}", headers=self._headers()
                    ).status_code,
                    422,
                )
                self.assertEqual(
                    self.client.get(
                        f"/api/me/stats/tracks/{bad}", headers=self._headers()
                    ).status_code,
                    422,
                )

    # ── zero state ──────────────────────────────────────────────────────

    def test_never_played_is_a_zero_state_not_an_error(self) -> None:
        self._play(BASE, user=self.other)  # someone else's plays never count
        self.assertEqual(
            self._artist(),
            {
                "artist_id": "9",
                "play_count": 0,
                "listening_sec": 0,
                "first_played_at": None,
                "last_played_at": None,
                "top_tracks": [],
            },
        )
        self.assertEqual(
            self._track(),
            {
                "deezer_id": "100",
                "play_count": 0,
                "first_played_at": None,
                "last_played_at": None,
            },
        )

    # ── counting ────────────────────────────────────────────────────────

    def test_counts_only_the_callers_plays(self) -> None:
        self._play(BASE - timedelta(days=3), duration_sec=180)
        self._play(BASE, duration_sec=200)
        for i in range(5):
            self._play(BASE + timedelta(minutes=i), user=self.other)

        body = self._artist()
        self.assertEqual(body["play_count"], 2)
        self.assertEqual(body["listening_sec"], 380)
        self.assertEqual(body["first_played_at"], "2026-11-27T20:00:00Z")
        self.assertEqual(body["last_played_at"], "2026-11-30T20:00:00Z")
        self.assertEqual(len(body["top_tracks"]), 1)
        self.assertEqual(body["top_tracks"][0]["play_count"], 2)

        track = self._track()
        self.assertEqual(track["play_count"], 2)
        self.assertEqual(track["first_played_at"], "2026-11-27T20:00:00Z")
        self.assertEqual(track["last_played_at"], "2026-11-30T20:00:00Z")

        self.assertEqual(self._artist(user=self.other)["play_count"], 5)

    def test_negative_legacy_durations_do_not_reduce_listening_time(self) -> None:
        self._play(BASE, duration_sec=-50)
        self._play(BASE + timedelta(minutes=5), duration_sec=100)
        self.assertEqual(self._artist()["listening_sec"], 100)

    def test_top_tracks_order_by_count_then_most_recent_play(self) -> None:
        # "a": 3 plays. "b" and "c": 2 plays each, "c" played more recently.
        for i in range(3):
            self._play(BASE - timedelta(days=10, minutes=i), deezer_id="1001")
        self._play(BASE - timedelta(days=5), deezer_id="1002")
        self._play(BASE - timedelta(days=4), deezer_id="1002")
        self._play(BASE - timedelta(days=6), deezer_id="1003")
        self._play(BASE - timedelta(days=1), deezer_id="1003")
        self._play(BASE - timedelta(days=2), deezer_id="1004")

        body = self._artist()
        self.assertEqual(body["play_count"], 8)
        self.assertEqual(
            [(t["track"]["id"], t["play_count"]) for t in body["top_tracks"]],
            [("1001", 3), ("1003", 2), ("1002", 2), ("1004", 1)],
        )

    def test_top_track_uses_the_most_recent_row_metadata(self) -> None:
        self._play(BASE - timedelta(days=2), title="Old Title")
        self._play(BASE, title="Schrei nach Liebe")
        track = self._artist()["top_tracks"][0]["track"]
        self.assertEqual(track["title"], "Schrei nach Liebe")
        self.assertEqual(track["artist"], "Die Ärzte")
        self.assertEqual(track["artist_id"], "9")
        self.assertEqual(track["cover"], "https://cdn.example/cover.jpg")
        self.assertEqual(track["duration_sec"], 200)

    def test_top_tracks_are_capped_at_ten(self) -> None:
        for i in range(12):
            self._play(BASE - timedelta(minutes=i), deezer_id=str(2000 + i))
        body = self._artist()
        self.assertEqual(body["play_count"], 12)
        self.assertEqual(len(body["top_tracks"]), 10)

    def test_artist_matching_uses_the_primary_artist_only(self) -> None:
        # Artist 5 is only featured on this play; the primary artist is 9.
        self._play(
            BASE,
            artist_id="9",
            artists=[{"id": "9", "name": "Die Ärzte"}, {"id": "5", "name": "Gast"}],
        )
        self._play(BASE + timedelta(minutes=1), deezer_id="300", artist_id="5", artist="Gast")

        self.assertEqual(self._artist("9")["play_count"], 1)
        featured = self._artist("5")
        self.assertEqual(featured["play_count"], 1)
        self.assertEqual([t["track"]["id"] for t in featured["top_tracks"]], ["300"])

    # ── deletion ────────────────────────────────────────────────────────

    def test_deleting_history_reduces_the_counts(self) -> None:
        first = self._play(BASE - timedelta(days=1))
        self._play(BASE)
        self.assertEqual(self._artist()["play_count"], 2)

        res = self.client.delete(f"/api/me/history/{first.id}", headers=self._headers())
        self.assertEqual(res.status_code, 204, res.text)
        artist = self._artist()
        self.assertEqual(artist["play_count"], 1)
        self.assertEqual(artist["first_played_at"], "2026-11-30T20:00:00Z")
        self.assertEqual(self._track()["play_count"], 1)

        res = self.client.delete(
            "/api/me/history",
            params={"since": "2026-11-30T00:00:00Z", "until": "2026-12-01T00:00:00Z"},
            headers=self._headers(),
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self._artist()["play_count"], 0)
        self.assertEqual(self._artist()["top_tracks"], [])
        self.assertEqual(self._track()["play_count"], 0)
        self.assertIsNone(self._track()["last_played_at"])


if __name__ == "__main__":
    unittest.main()
