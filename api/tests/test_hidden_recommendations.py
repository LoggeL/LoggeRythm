"""„Nicht interessiert": hidden tracks/artists and the per-user recommendation filter."""
from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from support import file_engine, memory_engine, use_sessions

from app.auth import create_token
from app.db.models import FollowedArtist, HiddenRecommendation, Play, Playlist, User
from app.main import app
from app.routers import home, playlists, profile, radio
from app.schemas.track import ArtistRef, Track
from app.services import connect_hub, deezer_discovery, radar_preload
from app.services import deezer_client as dc
from app.services.catalog_snapshot import CatalogResult
from app.services.hidden_recommendations import HiddenSets, filter_tracks


def _track(track_id: str, artist_id: str, *, credits: tuple[str, ...] = ()) -> dict:
    artists = [{"id": artist_id, "name": f"Artist {artist_id}"}]
    artists += [{"id": credit, "name": f"Artist {credit}"} for credit in credits]
    return {
        "id": track_id,
        "title": f"Song {track_id}",
        "artist": f"Artist {artist_id}",
        "artist_id": artist_id,
        "artists": artists,
        "album": "Album",
        "album_id": "1",
        "cover": f"https://example.test/{track_id}.jpg",
        "duration_sec": 200,
    }


POOL = [
    _track("100", "1"),
    _track("200", "2"),
    _track("300", "3", credits=("9",)),  # feat. artist 9
    _track("400", "4"),
]


def _ids(tracks: list) -> list[str]:
    return [str(t["id"]) for t in tracks]


class FilterTracksTests(unittest.TestCase):
    def test_hidden_track_primary_and_credited_artists_are_dropped(self) -> None:
        hidden = HiddenSets(track_ids=frozenset({"100"}), artist_ids=frozenset({"2", "9"}))
        self.assertEqual(_ids(filter_tracks(list(POOL), hidden)), ["400"])

    def test_track_models_are_filtered_like_dicts(self) -> None:
        models = [Track.model_validate(t) for t in POOL]
        hidden = HiddenSets(artist_ids=frozenset({"9"}))
        self.assertEqual([t.id for t in filter_tracks(models, hidden)], ["100", "200", "400"])
        model = Track(id="5", artist_id="", artists=[ArtistRef(id="9", name="X")])
        self.assertEqual(filter_tracks([model], hidden), [])

    def test_input_list_is_never_mutated(self) -> None:
        pool = list(POOL)
        filter_tracks(pool, HiddenSets(track_ids=frozenset({"100"})))
        self.assertEqual(_ids(pool), ["100", "200", "300", "400"])

    def test_unknown_shapes_fail_loudly(self) -> None:
        hidden = HiddenSets(track_ids=frozenset({"1"}))
        with self.assertRaisesRegex(ValueError, "expected a Track or a track dict"):
            filter_tracks(["100"], hidden)
        with self.assertRaisesRegex(ValueError, "without 'id'"):
            filter_tracks([{"title": "x"}], hidden)
        with self.assertRaisesRegex(ValueError, "'artists' field"):
            filter_tracks([{"id": "1", "artists": "Daft Punk"}], hidden)
        with self.assertRaisesRegex(ValueError, "artists entry"):
            filter_tracks([{"id": "1", "artists": [7]}], hidden)
        with self.assertRaisesRegex(ValueError, "expects a list"):
            filter_tracks(tuple(POOL), hidden)  # type: ignore[arg-type]
        # Malformed payloads fail even when nothing is hidden.
        with self.assertRaisesRegex(ValueError, "without 'id'"):
            filter_tracks([{"title": "x"}], HiddenSets())


class HiddenApiTestCase(unittest.TestCase):
    def setUp(self) -> None:
        connect_hub.hub.reset_for_tests()
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = file_engine(Path(self.tmp.name) / "hidden.db")
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.alice = User(email="a@example.test", password_hash="x", display_name="Alice", is_approved=True)
            self.bob = User(email="b@example.test", password_hash="x", display_name="Bob", is_approved=True)
            db.add_all([self.alice, self.bob])
            db.commit()

        use_sessions(self, self.SessionFactory)
        self.client = TestClient(app)
        self.alice_h = {"Cookie": f"sf_session={create_token(self.alice.id)}"}
        self.bob_h = {"Cookie": f"sf_session={create_token(self.bob.id)}"}
        with home._mixes_cache.lock:
            home._mixes_cache.cache.clear()
            home._mixes_cache.inflight.clear()
        with home._section_cache.lock:
            home._section_cache.cache.clear()
            home._section_cache.inflight.clear()
        for cache in (home._radar_cache, home._radar_album_cache):
            with cache.lock:
                cache.cache.clear()

    def tearDown(self) -> None:
        with home._mixes_cache.lock:
            home._mixes_cache.cache.clear()
        with home._section_cache.lock:
            home._section_cache.cache.clear()
        self.engine.dispose()
        self.tmp.cleanup()

    def hide(self, kind: str, item_id: str, headers: dict | None = None, **body) -> None:
        payload = {"title": body.pop("title", f"{kind} {item_id}"), **body}
        response = self.client.put(
            f"/api/me/hidden/{kind}/{item_id}", json=payload, headers=headers or self.alice_h
        )
        self.assertEqual(response.status_code, 204, response.text)


class HiddenCrudTests(HiddenApiTestCase):
    def test_hide_list_rehide_and_unhide(self) -> None:
        self.hide("track", "100", title="Song 100", subtitle="Artist 1", cover="https://c/1.jpg")
        self.hide("artist", "2", title="Artist 2")
        # Idempotent: a second PUT refreshes the snapshot, it adds no row.
        self.hide("track", "100", title="Song 100 (Remaster)", subtitle="Artist 1")

        listed = self.client.get("/api/me/hidden", headers=self.alice_h)
        self.assertEqual(listed.status_code, 200)
        items = listed.json()
        self.assertEqual([(i["kind"], i["id"]) for i in items], [("artist", "2"), ("track", "100")])
        track = items[1]
        self.assertEqual(track["title"], "Song 100 (Remaster)")
        self.assertEqual(track["subtitle"], "Artist 1")
        self.assertIsNone(track["cover"])
        self.assertTrue(track["hidden_at"])
        self.assertEqual(items[0]["subtitle"], "")

        # Another account sees nothing of it.
        self.assertEqual(self.client.get("/api/me/hidden", headers=self.bob_h).json(), [])

        gone = self.client.delete("/api/me/hidden/track/100", headers=self.alice_h)
        self.assertEqual(gone.status_code, 204)
        again = self.client.delete("/api/me/hidden/track/100", headers=self.alice_h)
        self.assertEqual(again.status_code, 204)
        self.assertEqual(
            [i["id"] for i in self.client.get("/api/me/hidden", headers=self.alice_h).json()], ["2"]
        )

    def test_validation_and_auth(self) -> None:
        bad_kind = self.client.put("/api/me/hidden/album/1", json={"title": "x"}, headers=self.alice_h)
        self.assertEqual(bad_kind.status_code, 422)
        self.assertEqual(
            self.client.delete("/api/me/hidden/playlist/1", headers=self.alice_h).status_code, 422
        )
        no_title = self.client.put("/api/me/hidden/track/1", json={"title": ""}, headers=self.alice_h)
        self.assertEqual(no_title.status_code, 422)
        too_long = self.client.put(
            f"/api/me/hidden/track/{'1' * 33}", json={"title": "x"}, headers=self.alice_h
        )
        self.assertEqual(too_long.status_code, 422)
        bad_id = self.client.put("/api/me/hidden/track/a.b", json={"title": "x"}, headers=self.alice_h)
        self.assertEqual(bad_id.status_code, 422)
        self.assertEqual(self.client.get("/api/me/hidden").status_code, 401)
        self.assertEqual(
            self.client.put("/api/me/hidden/track/1", json={"title": "x"}).status_code, 401
        )

    def test_account_deletion_purges_hidden_items(self) -> None:
        self.hide("track", "100")
        self.hide("artist", "2", headers=self.bob_h)
        with self.SessionFactory() as db:
            profile.purge_user_account(db, db.get(User, self.alice.id))
        with self.SessionFactory() as db:
            owners = db.scalars(select(HiddenRecommendation.user_id)).all()
        self.assertEqual(owners, [self.bob.id])


class RadioFilterTests(HiddenApiTestCase):
    def test_song_radio_filters_signed_in_listener_and_stays_public(self) -> None:
        self.hide("track", "100")
        self.hide("artist", "9")  # only credited on track 300
        with patch.object(radio, "_radio", side_effect=lambda _id: [dict(t) for t in POOL]):
            signed_in = self.client.get("/api/radio/42", headers=self.alice_h)
            anonymous = self.client.get("/api/radio/42")
            other = self.client.get("/api/radio/42", headers=self.bob_h)
        self.assertEqual(signed_in.status_code, 200)
        self.assertEqual(_ids(signed_in.json()), ["200", "400"])
        self.assertEqual(_ids(anonymous.json()), ["100", "200", "300", "400"])
        self.assertEqual(_ids(other.json()), ["100", "200", "300", "400"])

    def test_seeded_radio_excludes_hidden_tracks_and_filters_artists(self) -> None:
        self.hide("track", "100")
        self.hide("artist", "4")
        seen: dict = {}

        def fake_seeded(track_ids, exclude_ids, mood_tag, limit):
            seen["exclude"] = set(exclude_ids)
            return [dict(t) for t in POOL if t["id"] not in exclude_ids]

        with patch.object(radio, "_seeded_radio", side_effect=fake_seeded):
            response = self.client.post(
                "/api/radio/seed", json={"track_ids": ["42"], "exclude_ids": ["7"]},
                headers=self.alice_h,
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(seen["exclude"], {"7", "100"})
        self.assertEqual(_ids(response.json()), ["200", "300"])


class HomeFilterTests(HiddenApiTestCase):
    def shelves(self) -> list[home.Shelf]:
        return [
            home.Shelf(key="weekly", title="Mix", cover=POOL[0]["cover"], tracks=list(POOL)),
            home.Shelf(key="chill", title="Chill", tracks=[POOL[0]]),
        ]

    def test_mixes_filter_per_listener_without_poisoning_the_shared_cache(self) -> None:
        built = self.shelves()
        self.hide("track", "100")
        with patch.object(home, "_build_mixes", return_value=built) as build:
            alice = self.client.get("/api/home/mixes", headers=self.alice_h)
            alice_again = self.client.get("/api/home/mixes", headers=self.alice_h)
        self.assertEqual(alice.status_code, 200, alice.text)
        body = alice.json()
        # The "chill" shelf only had the hidden track and disappears.
        self.assertEqual([s["key"] for s in body], ["weekly"])
        self.assertEqual(_ids(body[0]["tracks"]), ["200", "300", "400"])
        self.assertEqual(body[0]["cover"], POOL[1]["cover"])
        self.assertEqual(alice_again.json(), body)
        self.assertEqual(build.call_count, 1)
        # The cached entry still holds the full, unfiltered shelves.
        [alice_key] = [
            key for key in home._mixes_cache.cache
            if key[0] is not None and key[0][0] == self.alice.id
        ]
        self.assertEqual(alice_key[1], frozenset())
        cached = home._mixes_cache.get(alice_key, lambda: self.fail("cache was rebuilt"))
        self.assertEqual([t.id for t in cached[0].tracks], ["100", "200", "300", "400"])
        self.assertEqual(len(cached), 2)

        # Unhiding takes effect on the next request, without a rebuild.
        self.client.delete("/api/me/hidden/track/100", headers=self.alice_h)
        with patch.object(home, "_build_mixes", side_effect=AssertionError("rebuilt")):
            restored = self.client.get("/api/home/mixes", headers=self.alice_h)
        self.assertEqual([s["key"] for s in restored.json()], ["weekly", "chill"])

    def test_artist_radio_accepts_a_genre_with_slash_and_filters_hidden(self) -> None:
        self.hide("artist", "3")
        with patch.object(deezer_discovery, "mood_tracks", return_value=POOL) as lookup:
            answer = self.client.get("/api/home/mood/Pop%2FRock", headers=self.alice_h)
        self.assertEqual(answer.status_code, 200)
        lookup.assert_called_once_with(["Pop/Rock"], 40)
        self.assertEqual(_ids(answer.json()), ["100", "200", "400"])

    def test_invalid_radio_tag_never_reaches_the_provider(self) -> None:
        with patch.object(deezer_discovery, "mood_tracks", return_value=[]) as lookup:
            for tag in ("%20", "punk%00rock", "a" * 121, "%2E%2E"):
                with self.subTest(tag=tag):
                    answer = self.client.get("/api/home/mood/" + tag)
                    self.assertEqual(answer.status_code, 422)
        lookup.assert_not_called()

    def test_shared_mood_pool_is_filtered_for_a_and_untouched_for_b(self) -> None:
        shared = [dict(t) for t in POOL]  # stands in for the cross-user mood cache
        self.hide("artist", "3")
        with patch.object(deezer_discovery, "mood_tracks", return_value=shared):
            alice = self.client.get("/api/home/mood/chill", headers=self.alice_h)
            bob = self.client.get("/api/home/mood/chill", headers=self.bob_h)
            anonymous = self.client.get("/api/home/mood/chill")
        self.assertEqual(_ids(alice.json()), ["100", "200", "400"])
        self.assertEqual(_ids(bob.json()), ["100", "200", "300", "400"])
        self.assertEqual(_ids(anonymous.json()), ["100", "200", "300", "400"])
        self.assertEqual(_ids(shared), ["100", "200", "300", "400"])

    def test_section_items_filter_mixes_but_not_charts(self) -> None:
        self.hide("track", "200")
        with patch.object(home, "_build_mixes", return_value=self.shelves()):
            mixes = self.client.get(
                "/api/home/sections/mixes/items", params={"key": "weekly"}, headers=self.alice_h
            )
        self.assertEqual(_ids(mixes.json()[0]["tracks"]), ["100", "300", "400"])
        with patch.object(home, "_chart_tracks", return_value=[dict(t) for t in POOL]):
            charts = self.client.get(
                "/api/home/sections/charts/items", params={"key": "pop"}, headers=self.alice_h
            )
        self.assertEqual(_ids(charts.json()[0]["tracks"]), ["100", "200", "300", "400"])

    def test_because_you_listened_rails_drop_hidden_artists(self) -> None:
        self.hide("artist", "1")
        with (
            patch.object(home, "_user_top_artists", return_value=[("Seed", "77")]),
            patch.object(
                deezer_discovery, "related_artists_tracks",
                return_value=[dict(t) for t in POOL],
            ),
        ):
            response = self.client.get("/api/home/because-you-listened", headers=self.alice_h)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(_ids(response.json()[0]["tracks"]), ["200", "300", "400"])

    def test_release_radar_and_state_drop_hidden_artists(self) -> None:
        reason = {"kind": "followed", "artist_id": "1", "artist_name": "Artist 1", "play_count": 0}
        radar = [{**t, "release_date": "2026-11-20", "radar_reason": reason} for t in POOL]
        self.hide("artist", "9")
        with (
            patch.object(home, "_radar_artists", return_value=[]),
            patch.object(home, "_assemble_radar", return_value=CatalogResult(radar)),
        ):
            response = self.client.get("/api/home/release-radar", headers=self.alice_h)
        self.assertEqual(_ids(response.json()), ["100", "200", "400"])

        state = {
            "state": "ready", "completed": 1, "total": 1, "items": radar, "missing": [],
            "updated_at": None, "error": None,
        }
        with (
            patch.object(home, "_radar_artists", return_value=[]),
            patch.object(home._snapshots, "read", return_value=state),
        ):
            polled = self.client.get("/api/home/release-radar/state", headers=self.alice_h)
        self.assertEqual(polled.status_code, 200, polled.text)
        self.assertEqual(_ids(polled.json()["items"]), ["100", "200", "400"])
        self.assertEqual(len(state["items"]), 4)


class HiddenSeedArtistTests(HiddenApiTestCase):
    """A hidden artist must not *seed* recommendations, not only vanish from tracks."""

    SEED = "77"
    OTHER = "88"
    # Related-artist tracks per seed: none of them is by the seed itself, so
    # only seed selection (not the track filter) can keep the seed's shelf out.
    RELATED = {
        SEED: [_track("771", "5"), _track("772", "6")],
        OTHER: [_track("881", "7")],
    }

    def setUp(self) -> None:
        super().setUp()
        now = datetime.utcnow()
        with self.SessionFactory() as db:
            for index, (artist_id, name, plays) in enumerate(
                ((self.SEED, "Seed Band", 5), (self.OTHER, "Other Band", 3))
            ):
                for n in range(plays):
                    db.add(Play(
                        user_id=self.alice.id, deezer_id=f"{artist_id}{n}", title=f"T{n}",
                        artist=name, artist_id=artist_id, album="A", album_id="1",
                        duration_sec=200, played_at=now - timedelta(minutes=10 * index + n),
                    ))
            db.commit()
        self.related_calls: list[str] = []

        def related(artist_id: str) -> list[dict]:
            self.related_calls.append(artist_id)
            return [dict(t) for t in self.RELATED[artist_id]]

        self.enterContext(patch.object(deezer_discovery, "related_artists_tracks", side_effect=related))
        self.enterContext(patch.object(deezer_discovery, "track_mix_pool", return_value=[]))
        self.enterContext(patch.object(deezer_discovery, "mood_tracks", return_value=[]))
        self.enterContext(patch.object(home, "_chart_tracks", side_effect=AssertionError("no chart fallback")))

    def get(self, path: str, **params) -> object:
        response = self.client.get(path, params=params, headers=self.alice_h)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def discover_ids(self) -> list[str]:
        shelves = {s["key"]: s for s in self.get("/api/home/mixes")}
        return _ids(shelves["discover"]["tracks"])

    def test_hidden_seed_artist_seeds_no_shelf_key_or_discover_mix(self) -> None:
        seed_key, other_key = "byl-seed-band", "byl-other-band"
        # Before hiding: both artists seed, and every cache is warm.
        self.assertEqual(
            [s["title"] for s in self.get("/api/home/because-you-listened")],
            ["Weil du Seed Band gehört hast", "Weil du Other Band gehört hast"],
        )
        self.assertEqual(self.get("/api/home/sections/because"), [seed_key, other_key])
        self.assertEqual(
            _ids(self.get("/api/home/sections/because/items", key=seed_key)[0]["tracks"]),
            ["771", "772"],
        )
        self.assertEqual(self.discover_ids(), ["771", "772", "881"])

        self.hide("artist", self.SEED)
        self.related_calls.clear()

        self.assertEqual(
            [s["title"] for s in self.get("/api/home/because-you-listened")],
            ["Weil du Other Band gehört hast"],
        )
        self.assertEqual(self.get("/api/home/sections/because"), [other_key])
        # The warm per-user section and mixes caches must not serve the old seed.
        self.assertEqual(self.get("/api/home/sections/because/items", key=seed_key), [])
        self.assertEqual(self.discover_ids(), ["881"])
        self.assertNotIn(self.SEED, self.related_calls)

        # Bob never hid anything: his recommendations are untouched.
        bob = self.client.get("/api/home/sections/because", headers=self.bob_h)
        self.assertEqual(bob.json(), [])

        # Unhiding brings the seed back on the next request.
        self.client.delete(f"/api/me/hidden/artist/{self.SEED}", headers=self.alice_h)
        self.assertEqual(self.get("/api/home/sections/because"), [seed_key, other_key])
        self.assertEqual(self.discover_ids(), ["771", "772", "881"])

    def test_hidden_followed_artist_is_no_fallback_seed(self) -> None:
        with self.SessionFactory() as db:
            db.query(Play).delete()
            db.add_all([
                FollowedArtist(user_id=self.alice.id, artist_id=self.SEED, name="Seed Band"),
                FollowedArtist(user_id=self.alice.id, artist_id=self.OTHER, name="Other Band"),
            ])
            db.commit()
        self.hide("artist", self.SEED)
        self.assertEqual(self.get("/api/home/sections/because"), ["byl-other-band"])


class HiddenRadarPreloadTests(HiddenApiTestCase):
    def test_hidden_artists_are_not_watched_and_hidden_tracks_not_preloaded(self) -> None:
        with self.SessionFactory() as db:
            db.add_all([
                FollowedArtist(user_id=self.alice.id, artist_id="3", name="Artist 3"),
                FollowedArtist(user_id=self.alice.id, artist_id="4", name="Artist 4"),
                FollowedArtist(user_id=self.alice.id, artist_id="5", name="Artist 5"),
            ])
            db.commit()
        today = date.today().isoformat()
        produced = {
            # Track 300 is by watched artist 3 but credits hidden artist 9.
            "3": [{**_track("300", "3", credits=("9",)), "release_date": today}],
            "4": [
                {**_track("400", "4"), "release_date": today},
                {**_track("401", "4"), "release_date": today},
            ],
            "5": [{**_track("500", "5"), "release_date": today}],
        }
        looked_up: list[str] = []

        def new_tracks(artist_id: str, _cutoff: str, *, refresh: bool, labels, excluded_albums) -> list[dict]:
            looked_up.append(artist_id)
            return [dict(t) for t in produced[artist_id]]

        self.hide("artist", "5")  # watched (followed) artist
        self.hide("artist", "9")  # credited artist only
        self.hide("track", "401")
        with (
            patch.object(home, "_artist_new_tracks", side_effect=new_tracks),
            patch.object(dc, "_public_get", side_effect=AssertionError("no Deezer calls")),
            patch.object(radar_preload, "schedule") as schedule,
        ):
            response = self.client.get("/api/home/release-radar", headers=self.alice_h)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(_ids(response.json()), ["400"])
        # A hidden artist is not even looked up.
        self.assertCountEqual(looked_up, ["3", "4"])
        schedule.assert_called_once()
        self.assertEqual(_ids(schedule.call_args.args[0]), ["400"])
        self.assertEqual(schedule.call_args.kwargs, {"user_id": self.alice.id})


class PlaylistRecommendationFilterTests(HiddenApiTestCase):
    def test_playlist_recommendations_drop_hidden_tracks_and_artists(self) -> None:
        with self.SessionFactory() as db:
            playlist = Playlist(user_id=self.alice.id, name="Mine", is_public=False)
            db.add(playlist)
            db.commit()
            playlist_id = playlist.id
        self.hide("track", "400")
        self.hide("artist", "2")
        with patch.object(
            deezer_discovery, "playlist_recommendations",
            return_value=[dict(t) for t in POOL],
        ):
            response = self.client.get(
                f"/api/playlists/{playlist_id}/recommendations", headers=self.alice_h
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(_ids(response.json()), ["100", "300"])
        self.assertIs(playlists.deezer_discovery, deezer_discovery)


class HiddenSchemaTests(unittest.TestCase):
    def test_table_has_unique_user_kind_item(self) -> None:
        engine = memory_engine()
        Session = sessionmaker(bind=engine)
        with Session() as db:
            user = User(email="x@example.test", password_hash="x", is_approved=True)
            db.add(user)
            db.commit()
            db.add(HiddenRecommendation(user_id=user.id, kind="track", item_id="1", title="t"))
            db.commit()
            db.add(HiddenRecommendation(user_id=user.id, kind="track", item_id="1", title="t"))
            with self.assertRaises(IntegrityError):
                db.commit()
            db.rollback()
            db.add(HiddenRecommendation(user_id=user.id, kind="artist", item_id="1", title="a"))
            db.commit()
            self.assertEqual(
                db.scalar(select(func.count()).select_from(HiddenRecommendation)), 2
            )
        engine.dispose()


if __name__ == "__main__":
    unittest.main()
