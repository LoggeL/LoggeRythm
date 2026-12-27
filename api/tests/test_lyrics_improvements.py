"""Tests for lrclib accuracy (album/duration/instrumental/plain) and word-level karaoke lyrics."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import requests
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from support import file_engine, use_sessions
from app.auth import create_token
from app.db.models import StoredLyrics, User
from app.main import app
from app.routers import lyrics as lyrics_router
from app.services import groq


def groq_response(status: int, content: bytes, retry_after: str | None = None) -> requests.Response:
    response = requests.Response()
    response.status_code = status
    response._content = content
    if retry_after is not None:
        response.headers["Retry-After"] = retry_after
    return response


class LyricsImprovementsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = file_engine(Path(self.tmp.name) / "lyrics.db")
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            self.user = User(email="u@example.test", password_hash="x", is_approved=True)
            db.add(self.user)
            db.commit()
            db.refresh(self.user)

        use_sessions(self, self.SessionFactory)
        self.client = TestClient(app)
        self.headers = {"Cookie": f"sf_session={create_token(self.user.id)}"}
        self.audio = Path(self.tmp.name) / "sample.mp3"
        self.audio.write_bytes(b"fixture")

    def tearDown(self) -> None:
        self.client.close()
        self.engine.dispose()
        self.tmp.cleanup()

    def _lyrics(self, track: str, variant: str = "default"):
        return self.client.get(
            "/api/lyrics",
            params={"artist": "Juul Exler", "title": "ABYSS", "album": "ABYSS",
                    "duration_sec": 221, "deezer_id": track, "variant": variant},
            headers=self.headers,
        )

    def test_quota_stops_other_uploads_but_not_lyrics_then_recovers(self) -> None:
        blocked = groq_response(429, json.dumps({"error": {
            "message": "organization org_private on requests per day (RPD). Please try again in 14m24s. Upgrade today.",
            "code": "rate_limit_exceeded",
        }}).encode())
        success = groq_response(200, b'{"words":[{"word":"Hi", "start":1, "end":2}]}')
        with (
            patch.object(groq, "_cooldown_until", 0.0),
            patch.object(groq, "time") as clock,
            patch.object(groq, "GROQ_API_KEY", "unit-test-key"),
            patch.object(lyrics_router, "_fetch", return_value={"lines": None}) as fetch,
            patch.object(lyrics_router.karaoke_service, "vocal_stem_path", return_value=None),
            patch.object(lyrics_router.storage, "materialize", return_value=str(self.audio)) as materialize,
            patch.object(groq.requests, "post", side_effect=[blocked, success]) as post,
            self.assertLogs("app", "WARNING") as logs,
        ):
            clock.monotonic.return_value = 100.0
            first = self._lyrics("2557076122")
            self.assertEqual(first.status_code, 429)
            self.assertEqual(first.headers["Retry-After"], "864")
            self.assertIn("Groq", first.json()["detail"])
            self.assertIn("Tageslimit", first.json()["detail"])
            self.assertNotIn("org_private", first.text)
            self.assertNotIn("Upgrade", first.text)
            with self.SessionFactory() as db:
                self.assertIsNone(db.get(StoredLyrics, "2557076122"))
            clock.monotonic.return_value = 110.2
            fetch.return_value = {"lines": [{"t": 1.0, "text": "Hi"}],
                                  "synced": True, "source": "lrclib"}
            self.assertEqual(self._lyrics("10").json()["source"], "lrclib")
            self.assertTrue(self._lyrics("10").json()["cached"])
            for variant in ("ai", "words"):
                second = self._lyrics("10", variant)
                self.assertEqual(second.status_code, 429)
                self.assertEqual(second.headers["Retry-After"], "854")
                self.assertEqual(second.json(), first.json())
            self.assertEqual(self._lyrics("11", "ai").status_code, 429)
            self.assertEqual(post.call_count, 1)
            self.assertEqual(materialize.call_count, 1)
            clock.monotonic.return_value = 964.0
            fetch.return_value = {"lines": None}
            self.assertEqual(self._lyrics("2557076122").json()["lines"][0]["text"], "Hi")
            self.assertTrue(self._lyrics("2557076122").json()["cached"])
            self.assertEqual(post.call_count, 2)
        self.assertEqual(len(logs.output), 4)
        self.assertIn("deezer_id=2557076122", logs.output[0])
        self.assertIn("metric=RPD", logs.output[0])
        self.assertIn("source=upstream retry_after_sec=864", logs.output[0])
        self.assertIn("source=cooldown", logs.output[-1])
        self.assertNotIn("org_private", str(logs.output))

    def test_header_wins_and_concurrent_quota_responses_cannot_shorten_wait(self) -> None:
        with patch.object(groq, "_cooldown_until", 0.0), patch.object(groq, "time") as clock:
            clock.monotonic.return_value = 10.0
            first = groq._rate_limit(groq_response(429, b"Try again in 14m24s.", "9.1"))
            self.assertEqual(first.retry_after_sec, 10)
            clock.monotonic.return_value = 11.0
            second = groq._rate_limit(groq_response(429, b"", "2"))
            self.assertEqual(second.retry_after_sec, 9)
            clock.monotonic.return_value = 21.0
            self.assertIsNone(groq._rate_limit(groq_response(429, b"")).retry_after_sec)

    def test_empty_and_failed_responses_log_once_never_cache_and_allow_explicit_retry(self) -> None:
        failures = (
            groq_response(204, b""),
            groq_response(200, b"   "),
            groq_response(200, b"{}"),
            groq_response(200, b'{"words":[]}'),
            groq_response(200, b'{"words":[{"word":" "}]}'),
            groq_response(200, b"not-json"),
            groq_response(403, b'{"message":"org_private"}'),
        )
        success = groq_response(200, b'{"words":[{"word":"Hi", "start":1, "end":2}]}')
        with (
            patch.object(groq, "GROQ_API_KEY", "unit-test-key"),
            patch.object(lyrics_router, "_fetch", return_value={"lines": None}),
            patch.object(lyrics_router.karaoke_service, "vocal_stem_path", return_value=str(self.audio)),
            patch.object(groq.requests, "post", side_effect=[*failures, success]) as post,
        ):
            for index, bad in enumerate(failures):
                with self.subTest(index=index), self.assertLogs("app", "ERROR") as logs:
                    response = self._lyrics("42")
                    self.assertEqual(response.status_code, 500)
                    self.assertIn("Groq", response.json()["detail"])
                    self.assertNotIn("org_private", response.text)
                    self.assertEqual(len(logs.output), 1)
                    self.assertIn("deezer_id=42 model=", logs.output[0])
                    self.assertNotIn("org_private", logs.output[0])
                    with self.SessionFactory() as db:
                        self.assertIsNone(db.get(StoredLyrics, "42"))
            self.assertEqual(self._lyrics("42").status_code, 200)
            self.assertTrue(self._lyrics("42").json()["cached"])
            self.assertEqual(post.call_count, len(failures) + 1)

    def test_timestamp_only_provider_text_does_not_mask_plain_lyrics(self) -> None:
        result = lyrics_router._lrclib_entry_to_result({
            "syncedLyrics": "[00:01.00] \n[00:02.00]", "plainLyrics": "First line",
        })
        self.assertEqual(result["source"], "lrclib-plain")

    def test_lrclib_empty_success_is_a_provider_failure_not_a_transcription_request(self) -> None:
        for payload in (None, {}, [], {"plainLyrics": ["invalid"]}, {"syncedLyrics": 5},
                        {"instrumental": "yes", "plainLyrics": None}):
            provider = Mock(status_code=200)
            provider.json.return_value = payload
            with (
                self.subTest(payload=payload),
                patch.object(lyrics_router.requests, "get", return_value=provider) as fetch,
                patch.object(lyrics_router.groq, "configured", return_value=True),
                patch.object(lyrics_router, "_groq_transcription") as transcribe,
                self.assertLogs("app", "ERROR"),
            ):
                response = self._lyrics("42")
                self.assertEqual(response.status_code, 500)
                self.assertIn("lrclib", response.json()["detail"])
                fetch.assert_called_once()
                transcribe.assert_not_called()

    def test_bad_search_entries_do_not_trigger_transcription(self):
        broken = Mock(status_code=200)
        broken.json.return_value = [{"plainLyrics": {"error": "bad response"}}]
        with (
            patch.object(lyrics_router.requests, "get", side_effect=[Mock(status_code=404), broken]),
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(lyrics_router, "_groq_transcription") as transcribe,
            self.assertLogs("app", "ERROR"),
        ):
            response = self._lyrics("42")
            self.assertEqual(response.status_code, 500)
            self.assertIn("lrclib", response.json()["detail"])
            transcribe.assert_not_called()

    def test_lrclib_get_forwards_album_and_duration_params(self) -> None:
        get_resp = Mock(status_code=200)
        get_resp.json.return_value = {
            "syncedLyrics": "[00:05.50]Hello world\n[00:10.00]Second line",
            "instrumental": False,
        }
        with patch.object(lyrics_router.requests, "get", return_value=get_resp) as mock_get:
            resp = self.client.get(
                "/api/lyrics",
                params={
                    "artist": "Daft Punk",
                    "title": "Instant Crush",
                    "album": "Random Access Memories",
                    "duration_sec": 337,
                    "deezer_id": "1001",
                },
                headers=self.headers,
            )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data["synced"])
        self.assertFalse(data["instrumental"])
        self.assertEqual(data["source"], "lrclib")
        self.assertEqual(len(data["lines"]), 2)
        sent_params = mock_get.call_args.kwargs["params"]
        self.assertEqual(sent_params["album_name"], "Random Access Memories")
        self.assertEqual(sent_params["duration"], 337)

    def test_instrumental_track_persisted_and_skips_groq(self) -> None:
        get_resp = Mock(status_code=200)
        get_resp.json.return_value = {
            "syncedLyrics": None,
            "plainLyrics": None,
            "instrumental": True,
        }
        with (
            patch.object(lyrics_router.requests, "get", return_value=get_resp) as mock_get,
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(
                lyrics_router,
                "_groq_transcription",
                side_effect=AssertionError("Groq must not be called for instrumental tracks"),
            ),
        ):
            r1 = self.client.get(
                "/api/lyrics",
                params={"artist": "Boards of Canada", "title": "Roygbiv", "deezer_id": "2002"},
                headers=self.headers,
            )
        self.assertEqual(r1.status_code, 200)
        body = r1.json()
        self.assertTrue(body["instrumental"])
        self.assertEqual(body["lines"], [])
        self.assertFalse(body["synced"])
        self.assertFalse(body["ai_generated"])
        mock_get.assert_called_once()

        # Verify persisted row serves cached instrumental result without hitting network
        with self.SessionFactory() as db:
            row = db.get(StoredLyrics, "2002")
            self.assertIsNotNone(row)
            self.assertTrue(row.instrumental)

        with patch.object(lyrics_router.requests, "get", side_effect=AssertionError("should use DB cache")):
            r2 = self.client.get(
                "/api/lyrics",
                params={"artist": "Boards of Canada", "title": "Roygbiv", "deezer_id": "2002"},
                headers=self.headers,
            )
        self.assertEqual(r2.status_code, 200)
        self.assertTrue(r2.json()["instrumental"])
        self.assertTrue(r2.json()["cached"])

    def test_plain_lyrics_returned_without_groq_fallback(self) -> None:
        get_resp = Mock(status_code=200)
        get_resp.json.return_value = {
            "syncedLyrics": None,
            "plainLyrics": "First verse\n\nSecond verse",
            "instrumental": False,
        }
        with (
            patch.object(lyrics_router.requests, "get", return_value=get_resp),
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(
                lyrics_router,
                "_groq_transcription",
                side_effect=AssertionError("Should use plainLyrics instead of Groq"),
            ),
        ):
            r = self.client.get(
                "/api/lyrics",
                params={"artist": "Artist", "title": "Ballad", "deezer_id": "3003"},
                headers=self.headers,
            )
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertFalse(body["synced"])
        self.assertFalse(body["instrumental"])
        self.assertEqual(body["source"], "lrclib-plain")
        self.assertEqual(
            body["lines"],
            [{"t": 0.0, "text": "First verse"}, {"t": 0.0, "text": "Second verse"}],
        )

    def test_groq_fallback_persists_word_level_timestamps(self) -> None:
        miss_resp = Mock(status_code=404)
        word_lines = [
            {
                "t": 1.2,
                "text": "Sing along",
                "words": [
                    {"t": 1.2, "end": 1.5, "text": "Sing"},
                    {"t": 1.55, "end": 2.0, "text": "along"},
                ],
            }
        ]
        with (
            patch.object(lyrics_router.requests, "get", return_value=miss_resp),
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(lyrics_router, "_groq_transcription", return_value=word_lines),
        ):
            r1 = self.client.get(
                "/api/lyrics",
                params={"artist": "Indie", "title": "Rare", "deezer_id": "4004"},
                headers=self.headers,
            )
        self.assertEqual(r1.status_code, 200)
        body = r1.json()
        self.assertEqual(body["source"], groq.LYRICS_SOURCE)
        self.assertEqual(body["lines"][0]["words"][1]["end"], 2.0)
        self.assertTrue(body["synced"])

        # Cached read preserves word-level timestamps
        r2 = self.client.get(
            "/api/lyrics",
            params={"artist": "Indie", "title": "Rare", "deezer_id": "4004"},
            headers=self.headers,
        )
        self.assertEqual(r2.status_code, 200)
        self.assertTrue(r2.json()["cached"])
        self.assertTrue(r2.json()["synced"])
        self.assertEqual(r2.json()["lines"], word_lines)


if __name__ == "__main__":
    unittest.main()
