"""Rotation and input diversity, with real per-account history and no providers."""
from datetime import date, datetime, timedelta
from unittest import TestCase
from unittest.mock import Mock, patch

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from support import memory_engine
from app.db.models import FollowedArtist, Play, RadarSource, User
from app.routers import follows, home, stats
from app.schemas.track import Track
from app.services.weekly_mix import WeeklyDraw
from app.services.hidden_recommendations import HiddenSets
from app.services.radar_rotation import RadarArtist, RadarStore, SourcesChanged


class DiscoveryRotationTests(TestCase):
    def setUp(self):
        self.engine = memory_engine()
        self.addCleanup(self.engine.dispose)
        self.db = Session(self.engine, expire_on_commit=False)
        self.addCleanup(self.db.close)
        self.user = User(email="test@music.test", display_name="Test", is_approved=True, password_hash="x")
        self.db.add(self.user)
        self.db.commit()
        self.uid = self.user.id
        self.store = RadarStore(self.engine, self.uid, self.user.created_at)
        self.now = datetime.now()
        self.addCleanup(home.discard_release_radar, self.uid)
        self.enterContext(patch.object(home.radar_preload, "schedule"))

    def listen(self, track, artist, times):
        self.db.add_all([Play(user_id=self.uid, artist_id=str(artist), artist=f"A{artist}",
                              deezer_id=str(track), played_at=at) for at in times])

    def test_pool_and_three_rounds_with_restarts_and_shared_foreground_cache(self):
        for i in range(60):
            self.listen(i, i, [self.now] * 2)
        followed = set(range(18)) | set(range(60, 176))
        for i in sorted(followed):
            self.db.add(FollowedArtist(user_id=self.uid, artist_id=str(i), name=f"A{i}"))
        self.db.commit()
        calls = []

        def upstream(aid, cutoff, *, refresh, labels, excluded_albums):
            calls.append(int(aid))
            return [{"id": aid, "artist_id": aid, "title": f"song {aid}", "artist": f"A{aid}",
                     "album_id": str(9999 + int(aid)), "release_date": date.today().isoformat()}]

        with patch.object(home, "_artist_new_tracks", side_effect=upstream):
            for n, coverage in enumerate([45, 90, 134]):
                first = home.release_radar(user=self.user, db=self.db)
                self.assertEqual(len(first), min(100, (n + 1) * 60))
                notices = home.release_radar(user=self.user, db=self.db, notifications=True)
                self.assertEqual(len(notices), len(set(calls)))
                self.assertEqual(len(calls), (n + 1) * 60)
                self.assertEqual(len(set(calls) & followed), coverage)
                home.discard_release_radar(self.uid)
        self.assertEqual(set(calls), set(range(176)))
        self.assertEqual(len(self.store.load()), 176)
        self.assertEqual(len(set(calls[:60])), 60)

    def test_catalog_counts_include_nested_credits_and_retries_but_not_cache_hits(self):
        artist = RadarArtist("8800531", "Test", 0, True)
        today = date.today().isoformat()
        creator = {"id": 8800531, "name": artist.name}
        album = {"id": 8800532, "title": "Synthetic", "release_date": today, "artist": creator}
        track = {"id": 8800533, "artist": creator, "title": "Test", "duration": 120}
        for cache, key in (
            (home.dc._track_artists_flights, "8800533"),
            (home.dc._track_isrc_flights, "8800533"),
            (home.dc._track_detail_meta_flights, "8800533"),
            (home.dc._artist_albums_flights, "8800531"),
            (home._radar_album_cache, ("8800532", 2, frozenset())),
        ):
            cache.discard(key)
            self.addCleanup(cache.discard, key)

        def response(data):
            return Mock(status_code=200, json=lambda: data)

        replies = [
            Mock(status_code=503), response({"data": [album]}),
            response({**album, "tracks": {"data": [track]}, "genres": {"data": []}}),
            response({**track, "contributors": [creator]}),
        ]
        with (
            patch.object(home.dc, "_public_rate_limiter"),
            patch.object(home.dc._public_session, "get", side_effect=replies) as get,
            self.assertLogs(home.logger, level="INFO") as messages,
        ):
            for _ in range(2):
                radar = home._assemble_radar(self.uid, [artist], False, hidden=HiddenSets())
                self.assertEqual(len(radar.items), 1)
        self.assertEqual(get.call_count, 4)
        self.assertIn("catalog_gets=4 ", messages.output[0])
        self.assertIn("catalog_gets=0 ", messages.output[1])
        self.assertNotIn(artist.artist_id, str(messages.output))

    def test_one_artist_failure_keeps_old_tracks_and_gives_others_a_turn(self):
        artists = [RadarArtist(str(i), f"A{i}", 0, True) for i in range(3)]
        self.db.add_all([FollowedArtist(user_id=self.uid, artist_id=a.artist_id, name=a.name)
                         for a in artists])
        self.db.commit()
        self.store.save(artists, {"0": [{"id": "42", "release_date": date.today().isoformat()}]},
                        set(), self.now - timedelta(days=2))

        def fetch(aid, cutoff, **kwargs):
            if aid == "0":
                raise home.dc.DeezerClientError("retry later")
            return []

        with patch.object(home, "_artist_new_tracks", side_effect=fetch) as call:
            for _ in range(2):
                result = home._assemble_radar(self.uid, artists, False, hidden=HiddenSets(), store=self.store)
                self.assertEqual(result.items[0]["id"], "42")
                self.assertEqual(result.missing, ("A0",))
            self.assertCountEqual([x.args[0] for x in call.call_args_list], ["0", "1", "2"])
            self.assertEqual(home.radar_preload.schedule.call_count, 1)
        self.assertIsNotNone(self.db.get(RadarSource, (self.uid, "0")).retry_after)

    def test_shared_recording_retains_followed_album_for_notification(self):
        artists = [RadarArtist("1", "First", 8, False), RadarArtist("2", "Second", 0, True)]
        same = {"id": "999", "album_id": "95", "title": "Together", "artist": "Duo"}
        with patch.object(home, "_artist_new_tracks", return_value=[same]):
            result = home._assemble_radar(self.uid, artists, False, hidden=HiddenSets())
        self.assertEqual(len(result.items), 1)
        self.assertEqual(len(result.albums), 1)
        self.assertEqual(result.albums[0]["radar_reason"]["kind"], "followed")

    def test_history_and_follow_deletions_also_block_late_workers(self):
        artists = [RadarArtist("1", "First", 2, False), RadarArtist("2", "Second", 0, True)]
        self.listen(10, 1, [self.now] * 2)
        self.db.add(FollowedArtist(user_id=self.uid, artist_id="2", name="Second"))
        self.db.commit()
        play = self.db.scalar(select(Play.id).where(Play.user_id == self.uid))
        self.store.save(artists, {"1": [], "2": []}, set(), self.now)
        stats.delete_history_entry(play, self.user, self.db)
        self.assertEqual(list(self.store.load()), ["2"])
        with self.assertRaises(SourcesChanged):
            self.store.save(artists, {"1": []}, set(), self.now)
        follows.unfollow_artist("2", self.user, self.db)
        with self.assertRaises(SourcesChanged):
            self.store.save(artists[1:], {"2": []}, set(), self.now)
        self.assertFalse(self.store.load())

    def test_no_cross_account_state_when_id_reused(self):
        owner = RadarStore(self.engine, self.uid, self.now - timedelta(days=70))
        with self.assertRaisesRegex(RuntimeError, "owner changed"):
            owner.save([], {}, set(), self.now)
        self.assertEqual(self.db.scalars(select(RadarSource)).all(), [])

    def test_three_distinct_artists_and_frozen_weekly_window(self):
        monday = datetime.combine(date.today() - timedelta(days=date.today().weekday()), datetime.min.time())
        def day(n):
            return monday - timedelta(days=n)
        self.listen("1", "10", [day(38)] * 15)
        self.listen("2", "10", [day(7)] * 12)
        self.listen("3", "20", [day(6)] * 10 + [day(40)])
        self.listen("4", "30", [day(5)] * 7)  # Only one day.
        self.listen("5", "40", [day(5), day(4)])
        self.db.commit()
        self.assertEqual(home._user_seed_tracks(self.db, self.user), ["1", "3", "5"])
        self.listen("6", "60", [monday] * 22)
        self.db.commit()
        self.assertEqual(home._user_seed_tracks(self.db, self.user), ["1", "3", "5"])
        with patch.object(home, "hidden_sets", return_value=HiddenSets(artist_ids=frozenset({"40"}))):
            self.assertNotIn("5", home._user_seed_tracks(self.db, self.user))

    def test_only_discovery_has_its_own_slot(self):
        monday = datetime.combine(date.today() - timedelta(days=date.today().weekday()), datetime.min.time())
        self.listen("1", "10", [monday - timedelta(days=80)] * 12)
        self.listen("2", "20", [monday - timedelta(days=8), monday - timedelta(days=7)] * 4)
        self.listen("3", "30", [monday - timedelta(days=40), monday - timedelta(days=5)])
        self.listen("4", "40", [monday - timedelta(days=35)] * 5)
        self.db.commit()
        self.assertEqual(home._user_seed_tracks(self.db, self.user), ["1", "3", "2"])

    def test_persisted_draw_reuses_the_first_selected_tracks_and_drops_deleted_history(self):
        self.listen("1", "10", [self.now - timedelta(days=20)])
        self.db.commit()

        def mix():
            return [t.id for t in home._build_mixes(
                self.user, self.db, key="weekly", hidden_artist_ids=frozenset())[0].tracks]

        with patch.object(home.deezer_discovery, "track_mix_pool",
                          side_effect=[[dict(id="13", title="First")], [dict(id="14", title="Changed")]]) as get:
            self.assertEqual(mix(), ["13"])
            self.db.expire_all()
            self.assertEqual(mix(), ["13"])
            self.assertEqual(get.call_count, 1)
            snapshot = WeeklyDraw.open(self.engine, self.uid, self.user.created_at, date.today())
            play = self.db.scalar(select(Play.id).where(Play.user_id == self.uid))
            stats.delete_history_entry(play, self.user, self.db)
            with self.assertRaises(HTTPException) as stale:
                snapshot.publish([Track(id="15")])
            self.assertEqual(stale.exception.status_code, 409)
            self.listen("2", "20", [self.now - timedelta(days=12)])
            self.db.commit()
            self.assertEqual(mix(), ["14"])

    def test_competing_draws_share_one_result_until_monday(self):
        def draw(day):
            return WeeklyDraw.open(self.engine, self.uid, self.user.created_at, day)
        a = draw(date(2026, 12, 31))
        b = draw(date(2027, 1, 3))
        self.assertEqual(a.ticket, b.ticket)
        self.assertEqual(a.publish([Track(id="11")]), b.publish([Track(id="12")]))
        c = draw(date(2027, 1, 4))
        self.assertIsNone(c.tracks)
        self.assertNotEqual(c.ticket, a.ticket)
        with self.assertRaises(HTTPException):
            a.publish([Track(id="13")])
