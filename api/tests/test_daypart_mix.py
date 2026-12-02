"""Tagesmix („Dein Freitagabend“): dayparts, seeds, composition and the endpoint."""
from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import HiddenRecommendation, Play, User
from app.db.session import Base, get_db
from app.main import app
from app.routers import home
from app.schemas.track import Track
from app.services import daypart_mix as dm
from app.services import deezer_client as dc
from app.services import deezer_discovery
from app.services.discovery import DiscoveryError, run_jobs

BERLIN = ZoneInfo("Europe/Berlin")


def _berlin(*args: int) -> datetime:
    return datetime(*args, tzinfo=BERLIN)


class DaypartSlotTests(unittest.TestCase):
    def test_boundaries(self) -> None:
        # 2026-12-04 is a Friday.
        cases = [
            ((2026, 12, 4, 4, 59), "night", 4, "weekday"),  # Thursday's night
            ((2026, 12, 4, 5, 0), "morning", 5, "weekday"),
            ((2026, 12, 4, 10, 59), "morning", 5, "weekday"),
            ((2026, 12, 4, 11, 0), "afternoon", 5, "weekday"),
            ((2026, 12, 4, 16, 59), "afternoon", 5, "weekday"),
            ((2026, 12, 4, 17, 0), "evening", 5, "weekday"),
            ((2026, 12, 4, 21, 59), "evening", 5, "weekday"),
            ((2026, 12, 4, 22, 0), "night", 5, "weekday"),
            ((2026, 12, 5, 9, 0), "morning", 6, "weekend"),
            ((2026, 12, 6, 23, 0), "night", 7, "weekend"),
        ]
        for parts, daypart, weekday, day_class in cases:
            with self.subTest(parts=parts):
                slot = dm.daypart_slot(_berlin(*parts), BERLIN)
                self.assertEqual(slot.daypart, daypart)
                self.assertEqual(slot.weekday, weekday)
                self.assertEqual(slot.day_class, day_class)

    def test_after_midnight_counts_as_previous_days_night(self) -> None:
        before = dm.daypart_slot(_berlin(2026, 12, 4, 23, 30), BERLIN)  # Friday 23:30
        after = dm.daypart_slot(_berlin(2026, 12, 5, 0, 30), BERLIN)  # Saturday 00:30
        self.assertEqual(before, after)
        self.assertEqual(after.weekday, 5)
        self.assertEqual(after.day_class, "weekday")
        self.assertEqual(dm.mix_title(after), "Deine Freitagnacht")
        self.assertEqual(after.valid_until, _berlin(2026, 12, 5, 5, 0))
        # Saturday 23:30 and Sunday 00:30 are the weekend's Saturday night.
        saturday = dm.daypart_slot(_berlin(2026, 12, 6, 0, 30), BERLIN)
        self.assertEqual((saturday.weekday, saturday.day_class), (6, "weekend"))

    def test_valid_until_is_the_end_of_the_daypart(self) -> None:
        slot = dm.daypart_slot(_berlin(2026, 12, 4, 18, 0), BERLIN)
        self.assertEqual(slot.valid_until.isoformat(), "2026-12-04T22:00:00+01:00")
        slot = dm.daypart_slot(_berlin(2026, 12, 4, 6, 0), BERLIN)
        self.assertEqual(slot.valid_until.isoformat(), "2026-12-04T11:00:00+01:00")

    def test_dst_spring_forward_and_fall_back_in_berlin(self) -> None:
        # 2026-03-29 02:00 CET → 03:00 CEST. 01:30 UTC = 03:30 CEST, Saturday's night.
        spring = dm.daypart_slot(datetime(2026, 3, 29, 1, 30, tzinfo=timezone.utc), BERLIN)
        self.assertEqual((spring.daypart, spring.weekday, spring.day_class), ("night", 6, "weekend"))
        self.assertEqual(spring.valid_until.isoformat(), "2026-03-29T05:00:00+02:00")
        # 04:30 UTC = 06:30 CEST: morning (in UTC it would still be night).
        morning = dm.daypart_slot(datetime(2026, 3, 29, 4, 30, tzinfo=timezone.utc), BERLIN)
        self.assertEqual((morning.daypart, morning.weekday), ("morning", 7))
        # 2026-10-25 03:00 CEST → 02:00 CET. 03:30 UTC = 04:30 CET, still night;
        # 04:30 UTC = 05:30 CET, Sunday morning.
        late = dm.daypart_slot(datetime(2026, 10, 25, 3, 30, tzinfo=timezone.utc), BERLIN)
        self.assertEqual((late.daypart, late.weekday), ("night", 6))
        self.assertEqual(late.valid_until.isoformat(), "2026-10-25T05:00:00+01:00")
        sunday = dm.daypart_slot(datetime(2026, 10, 25, 4, 30, tzinfo=timezone.utc), BERLIN)
        self.assertEqual((sunday.daypart, sunday.weekday), ("morning", 7))
        # Summer time: 16:30 UTC = 18:30 CEST, evening (UTC would say afternoon).
        summer = dm.daypart_slot(datetime(2026, 7, 3, 16, 30, tzinfo=timezone.utc), BERLIN)
        self.assertEqual(summer.daypart, "evening")

    def test_naive_datetimes_are_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "aware"):
            dm.daypart_slot(datetime(2026, 12, 4, 18, 0), BERLIN)


class TitleTests(unittest.TestCase):
    def test_title_grammar_for_every_daypart(self) -> None:
        self.assertEqual(dm.mix_title(dm.daypart_slot(_berlin(2026, 11, 30, 8, 0), BERLIN)), "Dein Montagmorgen")
        self.assertEqual(
            dm.mix_title(dm.daypart_slot(_berlin(2026, 12, 6, 15, 0), BERLIN)), "Dein Sonntagnachmittag"
        )
        self.assertEqual(dm.mix_title(dm.daypart_slot(_berlin(2026, 12, 4, 19, 0), BERLIN)), "Dein Freitagabend")
        self.assertEqual(dm.mix_title(dm.daypart_slot(_berlin(2026, 12, 5, 23, 0), BERLIN)), "Deine Samstagnacht")

    def test_subtitle_names_two_distinct_artists(self) -> None:
        self.assertEqual(dm.mix_subtitle(["A", "a", "B", "C"]), "Mit A, B und mehr")
        self.assertEqual(dm.mix_subtitle(["", "Solo"]), "Mit Solo und mehr")
        with self.assertRaisesRegex(ValueError, "seed artist"):
            dm.mix_subtitle(["", " "])

    def test_zone_parsing(self) -> None:
        self.assertEqual(dm.parse_zone("Europe/Berlin").key, "Europe/Berlin")
        for bad in (None, "", "Mars/Olympus", "../etc/passwd"):
            with self.subTest(bad=bad), self.assertRaises(dm.InvalidTimeZone):
                dm.parse_zone(bad)


class InterleaveTests(unittest.TestCase):
    def test_one_familiar_to_two_fresh(self) -> None:
        familiar = [Track(id=f"f{i}") for i in range(12)]
        fresh = [Track(id=f"n{i}") for i in range(18)]
        ids = [t.id for t in dm.interleave(familiar, fresh)]
        self.assertEqual(len(ids), 30)
        self.assertEqual(ids[:6], ["f0", "n0", "n1", "f1", "n2", "n3"])
        self.assertEqual(sum(1 for i in ids if i.startswith("f")), 12)

    def test_leftovers_follow_when_one_side_runs_out(self) -> None:
        familiar = [Track(id=f"f{i}") for i in range(4)]
        fresh = [Track(id="n0")]
        self.assertEqual([t.id for t in dm.interleave(familiar, fresh)], ["f0", "n0", "f1", "f2", "f3"])


def _fresh(track_id: str, artist_id: str = "900") -> dict:
    return {
        "id": track_id,
        "title": f"Fresh {track_id}",
        "artist": f"Fresh Artist {artist_id}",
        "artist_id": artist_id,
        "artists": [{"id": artist_id, "name": f"Fresh Artist {artist_id}"}],
        "album": "Fresh",
        "album_id": "1",
        "cover": f"https://img/fresh/{track_id}.jpg",
        "duration_sec": 200,
    }


# Friday 2026-12-04, 19:00 in Berlin (18:00 UTC): „Dein Freitagabend“.
FRIDAY_EVENING_UTC = datetime(2026, 12, 4, 18, 0, tzinfo=timezone.utc)


class DaypartMixEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        home._daypart_cache.cache.clear()
        deezer_discovery.clear_caches()
        self.addCleanup(deezer_discovery.clear_caches)
        self.addCleanup(home._daypart_cache.cache.clear)
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'daypart.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        with self.SessionFactory() as db:
            self.user = User(email="day@example.test", password_hash="x", display_name="D", is_approved=True)
            db.add(self.user)
            db.commit()
            db.refresh(self.user)

        def override_db():
            session = self.SessionFactory()
            try:
                yield session
            finally:
                session.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.headers = {"Cookie": f"sf_session={create_token(self.user.id)}"}
        now_patch = patch.object(home, "_daypart_now", return_value=FRIDAY_EVENING_UTC)
        now_patch.start()
        self.addCleanup(now_patch.stop)

    def tearDown(self) -> None:
        self.client.close()
        app.dependency_overrides.pop(get_db, None)
        self.engine.dispose()
        self.tmp.cleanup()

    def _play(self, track_id: str, played_utc: datetime, artist: str | None = None, artist_id: str = "") -> None:
        with self.SessionFactory() as db:
            db.add(Play(
                user_id=self.user.id,
                deezer_id=track_id,
                title=f"Song {track_id}",
                artist=artist or f"Artist {track_id}",
                artist_id=artist_id or f"a{track_id}",
                cover_url=f"https://img/{track_id}.jpg",
                duration_sec=180 + int(track_id) % 50,
                played_at=played_utc.replace(tzinfo=None),
            ))
            db.commit()

    def _weekday_evening(self, days_back: int, hour_utc: int = 18) -> datetime:
        """A Friday/Thursday/... evening play `days_back` days before the request (weekdays only)."""
        moment = FRIDAY_EVENING_UTC - timedelta(days=days_back)
        self.assertLess(moment.isoweekday(), 6)
        return moment.replace(hour=hour_utc)

    def _seed_evening_history(self, count: int = 14) -> None:
        # Track 1 most played, then descending; all on weekday evenings.
        for index in range(count):
            track_id = str(index + 1)
            plays = max(count - index, 1)
            for play in range(plays):
                self._play(track_id, self._weekday_evening(1 + (play % 4)), artist=f"Artist {track_id}")

    def test_missing_and_invalid_time_zone_is_400(self) -> None:
        missing = self.client.get("/api/home/daypart-mix", headers=self.headers)
        self.assertEqual(missing.status_code, 400)
        self.assertIn("'tz' is required", missing.json()["detail"])
        bad = self.client.get("/api/home/daypart-mix?tz=Mars/Olympus", headers=self.headers)
        self.assertEqual(bad.status_code, 400)
        self.assertIn("Mars/Olympus", bad.json()["detail"])

    def test_signed_out_is_401(self) -> None:
        self.assertEqual(self.client.get("/api/home/daypart-mix?tz=Europe/Berlin").status_code, 401)

    def test_too_little_history_is_explicitly_unavailable(self) -> None:
        for track_id in ("1", "2", "3", "4", "5"):
            self._play(track_id, self._weekday_evening(1))
        # Morning and weekend plays do not count for a weekday evening.
        self._play("6", self._weekday_evening(1, hour_utc=7))
        self._play("7", datetime(2026, 11, 28, 18, 0, tzinfo=timezone.utc))  # Saturday evening
        # Older than 56 days.
        self._play("8", datetime(2026, 10, 1, 18, 0, tzinfo=timezone.utc))
        with patch.object(deezer_discovery, "track_mix_pool") as pool:
            resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        pool.assert_not_called()
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertFalse(body["available"])
        self.assertEqual(body["reason"], "Zu wenig Hörverlauf für diese Tageszeit")
        self.assertEqual(body["tracks"], [])
        self.assertEqual(body["key"], "daypart")
        self.assertEqual(body["title"], "Dein Freitagabend")
        self.assertEqual(body["daypart"], "evening")

    def test_mix_composition_ratio_and_metadata(self) -> None:
        self._seed_evening_history(14)
        self._play("99", self._weekday_evening(2, hour_utc=7))  # a morning play: excluded from fresh
        fresh = [_fresh(str(500 + i)) for i in range(25)]
        with patch.object(deezer_discovery, "track_mix_pool", return_value=fresh) as pool:
            resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertTrue(body["available"])
        self.assertIsNone(body["reason"])
        self.assertEqual(body["key"], "daypart")
        self.assertEqual(body["title"], "Dein Freitagabend")
        self.assertEqual(body["subtitle"], "Mit Artist 1, Artist 2 und mehr")
        self.assertEqual(body["daypart"], "evening")
        self.assertEqual(body["weekday"], 5)
        self.assertEqual(body["day_class"], "weekday")
        self.assertEqual(body["valid_until"], "2026-12-04T22:00:00+01:00")
        seeds, kwargs = pool.call_args.args[0], pool.call_args.kwargs
        self.assertEqual(seeds, ["1", "2", "3"])
        self.assertEqual(kwargs["exclude"], {str(i) for i in range(1, 15)} | {"99"})
        ids = [t["id"] for t in body["tracks"]]
        self.assertEqual(len(ids), 30)
        familiar = [i for i in ids if int(i) < 100]
        self.assertEqual(familiar, [str(i) for i in range(1, 13)])
        self.assertEqual(ids[:6], ["1", "500", "501", "2", "502", "503"])
        self.assertEqual(body["cover"], "https://img/1.jpg")

    def test_hidden_tracks_and_artists_are_filtered_and_repeats_deduped(self) -> None:
        self._seed_evening_history(8)
        with self.SessionFactory() as db:
            db.add(HiddenRecommendation(user_id=self.user.id, kind="track", item_id="2", title="Song 2"))
            db.add(HiddenRecommendation(user_id=self.user.id, kind="artist", item_id="666", title="Hidden"))
            db.commit()
        fresh = [
            _fresh("700"),
            _fresh("701", artist_id="666"),  # hidden artist
            # Same recording as seed 1 under another id: dropped.
            {**_fresh("702"), "title": "Song 1", "artist": "Artist 1", "duration_sec": 181},
            _fresh("703"),
        ]
        with patch.object(deezer_discovery, "track_mix_pool", return_value=fresh) as pool:
            resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(pool.call_args.args[0], ["1", "3", "4"])
        ids = [t["id"] for t in resp.json()["tracks"]]
        self.assertNotIn("2", ids)
        self.assertNotIn("701", ids)
        self.assertNotIn("702", ids)
        self.assertEqual(ids[:4], ["1", "700", "703", "3"])

    def test_hiding_after_caching_still_filters(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]) as pool:
            first = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
            with self.SessionFactory() as db:
                db.add(HiddenRecommendation(user_id=self.user.id, kind="track", item_id="700", title="Fresh 700"))
                db.commit()
            second = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        self.assertEqual(pool.call_count, 1)  # served from the daypart cache
        self.assertIn("700", [t["id"] for t in first.json()["tracks"]])
        self.assertNotIn("700", [t["id"] for t in second.json()["tracks"]])

    def _get(self) -> dict:
        resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def _play_ids(self, track_id: str | None = None) -> list[int]:
        with self.SessionFactory() as db:
            query = db.query(Play.id).filter(Play.user_id == self.user.id)
            if track_id is not None:
                query = query.filter(Play.deezer_id == track_id)
            return [row.id for row in query.order_by(Play.id)]

    def test_deleting_history_entries_recomposes_the_cached_mix(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]) as pool:
            first = self._get()
            self.assertEqual(pool.call_args.args[0], ["1", "2", "3"])
            for play_id in self._play_ids("1"):
                resp = self.client.delete(f"/api/me/history/{play_id}", headers=self.headers)
                self.assertEqual(resp.status_code, 204, resp.text)
            second = self._get()
        self.assertEqual(pool.call_count, 2)
        self.assertEqual(pool.call_args.args[0], ["2", "3", "4"])
        self.assertIn("1", [t["id"] for t in first["tracks"]])
        self.assertNotIn("1", [t["id"] for t in second["tracks"]])
        self.assertEqual(second["subtitle"], "Mit Artist 2, Artist 3 und mehr")

    def test_emptied_history_is_unavailable_right_away(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]):
            self.assertTrue(self._get()["available"])
        resp = self.client.delete(
            "/api/me/history",
            params={"since": "2026-01-01T00:00:00Z", "until": "2027-01-01T00:00:00Z"},
            headers=self.headers,
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertGreater(resp.json()["deleted"], 0)
        with patch.object(deezer_discovery, "track_mix_pool") as pool:
            body = self._get()
        pool.assert_not_called()
        self.assertFalse(body["available"])
        self.assertEqual(body["tracks"], [])
        self.assertEqual(home._daypart_cache.cache, {})

    def test_new_plays_keep_the_cached_mix(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]) as pool:
            first = self._get()
            self._play("50", self._weekday_evening(1), artist="Artist 50")
            second = self._get()
        self.assertEqual(pool.call_count, 1)
        self.assertEqual(first["tracks"], second["tracks"])

    def test_deleted_newest_play_with_a_reused_id_still_recomposes(self) -> None:
        # SQLite hands the deleted newest rowid to the next play.
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]) as pool:
            self._get()
            newest = self._play_ids()[-1]
            resp = self.client.delete(f"/api/me/history/{newest}", headers=self.headers)
            self.assertEqual(resp.status_code, 204, resp.text)
            self._play("50", self._weekday_evening(2), artist="Artist 50")
            self.assertEqual(self._play_ids()[-1], newest)
            self._get()
        self.assertEqual(pool.call_count, 2)

    def test_hiding_an_artist_recomposes_subtitle_and_fresh_half(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]) as pool:
            first = self._get()
            with self.SessionFactory() as db:
                db.add(HiddenRecommendation(user_id=self.user.id, kind="artist", item_id="a1", title="Artist 1"))
                db.commit()
            hidden = self._get()
            with self.SessionFactory() as db:
                db.query(HiddenRecommendation).delete()
                db.commit()
            unhidden = self._get()
        self.assertEqual(first["subtitle"], "Mit Artist 1, Artist 2 und mehr")
        self.assertEqual(hidden["subtitle"], "Mit Artist 2, Artist 3 und mehr")
        self.assertEqual([call.args[0] for call in pool.call_args_list], [["1", "2", "3"], ["2", "3", "4"]])
        # Unhiding returns to the first composition, still cached.
        self.assertEqual(unhidden, first)

    def test_account_deletion_drops_the_cached_mix(self) -> None:
        from app.routers.profile import purge_user_account

        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]):
            self._get()
        other_key = (self.user.id + 1, None, "Europe/Berlin", "2026-12-04", "evening", "weekday", frozenset())
        home._daypart_cache.put(other_key, next(iter(home._daypart_cache.cache.values()))[1])
        self.assertEqual(len(home._daypart_cache.cache), 2)
        with self.SessionFactory() as db:
            purge_user_account(db, db.get(User, self.user.id))
        self.assertEqual(list(home._daypart_cache.cache), [other_key])

    def test_cache_key_is_unique_per_account_not_per_reused_id(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", return_value=[_fresh("700")]) as pool:
            self._get()
            with self.SessionFactory() as db:
                db.get(User, self.user.id).created_at = datetime(2030, 1, 1)
                db.commit()
            self._get()
        self.assertEqual(pool.call_count, 2)

    def test_after_midnight_plays_count_for_the_previous_days_night(self) -> None:
        # Request: Saturday 00:30 Berlin = Friday 23:30 UTC → Freitagnacht (weekday night).
        request_at = datetime(2026, 12, 4, 23, 30, tzinfo=timezone.utc)
        # Thursday 23:30 Berlin and Friday 00:30 Berlin (= Thursday's night) both count.
        for index in range(3):
            self._play(str(index + 1), datetime(2026, 12, 3, 22, 30, tzinfo=timezone.utc))
        for index in range(3, 6):
            self._play(str(index + 1), datetime(2026, 12, 3, 23, 30, tzinfo=timezone.utc))
        # Saturday 00:30 Berlin a week ago belongs to Friday night too (weekday).
        self._play("7", datetime(2026, 11, 27, 23, 30, tzinfo=timezone.utc))
        # Sunday 00:30 Berlin = Saturday night (weekend): excluded.
        self._play("8", datetime(2026, 11, 28, 23, 30, tzinfo=timezone.utc))
        with (
            patch.object(home, "_daypart_now", return_value=request_at),
            patch.object(deezer_discovery, "track_mix_pool", return_value=[]),
        ):
            resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        body = resp.json()
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(body["title"], "Deine Freitagnacht")
        self.assertEqual(body["valid_until"], "2026-12-05T05:00:00+01:00")
        self.assertEqual(sorted(t["id"] for t in body["tracks"]), [str(i) for i in range(1, 8)])

    def test_deezer_failure_is_an_error_not_an_empty_mix(self) -> None:
        self._seed_evening_history(8)

        def failing_pool(_seeds, *, exclude):
            return run_jobs({"1": lambda: (_ for _ in ()).throw(dc.DeezerClientError("track mix 1 timed out"))})

        with patch.object(deezer_discovery, "track_mix_pool", side_effect=failing_pool):
            resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        self.assertEqual(resp.status_code, 500)
        self.assertIn("track mix 1 timed out", resp.json()["detail"])
        self.assertEqual(home._daypart_cache.cache, {})

    def test_direct_deezer_client_error_names_the_cause(self) -> None:
        self._seed_evening_history(8)
        with patch.object(deezer_discovery, "track_mix_pool", side_effect=dc.DeezerClientError("boom")):
            resp = self.client.get("/api/home/daypart-mix?tz=Europe/Berlin", headers=self.headers)
        self.assertEqual(resp.status_code, 500)
        self.assertEqual(resp.json()["detail"], "Deezer error: boom")


if __name__ == "__main__":
    unittest.main()
