"""One catalog ID can represent different musicians on the same release page."""
from __future__ import annotations

import tempfile
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy.orm import Session

from support import file_engine
from app.db.models import FollowedArtist, Play, RadarExcludedAlbum, RadarFollowOverride, User
from app.routers import follows, home
from app.services import deezer_client as dc
from app.services.radar_rotation import RadarStore, SourcesChanged, artist_labels, prune_sources
from scripts.radar_labels import correct


class SharedArtistTests(TestCase):
    aid = "7100500"
    wanted = "7100503"

    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = file_engine(Path(temp) / "radar.db")
        self.addCleanup(self.engine.dispose)
        self.db = self.enterContext(Session(self.engine, expire_on_commit=False))
        self.user, self.other = [User(email=f"{name}@example.test", is_approved=True,
                                      display_name=name, password_hash="unused")
                                 for name in ("Test", "Other")]
        self.db.add_all([self.user, self.other])
        self.db.flush()
        self.uid = self.user.id
        self.db.add_all([Play(user_id=self.uid, artist_id=self.aid, artist="Shared",
                              deezer_id="7000", played_at=datetime.now()) for _ in range(3)])
        self.db.add(FollowedArtist(user_id=self.other.id, artist_id=self.aid, name="Shared"))
        self.db.commit()
        self.store = RadarStore(self.engine, self.uid, self.user.created_at)
        self.addCleanup(home.discard_release_radar, self.uid)
        self.addCleanup(home.discard_release_radar, self.other.id)
        self.preload = self.enterContext(patch.object(home.radar_preload, "schedule"))
        self.get = self.enterContext(patch.object(dc, "_public_get", side_effect=self.catalog))
        self.labels = ["First", "Second", "  OUR   Label ", "Earlier"]
        for cache in (home._radar_album_cache, dc._artist_albums_flights):
            def clear(cache=cache):
                cache.discard_where(lambda k: str(k[0] if isinstance(k, tuple) else k).startswith("71005"))
            clear()
            self.addCleanup(clear)

    def catalog(self, path, **kwargs):
        artist = {"id": self.aid, "name": "Shared"}
        if path == f"/artist/{self.aid}/albums?limit=50":
            return {"data": [
                {"id": 7100500 + i, "title": f"Release {i}",
                 "release_date": (date.today() - timedelta(days=i)).isoformat()}
                for i in (4, 3, 2, 1)
            ]}
        if path.startswith("/album/"):
            album_id = int(path.split("/")[-1])
            i = album_id - 7100500
            return {"id": album_id, "artist": artist, "label": self.labels[i - 1],
                    "title": f"Release {i}", "genres": {"data": []},
                    "release_date": (date.today() - timedelta(days=i)).isoformat(),
                    "tracks": {"data": [{"id": album_id * 10 + k, "artist": artist,
                                         "title": f"Song {i} letter {chr(65 + k)}"}
                                        for k in range(3 if i == 3 else 1)]}}
        if path.startswith("/track/"):
            return {"id": int(path.split("/")[-1]), "artist": artist,
                    "contributors": [artist]}
        raise AssertionError(f"Unexpected catalog request {path}")

    def apply(self):
        return correct(self.engine, self.uid, self.aid, ["Our Label", "Earlier"],
                       apply=True, expect=frozenset([self.wanted]))

    def snapshot(self):
        deadline = time.monotonic() + 5
        while True:
            state = home.radar_state(user=self.user, db=self.db)
            if state["state"] != "loading":
                self.assertEqual(state["state"], "ready", state)
                return state["items"]
            self.assertFalse(state["items"], "Must not flash tracks from another act")
            if time.monotonic() > deadline:
                self.fail("Radar snapshot timed out")
            time.sleep(.01)

    @staticmethod
    def albums(rows):
        return [str(track["album_id"]) for track in rows]

    def test_scoped_correction_replaces_both_slots_across_every_radar_consumer(self):
        wrong = ["7100501", "7100502"]
        right = [self.wanted, self.wanted]
        self.assertEqual(self.albums(self.snapshot()), wrong)
        self.preload.reset_mock()
        report = self.apply()
        self.assertEqual(self.albums(report["tracks"]), right)
        self.preload.assert_not_called()
        self.assertEqual(self.albums(self.store.load()[self.aid].tracks), right)
        self.assertEqual(self.albums(self.snapshot()), right)
        self.assertEqual(self.albums(self.preload.call_args.args[0]), right)
        rows = home.release_radar(user=self.user, db=self.db)
        self.assertEqual(self.albums(rows), right)
        self.assertEqual(rows[0]["radar_reason"]["kind"], "played")
        notices = home.release_radar(user=self.user, db=self.db, notifications=True)
        self.assertEqual(self.albums(notices), [self.wanted])
        # Filtered misses in the shared album cache must not poison another user.
        other = home.release_radar(user=self.other, db=self.db)
        self.assertEqual(self.albums(other), wrong)
        self.assertEqual(other[0]["radar_reason"]["kind"], "followed")
        self.assertNotIn("labels", rows[0])
        home.discard_release_radar(self.uid)
        self.assertEqual(self.albums(home.release_radar(user=self.user, db=self.db, refresh=True)), right)

    def test_album_exclusion_refills_slots_for_one_listener_and_rejects_late_answers(self):
        wrong = ["7100501", "7100502"]
        self.assertEqual(self.albums(self.snapshot()), wrong)
        before = home._radar_artists(self.db, self.user, hidden_artist_ids=frozenset())
        self.db.add(RadarExcludedAlbum(user_id=self.uid, artist_id=self.aid, album_id=wrong[0]))
        self.db.commit()
        self.get.reset_mock()
        right = ["7100502", "7100503"]
        self.assertEqual(self.albums(self.snapshot()), right)
        self.assertEqual(self.albums(self.preload.call_args.args[0]), right)
        notices = home.release_radar(user=self.user, db=self.db, notifications=True)
        self.assertEqual(self.albums(notices), right)
        rows = home.release_radar(user=self.user, db=self.db, refresh=True)
        self.assertEqual(self.albums(rows), right)
        self.assertNotIn("/album/7100501", [call.args[0] for call in self.get.call_args_list])
        with self.assertRaisesRegex(SourcesChanged, "album exclusions"):
            self.store.save(before, {self.aid: []}, set(), datetime.now())
        self.assertEqual(self.albums(self.store.load()[self.aid].tracks), right)
        self.assertEqual(self.albums(home.release_radar(user=self.other, db=self.db)), wrong)

    def test_exclusion_also_filters_retained_tracks_when_source_has_no_turn(self):
        self.assertEqual(self.albums(self.snapshot()), ["7100501", "7100502"])
        self.db.add(RadarExcludedAlbum(user_id=self.uid, artist_id=self.aid, album_id="7100501"))
        self.db.commit()
        with patch.object(home.rotation, "choose", return_value=([], [])):
            for notices in (False, True):
                rows = home.release_radar(user=self.user, db=self.db, notifications=notices)
                self.assertEqual(self.albums(rows), ["7100502"])

    def test_empty_selection_accepts_future_albums_and_keeps_label_filter(self):
        for i in range(1, 5):
            self.db.add(RadarExcludedAlbum(
                user_id=self.uid, artist_id=self.aid, album_id=str(7100500 + i),
            ))
        self.db.commit()
        self.assertEqual(home.release_radar(user=self.user, db=self.db), [])
        with self.assertRaisesRegex(ValueError, "No verifiable"):
            self.apply()
        self.db.delete(self.db.get(RadarExcludedAlbum, (self.uid, self.aid, self.wanted)))
        self.db.commit()
        self.apply()
        self.assertEqual(self.albums(self.snapshot()), [self.wanted] * 2)

    def test_follow_override_only_changes_radar_and_follows_source_lifetime(self):
        other = self.other
        before = home._radar_artists(self.db, other, hidden_artist_ids=frozenset())
        store = RadarStore(self.engine, other.id, other.created_at)
        target = "8299"
        self.db.add(RadarFollowOverride(user_id=other.id, artist_id=self.aid,
                                        target_id=target, target_name="Different"))
        self.db.commit()
        self.assertEqual([a.id for a in follows.list_following(user=other, db=self.db)], [self.aid])
        pool = home._radar_artists(self.db, other, hidden_artist_ids=frozenset())
        self.assertEqual([(a.artist_id, a.name, a.followed) for a in pool],
                         [(target, "Different", True)])
        self.assertEqual(home._radar_artists(self.db, self.user, hidden_artist_ids=frozenset())[0].artist_id,
                         self.aid)
        for hidden in (target, self.aid):
            self.assertEqual(home._radar_artists(self.db, other, hidden_artist_ids=frozenset({hidden})), [])
        store.save(pool, {target: []}, set(), datetime.now())
        with self.assertRaises(SourcesChanged):
            store.save(before, {self.aid: []}, set(), datetime.now())
        prune_sources(self.db, other.id)
        self.db.commit()
        self.assertEqual(set(store.load()), {target})
        follows.unfollow_artist(self.aid, user=other, db=self.db)
        self.assertEqual(store.load(), {})
        self.db.add(FollowedArtist(user_id=other.id, artist_id=self.aid, name="Shared"))
        self.db.commit()
        self.assertEqual(home._radar_artists(self.db, other, hidden_artist_ids=frozenset()), before)

    def test_duplicate_and_explicit_target_unfollow_do_not_resurrect_alias(self):
        uid = self.other.id
        self.db.add_all([FollowedArtist(user_id=uid, artist_id=aid, name="Shared")
                         for aid in ("8991", "8992")])
        self.db.commit()
        self.db.add_all([
            RadarFollowOverride(user_id=uid, artist_id="8991"),
            RadarFollowOverride(user_id=uid, artist_id="8992",
                                target_id=self.aid, target_name="Shared"),
        ])
        self.db.commit()
        pool = home._radar_artists(self.db, self.other, hidden_artist_ids=frozenset())
        self.assertEqual([a.artist_id for a in pool], [self.aid])
        follows.unfollow_artist(self.aid, user=self.other, db=self.db)
        self.assertEqual(home._radar_artists(self.db, self.other, hidden_artist_ids=frozenset()), [])
        self.assertEqual(len(follows.list_following(user=self.other, db=self.db)), 2)

    def test_skip_before_enrichment_and_keep_remaining_slot_for_an_older_release(self):
        rows = home._artist_new_tracks(self.aid, "2000-01-01", labels=frozenset({"second", "earlier"}))
        self.assertEqual(self.albums(rows), ["7100502", "7100504"])
        for call in self.get.call_args_list:
            if call.args[0].startswith("/track/"):
                self.assertFalse(call.args[0].startswith(("/track/7100501", "/track/7100503")))

    def test_stale_worker_cannot_put_the_old_tracks_back(self):
        before = home._radar_artists(self.db, self.user, hidden_artist_ids=frozenset())
        self.apply()
        with self.assertRaises(SourcesChanged):
            self.store.save(before, {self.aid: [{"id": "stale"}]}, set(), datetime.now())
        self.assertEqual(self.albums(self.store.load()[self.aid].tracks), [self.wanted] * 2)

    def test_dry_run_and_wrong_album_do_not_change_anything(self):
        preview = correct(self.engine, self.uid, self.aid, ["our label"])
        self.assertFalse(preview["applied"])
        self.assertEqual(self.albums(preview["tracks"]), [self.wanted] * 2)
        with self.assertRaisesRegex(ValueError, "Expected albums"):
            correct(self.engine, self.uid, self.aid, ["our label"], apply=True, expect=frozenset({"1"}))
        with self.assertRaisesRegex(ValueError, "No verifiable"):
            correct(self.engine, self.uid, self.aid, ["not a match"], apply=True)
        self.assertEqual(artist_labels(self.db, self.uid), {})
        self.assertEqual(self.store.load(), {})

    def test_missing_label_is_a_failed_lookup_not_an_empty_release_list(self):
        self.apply()
        for value in (None, "", 42):
            self.labels[0] = value
            with self.assertRaisesRegex(dc.DeezerClientError, "7100501.*label"):
                home._artist_new_tracks(self.aid, "2000-01-01", refresh=True,
                                        labels=frozenset({"our label"}))
        self.assertEqual(self.albums(self.store.load()[self.aid].tracks), [self.wanted] * 2)

    def test_different_catalog_id_fails_before_using_album_metadata(self):
        with patch.object(dc, "_public_get", return_value={"id": "900", "label": "Our label"}):
            with self.assertRaisesRegex(dc.DeezerClientError, "different catalog ID"):
                dc.album_for_labels("123", 2, frozenset({"our label"}))

    def test_compilation_requires_a_credit_but_accepts_a_featured_performer(self):
        day = date.today().isoformat()
        tracks = [
            {"id": "81", "title": "Unrelated", "artist_id": 90},
            {"id": "82", "title": "Together", "artist_id": 90, "artists": [{"id": self.aid}]},
        ]
        with (
            patch.object(dc, "artist_albums", return_value=[{"id": "901", "release_date": day}]),
            patch.object(home, "_radar_album_detail", return_value={"release_date": day, "tracks": tracks}),
        ):
            result = home._artist_new_tracks(self.aid, day, labels=frozenset({"our label"}))
        self.assertEqual([item["id"] for item in result], ["82"])

    def test_removal_revokes_only_the_configured_source(self):
        self.apply()
        home.release_radar(user=self.other, db=self.db)
        correct(self.engine, self.uid, self.aid, [], apply=True)
        self.assertEqual(artist_labels(self.db, self.uid), {})
        self.assertNotIn(self.aid, self.store.load())
        other_store = RadarStore(self.engine, self.other.id, self.other.created_at)
        self.assertIn(self.aid, other_store.load())
        self.assertEqual(self.albums(home.release_radar(user=self.user, db=self.db)), ["7100501", "7100502"])
