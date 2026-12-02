"""Full listening history: keyset pagination, search, single and range deletion."""
from __future__ import annotations

import base64
import unittest
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import Play, User
from app.db.session import Base, get_db
from app.main import app

BASE = datetime(2026, 11, 30, 20, 0, 0)  # naive UTC, as stored


class ListeningHistoryTests(unittest.TestCase):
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
        user: User | None = None,
        title: str = "Song",
        artist: str = "Artist",
        album: str = "Album",
        deezer_id: str = "1",
        duration_sec: int = 200,
    ) -> Play:
        play = Play(
            user_id=(user or self.me).id,
            deezer_id=deezer_id,
            title=title,
            artist=artist,
            artist_id="9",
            album=album,
            album_id="7",
            cover_url="https://cdn.example/cover.jpg",
            duration_sec=duration_sec,
            played_at=played_at,
        )
        self.db.add(play)
        self.db.commit()
        return play

    def _count(self, user: User | None = None) -> int:
        return self.db.scalar(
            select(func.count()).select_from(Play).where(Play.user_id == (user or self.me).id)
        )

    def _history(self, **params) -> dict:
        res = self.client.get("/api/me/history", params=params, headers=self._headers())
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_requires_auth(self) -> None:
        self.assertEqual(self.client.get("/api/me/history").status_code, 401)
        self.assertEqual(self.client.delete("/api/me/history/1").status_code, 401)

    def test_pages_cover_every_play_exactly_once_even_with_equal_timestamps(self) -> None:
        expected: list[int] = []
        # 7 plays share the exact same played_at, spread across page borders.
        for i in range(7):
            expected.append(self._play(BASE, deezer_id=str(i)).id)
        for i in range(5):
            expected.append(self._play(BASE - timedelta(minutes=i + 1), deezer_id=f"o{i}").id)
        self._play(BASE, user=self.other)  # must never leak

        seen: list[int] = []
        cursor = None
        pages = 0
        while True:
            params = {"limit": 3}
            if cursor is not None:
                params["cursor"] = cursor
            body = self._history(**params)
            pages += 1
            self.assertLessEqual(len(body["items"]), 3)
            seen.extend(item["play_id"] for item in body["items"])
            cursor = body["next_cursor"]
            if cursor is None:
                break
            self.assertLess(pages, 10, "pagination did not terminate")

        self.assertEqual(len(seen), len(set(seen)), "duplicate plays across pages")
        self.assertEqual(set(seen), set(expected), "plays missing across pages")
        # Newest first, ties broken by id desc.
        same_time = [pid for pid in seen[:7]]
        self.assertEqual(same_time, sorted(same_time, reverse=True))
        self.assertEqual(pages, 4)

    def test_entry_shape_is_utc_and_clamps_legacy_duration(self) -> None:
        play = self._play(BASE, duration_sec=-5)
        body = self._history()
        self.assertIsNone(body["next_cursor"])
        item = body["items"][0]
        self.assertEqual(item["play_id"], play.id)
        self.assertEqual(item["id"], "1")
        self.assertEqual(item["duration_sec"], 0)
        self.assertEqual(item["cover"], "https://cdn.example/cover.jpg")
        played_at = datetime.fromisoformat(item["played_at"].replace("Z", "+00:00"))
        self.assertEqual(played_at, BASE.replace(tzinfo=timezone.utc))

    def test_invalid_cursor_is_422_not_an_empty_page(self) -> None:
        self._play(BASE)
        bad_cursors = [
            "###",
            base64.urlsafe_b64encode(b"no-separator").decode(),
            base64.urlsafe_b64encode(b"2026-11-30T20:00:00+00:00|abc").decode(),
            base64.urlsafe_b64encode(b"not-a-date|5").decode(),
            base64.urlsafe_b64encode(b"2026-11-30T20:00:00|5").decode(),
            base64.urlsafe_b64encode(b"2026-11-30T20:00:00+00:00|0").decode(),
        ]
        for cursor in bad_cursors:
            with self.subTest(cursor=cursor):
                res = self.client.get(
                    "/api/me/history", params={"cursor": cursor}, headers=self._headers()
                )
                self.assertEqual(res.status_code, 422, res.text)
                self.assertIn("Cursor", res.json()["detail"])

    def test_limit_bounds(self) -> None:
        for limit in (0, 101):
            res = self.client.get(
                "/api/me/history", params={"limit": limit}, headers=self._headers()
            )
            self.assertEqual(res.status_code, 422)

    def test_search_matches_title_artist_album_case_insensitively(self) -> None:
        self._play(BASE, title="Bohemian Rhapsody", artist="Queen", album="Night at the Opera")
        self._play(BASE - timedelta(minutes=1), title="Baby Shark", artist="Pinkfong", album="Kids")
        self._play(BASE - timedelta(minutes=2), title="Other", artist="X", album="Opera Hits")
        self._play(BASE, user=self.other, title="Opera", artist="Queen", album="Opera")

        self.assertEqual(
            [i["title"] for i in self._history(q="QUEEN")["items"]], ["Bohemian Rhapsody"]
        )
        self.assertEqual(
            [i["title"] for i in self._history(q="opera")["items"]],
            ["Bohemian Rhapsody", "Other"],
        )
        self.assertEqual([i["title"] for i in self._history(q="shark")["items"]], ["Baby Shark"])
        # LIKE wildcards are literal text, not patterns.
        self.assertEqual(self._history(q="%")["items"], [])

    def test_search_folds_umlauts_and_non_ascii_case(self) -> None:
        # SQLite's own lower()/LIKE fold only ASCII; the search must not.
        self._play(BASE, title="Schrei nach Liebe", artist="Die Ärzte", album="Die Bestie in Menschengestalt")
        self._play(BASE - timedelta(minutes=1), title="ÜBER DEN WOLKEN", artist="Reinhard Mey")
        self._play(BASE - timedelta(minutes=2), title="Straße", artist="Someone")
        self._play(BASE - timedelta(minutes=3), title="Unrelated", artist="Aerzte Cover Band")

        def titles(q: str) -> list[str]:
            return [i["title"] for i in self._history(q=q)["items"]]

        # Upper-case umlaut in the stored value, either case in the query.
        self.assertEqual(titles("Ärzte"), ["Schrei nach Liebe"])
        self.assertEqual(titles("ärzte"), ["Schrei nach Liebe"])
        self.assertEqual(titles("ÄRZTE"), ["Schrei nach Liebe"])
        # Upper-case umlaut stored in the title, lower-case umlaut queried.
        self.assertEqual(titles("über den"), ["ÜBER DEN WOLKEN"])
        self.assertEqual(titles("Über Den"), ["ÜBER DEN WOLKEN"])
        # Full Unicode casefold: ß folds to ss.
        self.assertEqual(titles("STRASSE"), ["Straße"])
        self.assertEqual(titles("straße"), ["Straße"])
        # Umlauts are not transliterated: "ä" never matches "ae".
        self.assertEqual(titles("aerzte"), ["Unrelated"])
        # Wildcards stay literal next to non-ASCII text.
        self.assertEqual(titles("Ä_zte"), [])

    def test_search_paginates_with_cursor(self) -> None:
        for i in range(4):
            self._play(BASE - timedelta(minutes=i), title=f"Match {i}")
            self._play(BASE - timedelta(minutes=i, seconds=30), title=f"Skip {i}")
        first = self._history(q="match", limit=2)
        second = self._history(q="match", limit=2, cursor=first["next_cursor"])
        titles = [i["title"] for i in first["items"] + second["items"]]
        self.assertEqual(titles, ["Match 0", "Match 1", "Match 2", "Match 3"])
        self.assertIsNone(second["next_cursor"])

    def test_delete_single_entry_and_isolation(self) -> None:
        mine = self._play(BASE).id
        theirs = self._play(BASE, user=self.other).id

        res = self.client.delete(f"/api/me/history/{theirs}", headers=self._headers())
        self.assertEqual(res.status_code, 404)
        self.assertEqual(self._count(self.other), 1)

        res = self.client.delete(f"/api/me/history/{mine}", headers=self._headers())
        self.assertEqual(res.status_code, 204)
        self.assertEqual(self._count(), 0)

        res = self.client.delete(f"/api/me/history/{mine}", headers=self._headers())
        self.assertEqual(res.status_code, 404)

    def test_delete_range_is_half_open_and_own_only(self) -> None:
        inside_a = self._play(BASE - timedelta(minutes=30)).id
        inside_b = self._play(BASE - timedelta(hours=1)).id  # == since, inclusive
        self._play(BASE)  # == until, exclusive
        self._play(BASE - timedelta(hours=2))
        self._play(BASE - timedelta(minutes=30), user=self.other)

        res = self.client.delete(
            "/api/me/history",
            params={
                "since": (BASE - timedelta(hours=1)).isoformat() + "Z",
                "until": BASE.isoformat() + "+00:00",
            },
            headers=self._headers(),
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"deleted": 2})
        remaining = {i["play_id"] for i in self._history()["items"]}
        self.assertNotIn(inside_a, remaining)
        self.assertNotIn(inside_b, remaining)
        self.assertEqual(len(remaining), 2)
        self.assertEqual(self._count(self.other), 1)

    def test_delete_range_honours_offsets(self) -> None:
        self._play(BASE)  # 20:00 UTC == 21:00 +01:00
        res = self.client.delete(
            "/api/me/history",
            params={"since": "2026-11-30T20:30:00+01:00", "until": "2026-11-30T21:30:00+01:00"},
            headers=self._headers(),
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"deleted": 1})

    def test_delete_range_validation(self) -> None:
        self._play(BASE)
        cases = [
            {},
            {"since": "2026-11-30T19:00:00Z"},
            {"until": "2026-11-30T21:00:00Z"},
            {"since": "2026-11-30T21:00:00Z", "until": "2026-11-30T21:00:00Z"},
            {"since": "2026-11-30T22:00:00Z", "until": "2026-11-30T21:00:00Z"},
            {"since": "2026-11-30T19:00:00", "until": "2026-11-30T21:00:00Z"},
            {"since": "gestern", "until": "2026-11-30T21:00:00Z"},
        ]
        for params in cases:
            with self.subTest(params=params):
                res = self.client.delete(
                    "/api/me/history", params=params, headers=self._headers()
                )
                self.assertEqual(res.status_code, 422, res.text)
        self.assertEqual(self._count(), 1)

    def test_stats_stay_consistent_after_deletions(self) -> None:
        plays = [
            self._play(BASE - timedelta(minutes=i), deezer_id=str(i % 2), title=f"T{i % 2}").id
            for i in range(4)
        ]
        before = self.client.get("/api/me/stats", headers=self._headers()).json()
        self.assertEqual(before["total_plays"], 4)

        res = self.client.delete(f"/api/me/history/{plays[0]}", headers=self._headers())
        self.assertEqual(res.status_code, 204)
        after = self.client.get("/api/me/stats", headers=self._headers())
        self.assertEqual(after.status_code, 200, after.text)
        self.assertEqual(after.json()["total_plays"], 3)
        self.assertEqual(len(after.json()["recent"]), 3)
        self.assertNotIn("0", [t["key"] for t in after.json()["top_tracks"] if t["count"] > 1])

        res = self.client.delete(
            "/api/me/history",
            params={"since": "2000-01-01T00:00:00Z", "until": "2100-01-01T00:00:00Z"},
            headers=self._headers(),
        )
        self.assertEqual(res.json(), {"deleted": 3})
        empty = self.client.get("/api/me/stats", headers=self._headers())
        self.assertEqual(empty.status_code, 200, empty.text)
        self.assertEqual(empty.json()["total_plays"], 0)
        self.assertEqual(empty.json()["recent"], [])
        self.assertEqual(empty.json()["top_tracks"], [])


if __name__ == "__main__":
    unittest.main()
