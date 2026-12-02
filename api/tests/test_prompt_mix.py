"""„Mix beschreiben": POST /api/me/prompt-mix with Groq and Deezer mocked."""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import HiddenRecommendation, User
from app.db.session import Base, get_db
from app.main import app
from app.services import deezer_client as dc
from app.services import prompt_mix

PROMPT = "Regenabend mit Indie-Folk"


def _pairs(count: int) -> list[dict]:
    return [{"artist": f"Artist {i}", "title": f"Song {i}"} for i in range(count)]


def _groq_reply(content: object, finish_reason: str = "stop") -> Mock:
    response = Mock(status_code=200)
    response.raise_for_status.return_value = None
    raw = content if isinstance(content, str) else json.dumps(content)
    response.json.return_value = {
        "choices": [{"finish_reason": finish_reason, "message": {"content": raw}}]
    }
    return response


def _hit(track_id: str, artist: str, title: str, *, artist_id: str | None = None) -> dict:
    artist_id = artist_id or f"a-{artist}"
    return {
        "id": track_id,
        "title": title,
        "artist": artist,
        "artist_id": artist_id,
        "artists": [{"id": artist_id, "name": artist}],
        "album": "Album",
        "album_id": f"al-{track_id}",
        "cover": "",
        "duration_sec": 200,
        "isrc": f"DEX{int(track_id):09d}",
    }


class FakeDeezer:
    """``search_tracks_public`` stand-in keyed by (artist, title) of the query."""

    def __init__(self, overrides: dict[tuple[str, str], list[dict]] | None = None):
        self.overrides = overrides or {}
        self.queries: list[str] = []

    def __call__(self, query: str, limit: int = 40, *, enrich: bool = False) -> list[dict]:
        self.queries.append(query)
        artist = query.split('artist:"', 1)[1].split('"', 1)[0]
        title = query.split('track:"', 1)[1].split('"', 1)[0]
        if (artist, title) in self.overrides:
            return self.overrides[(artist, title)]
        index = int(title.rsplit(" ", 1)[1])
        return [_hit(str(1000 + index), artist, title)]


class PromptMixApiTestCase(unittest.TestCase):
    def setUp(self) -> None:
        prompt_mix.reset_for_tests()
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'prompt_mix.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.alice = User(
                email="a@example.test", password_hash="x", display_name="Alice", is_approved=True
            )
            self.bob = User(
                email="b@example.test", password_hash="x", display_name="Bob", is_approved=True
            )
            db.add_all([self.alice, self.bob])
            db.commit()

        def override_db():
            session = self.SessionFactory()
            try:
                yield session
            finally:
                session.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.alice_h = {"Cookie": f"sf_session={create_token(self.alice.id)}"}
        self.bob_h = {"Cookie": f"sf_session={create_token(self.bob.id)}"}
        for name, value in (("GROQ_API_KEY", "test-key"), ("GROQ_MIX_MODEL", "test-model")):
            patcher = patch.object(prompt_mix, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def tearDown(self) -> None:
        app.dependency_overrides.pop(get_db, None)
        prompt_mix.reset_for_tests()
        self.engine.dispose()
        self.tmp.cleanup()

    def mix(self, body: dict | None = None, headers: dict | None = None, *, groq=None, deezer=None):
        groq = groq if groq is not None else _groq_reply({"title": "Regen & Folk", "tracks": _pairs(35)})
        deezer = deezer if deezer is not None else FakeDeezer()
        post = Mock(side_effect=groq) if isinstance(groq, list) else Mock(return_value=groq)
        with patch.object(prompt_mix.requests, "post", post), patch.object(
            prompt_mix.dc, "search_tracks_public", deezer
        ):
            response = self.client.post(
                "/api/me/prompt-mix",
                json=body if body is not None else {"prompt": PROMPT},
                headers=headers or self.alice_h,
            )
        return response, post


class PromptMixFlowTests(PromptMixApiTestCase):
    def test_valid_flow_keeps_model_order_caps_at_30_and_reports_unmatched(self) -> None:
        deezer = FakeDeezer({("Artist 2", "Song 2"): [], ("Artist 5", "Song 5"): []})
        response, post = self.mix({"prompt": f"  {PROMPT}  "}, deezer=deezer)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["title"], "Regen & Folk")
        self.assertEqual(body["prompt"], PROMPT)
        self.assertEqual(body["requested"], 35)
        self.assertEqual(body["matched"], 33)
        self.assertEqual(
            body["unmatched"],
            [{"artist": "Artist 2", "title": "Song 2"}, {"artist": "Artist 5", "title": "Song 5"}],
        )
        expected = [str(1000 + i) for i in range(35) if i not in (2, 5)][:30]
        self.assertEqual([t["id"] for t in body["tracks"]], expected)
        self.assertEqual(body["tracks"][0]["artist"], "Artist 0")
        self.assertIn('artist:"Artist 0" track:"Song 0"', deezer.queries)

        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "test-model")
        self.assertEqual(sent["response_format"], {"type": "json_object"})
        self.assertEqual(json.loads(sent["messages"][1]["content"]), {"description": PROMPT})

    def test_duplicate_recordings_are_merged(self) -> None:
        same = _hit("1001", "Artist 1", "Song 1")
        deezer = FakeDeezer({("Artist 4", "Song 4"): [dict(same, artist="Artist 4", id="1001",
                                                            artists=[{"id": "x", "name": "Artist 4"}])]})
        response, _ = self.mix(deezer=deezer)
        ids = [t["id"] for t in response.json()["tracks"]]
        self.assertEqual(ids.count("1001"), 1)
        self.assertEqual(response.json()["matched"], 35)

    def test_prompt_length_is_validated_after_trimming(self) -> None:
        response, post = self.mix({"prompt": "  ab  "})
        self.assertEqual(response.status_code, 422)
        post.assert_not_called()
        response, _ = self.mix({"prompt": "x" * 201})
        self.assertEqual(response.status_code, 422)

    def test_requires_login(self) -> None:
        response = self.client.post("/api/me/prompt-mix", json={"prompt": PROMPT})
        self.assertEqual(response.status_code, 401)


class PromptMixArtistMatchTests(PromptMixApiTestCase):
    def test_hit_by_another_artist_is_rejected(self) -> None:
        deezer = FakeDeezer(
            {
                # Only a cover by someone else → unmatched.
                ("Artist 1", "Song 1"): [_hit("9001", "Karaoke Band", "Song 1")],
                # Wrong artist first, right artist second → the right one wins.
                ("Artist 3", "Song 3"): [
                    _hit("9003", "Tribute Stars", "Song 3"),
                    _hit("1003", "Artist 3", "Song 3"),
                ],
            }
        )
        response, _ = self.mix(deezer=deezer)
        body = response.json()
        ids = [t["id"] for t in body["tracks"]]
        self.assertNotIn("9001", ids)
        self.assertNotIn("9003", ids)
        self.assertIn("1003", ids)
        self.assertEqual(body["unmatched"], [{"artist": "Artist 1", "title": "Song 1"}])

    def test_artist_normalization_is_unicode_aware(self) -> None:
        cases = [
            ("Beyoncé", "BEYONCE"),
            ("Simon & Garfunkel", "Simon and Garfunkel"),
            ("The Beatles", "Beatles"),
            ("Calvin Harris feat. Rihanna", "Calvin Harris"),
            ("Die Ärzte", "die arzte"),
            ("Straßenjungs", "STRASSENJUNGS"),
        ]
        for requested, hit_artist in cases:
            with self.subTest(requested=requested):
                self.assertTrue(
                    prompt_mix.artist_matches(requested, _hit("1", hit_artist, "x"))
                )
        self.assertFalse(prompt_mix.artist_matches("Calvin Harris", _hit("1", "Calvin", "x")))

    def test_credited_artist_counts_as_a_match(self) -> None:
        hit = _hit("1", "David Guetta", "Titanium")
        hit["artists"].append({"id": "sia", "name": "Sia"})
        self.assertTrue(prompt_mix.artist_matches("Sia", hit))


class PromptMixHiddenTests(PromptMixApiTestCase):
    def test_hidden_tracks_and_artists_are_dropped_per_user(self) -> None:
        with self.SessionFactory() as db:
            now = datetime.now(timezone.utc)
            db.add_all(
                [
                    HiddenRecommendation(user_id=self.alice.id, kind="track", item_id="1000",
                                         title="Song 0", subtitle="", created_at=now),
                    HiddenRecommendation(user_id=self.alice.id, kind="artist", item_id="a-Artist 1",
                                         title="Artist 1", subtitle="", created_at=now),
                ]
            )
            db.commit()
        response, _ = self.mix()
        ids = [t["id"] for t in response.json()["tracks"]]
        self.assertNotIn("1000", ids)
        self.assertNotIn("1001", ids)
        self.assertEqual(ids[0], "1002")
        self.assertEqual(len(ids), 30)
        # Bob shares nothing with Alice's hidden list.
        response, _ = self.mix(headers=self.bob_h)
        self.assertEqual(response.json()["tracks"][0]["id"], "1000")


class PromptMixFailureTests(PromptMixApiTestCase):
    def test_fewer_than_ten_playable_tracks_is_422(self) -> None:
        deezer = FakeDeezer({("Artist %d" % i, "Song %d" % i): [] for i in range(8, 35)})
        response, _ = self.mix(deezer=deezer)
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(response.json()["detail"], "Zu wenige passende Titel gefunden (8 von 35)")
        # A thin result is not cached: the next attempt asks Groq again.
        _, post = self.mix(deezer=deezer)
        post.assert_called_once()

    def test_missing_key_is_503(self) -> None:
        with patch.object(prompt_mix, "GROQ_API_KEY", ""):
            response, post = self.mix()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json()["detail"],
            "KI-Mix ist auf diesem Server nicht eingerichtet (GROQ_API_KEY fehlt)",
        )
        post.assert_not_called()

    def test_malformed_json_fails_loudly(self) -> None:
        response, _ = self.mix(groq=_groq_reply("{not json"))
        self.assertEqual(response.status_code, 500)
        self.assertIn("not JSON", response.json()["detail"])

    def test_groq_http_error_names_the_status(self) -> None:
        import requests

        failing = Mock(status_code=401, text="invalid api key")
        failing.raise_for_status.side_effect = requests.exceptions.HTTPError("401")
        response, _ = self.mix(groq=failing)
        self.assertEqual(response.status_code, 500)
        self.assertIn("HTTP 401: invalid api key", response.json()["detail"])

    def test_deezer_failure_is_not_swallowed(self) -> None:
        def broken(query, limit=40, *, enrich=False):
            raise dc.DeezerClientError("search exploded")

        response, _ = self.mix(deezer=broken)
        self.assertGreaterEqual(response.status_code, 500)
        self.assertIn("search exploded", response.json()["detail"])

    def test_reply_shape_is_validated_field_by_field(self) -> None:
        cases = [
            ({"tracks": _pairs(35)}, "title"),
            ({"title": "x" * 61, "tracks": _pairs(35)}, "title"),
            ({"title": "Mix", "tracks": "Artist 1 - Song 1"}, "tracks"),
            ({"title": "Mix", "tracks": _pairs(5)}, "tracks"),
            ({"title": "Mix", "tracks": _pairs(51)}, "tracks"),
            ({"title": "Mix", "tracks": _pairs(12) + ["Artist - Song"]}, "tracks[12]"),
            ({"title": "Mix", "tracks": _pairs(12) + [{"artist": " ", "title": "x"}]}, "tracks[12].artist"),
            ({"title": "Mix", "tracks": _pairs(12) + [{"artist": "x"}]}, "tracks[12].title"),
        ]
        for content, field in cases:
            with self.subTest(field=field):
                with self.assertRaises(prompt_mix.PromptMixError) as caught:
                    prompt_mix.parse_reply(content)
                self.assertEqual(caught.exception.field, field)

    def test_truncated_reply_is_rejected(self) -> None:
        reply = _groq_reply({"title": "Mix", "tracks": _pairs(35)}, finish_reason="length")
        response, _ = self.mix(groq=reply)
        self.assertEqual(response.status_code, 500)
        self.assertIn("finish_reason='length'", response.json()["detail"])


class PromptMixArtistCapTests(PromptMixApiTestCase):
    def test_more_than_three_tracks_per_artist_are_reported_as_unmatched(self) -> None:
        # The model ignores the cap: six songs by Hozier (spelled two ways,
        # one with a guest), the rest by distinct artists.
        pairs = [{"artist": "Hozier", "title": f"Song {i}"} for i in range(4)]
        pairs += [{"artist": "HOZIER feat. Mavis Staples", "title": "Song 4"}]
        pairs += [{"artist": "Hozier", "title": "Song 5"}]
        pairs += _pairs(35)[6:]
        reply = _groq_reply({"title": "Hozier-Abend", "tracks": pairs})
        deezer = FakeDeezer({
            ("HOZIER feat. Mavis Staples", "Song 4"): [_hit("1004", "Hozier", "Song 4")],
        })
        response, _ = self.mix(groq=reply, deezer=deezer)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        ids = [t["id"] for t in body["tracks"]]
        self.assertEqual(ids[:4], ["1000", "1001", "1002", "1006"])
        self.assertEqual(sum(1 for t in body["tracks"] if t["artist"] == "Hozier"), 3)
        self.assertEqual(
            body["unmatched"],
            [
                {"artist": "Hozier", "title": "Song 3"},
                {"artist": "HOZIER feat. Mavis Staples", "title": "Song 4"},
                {"artist": "Hozier", "title": "Song 5"},
            ],
        )
        self.assertEqual(body["requested"], 35)
        self.assertEqual(body["matched"], 32)
        self.assertEqual(body["matched"] + len(body["unmatched"]), body["requested"])

    def test_cap_applies_before_the_minimum_track_check(self) -> None:
        # 12 suggestions over 3 artists resolve to 12 hits, but only 9 fit the cap.
        pairs = [{"artist": f"Band {i % 3}", "title": f"Song {i}"} for i in range(12)]
        reply = _groq_reply({"title": "Drei Bands", "tracks": pairs})
        response, _ = self.mix(groq=reply)
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(
            response.json()["detail"], "Zu wenige passende Titel gefunden (9 von 12)"
        )
        self.assertEqual(prompt_mix.mix_cache.cache, {})

    def test_cap_counts_the_normalized_primary_artist_of_the_hit(self) -> None:
        pairs = [
            prompt_mix.Pair(artist=name, title=f"Song {i}")
            for i, name in enumerate(["Beyoncé", "Beyonce", "BEYONCÉ", "beyonce"])
        ]
        fake = {
            (p.artist, p.title): [_hit(str(2000 + i), "Beyoncé", p.title)]
            for i, p in enumerate(pairs)
        }
        with patch.object(prompt_mix.dc, "search_tracks_public", FakeDeezer(fake)):
            resolved = prompt_mix.resolve_pairs("Mix", pairs)
        self.assertEqual([t["id"] for t in resolved.tracks], ["2000", "2001", "2002"])
        self.assertEqual(resolved.unmatched, (pairs[3],))
        self.assertEqual(resolved.matched, 3)


class PromptMixAccountDeletionTests(PromptMixApiTestCase):
    def test_account_deletion_drops_the_users_cached_mixes(self) -> None:
        from app.routers.profile import purge_user_account

        self.assertEqual(self.mix()[0].status_code, 200)
        self.assertEqual(self.mix(headers=self.bob_h)[0].status_code, 200)
        self.assertEqual(
            sorted(key[0] for key in prompt_mix.mix_cache.cache), sorted([self.alice.id, self.bob.id])
        )
        with self.SessionFactory() as db:
            purge_user_account(db, db.get(User, self.alice.id))
        self.assertEqual([key[0] for key in prompt_mix.mix_cache.cache], [self.bob.id])

    def test_reused_user_id_does_not_inherit_a_late_cached_mix(self) -> None:
        # A load still in flight during the purge lands under the old
        # account's created_at; the next account with the same id misses it.
        self.assertEqual(self.mix()[0].status_code, 200)
        with self.SessionFactory() as db:
            user = db.get(User, self.alice.id)
            user.created_at = datetime(2030, 1, 1)
            db.commit()
        _, post = self.mix()
        post.assert_called_once()


class PromptMixRateLimitAndCacheTests(PromptMixApiTestCase):
    def test_cache_hit_skips_groq_and_reroll_bypasses_it(self) -> None:
        first, post = self.mix()
        self.assertEqual(first.status_code, 200)
        post.assert_called_once()
        first_seed = post.call_args.kwargs["json"]["seed"]
        first_temperature = post.call_args.kwargs["json"]["temperature"]

        again, post = self.mix({"prompt": "  regenabend   MIT indie-folk "})
        self.assertEqual(again.status_code, 200)
        post.assert_not_called()
        self.assertEqual(again.json()["tracks"], first.json()["tracks"])

        # Bob has his own cache entry.
        _, post = self.mix(headers=self.bob_h)
        post.assert_called_once()

        rerolled, post = self.mix({"prompt": PROMPT, "reroll": True})
        self.assertEqual(rerolled.status_code, 200)
        post.assert_called_once()
        sent = post.call_args.kwargs["json"]
        self.assertNotEqual(sent["temperature"], first_temperature)
        self.assertNotEqual(sent["seed"], first_seed)
        user_message = json.loads(sent["messages"][1]["content"])
        self.assertEqual(len(user_message["avoid"]), 35)
        self.assertEqual(user_message["avoid"][0], {"artist": "Artist 0", "title": "Song 0"})

    def assert_cached_mix_survives(self, first: dict) -> None:
        # The plain request still serves the mix the listener had, without Groq ...
        again, post = self.mix()
        self.assertEqual(again.status_code, 200, again.text)
        post.assert_not_called()
        self.assertEqual(again.json()["tracks"], first["tracks"])
        # ... and the next reroll still avoids its tracks.
        rerolled, post = self.mix({"prompt": PROMPT, "reroll": True})
        self.assertEqual(rerolled.status_code, 200, rerolled.text)
        user_message = json.loads(post.call_args.kwargs["json"]["messages"][1]["content"])
        self.assertEqual(len(user_message["avoid"]), 35)

    def test_reroll_with_too_few_tracks_keeps_the_previous_mix(self) -> None:
        first, _ = self.mix()
        self.assertEqual(first.status_code, 200)
        thin = FakeDeezer({("Artist %d" % i, "Song %d" % i): [] for i in range(8, 35)})
        failed, _ = self.mix({"prompt": PROMPT, "reroll": True}, deezer=thin)
        self.assertEqual(failed.status_code, 422, failed.text)
        self.assert_cached_mix_survives(first.json())

    def test_reroll_with_a_groq_error_keeps_the_previous_mix(self) -> None:
        import requests

        first, _ = self.mix()
        failing = Mock(status_code=503, text="over capacity")
        failing.raise_for_status.side_effect = requests.exceptions.HTTPError("503")
        failed, _ = self.mix({"prompt": PROMPT, "reroll": True}, groq=failing)
        self.assertEqual(failed.status_code, 500, failed.text)
        self.assert_cached_mix_survives(first.json())

    def test_reroll_left_too_thin_by_hidden_tracks_keeps_the_previous_mix(self) -> None:
        first, _ = self.mix()
        # The reroll resolves 35 tracks, but this listener hid all but 8 of the new ones.
        reroll_hits = {
            ("Artist %d" % i, "Song %d" % i): [_hit(str(5000 + i), f"Artist {i}", f"Song {i}")]
            for i in range(35)
        }
        with self.SessionFactory() as db:
            db.add_all([
                HiddenRecommendation(user_id=self.alice.id, kind="track", item_id=str(5000 + i),
                                     title=f"Song {i}", subtitle="", created_at=datetime.now(timezone.utc))
                for i in range(8, 35)
            ])
            db.commit()
        failed, _ = self.mix({"prompt": PROMPT, "reroll": True}, deezer=FakeDeezer(reroll_hits))
        self.assertEqual(failed.status_code, 422, failed.text)
        self.assert_cached_mix_survives(first.json())

    def test_twenty_one_requests_per_hour_hit_the_limit(self) -> None:
        for _ in range(prompt_mix.RATE_LIMIT_REQUESTS):
            response, _ = self.mix()
            self.assertEqual(response.status_code, 200)
        response, post = self.mix()
        self.assertEqual(response.status_code, 429)
        post.assert_not_called()
        retry_after = int(response.headers["Retry-After"])
        self.assertGreater(retry_after, 0)
        self.assertLessEqual(retry_after, prompt_mix.RATE_LIMIT_WINDOW_SEC)
        self.assertIn("Stundenlimit", response.json()["detail"])
        # The limit is per user.
        response, _ = self.mix(headers=self.bob_h)
        self.assertEqual(response.status_code, 200)

    def test_rate_limit_window_slides(self) -> None:
        now = [1000.0]
        limiter = prompt_mix.SlidingWindowRateLimiter(limit=2, window_sec=60, clock=lambda: now[0])
        limiter.acquire(1)
        now[0] += 30
        limiter.acquire(1)
        with self.assertRaises(prompt_mix.PromptMixRateLimited) as caught:
            limiter.acquire(1)
        self.assertEqual(caught.exception.retry_after_sec, 30)
        now[0] += 30
        limiter.acquire(1)


if __name__ == "__main__":
    unittest.main()
