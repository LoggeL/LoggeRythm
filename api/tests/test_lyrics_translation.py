"""Tests for GET /api/lyrics/translation and the Groq translation service."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.auth import create_token
from app.db.models import StoredLyrics, StoredLyricsTranslation, User
from app.db.session import Base, get_db
from app.main import app
from app.routers import lyrics as lyrics_router
from app.services import lyrics_translation

SYNCED_LINES = [
    {"t": 5.5, "text": "Hello world"},
    {"t": 8.0, "text": ""},
    {"t": 10.0, "text": "Hello world"},
    {"t": 12.25, "text": "Goodbye moon"},
]


def _groq_reply(content: dict, finish_reason: str = "stop") -> Mock:
    response = Mock(status_code=200)
    response.raise_for_status.return_value = None
    response.json.return_value = {
        "choices": [
            {
                "finish_reason": finish_reason,
                "message": {"content": json.dumps(content)},
            }
        ]
    }
    return response


class TranslateLinesTests(unittest.TestCase):
    def setUp(self) -> None:
        patcher_key = patch.object(lyrics_translation, "GROQ_API_KEY", "test-key")
        patcher_model = patch.object(
            lyrics_translation, "GROQ_TRANSLATION_MODEL", "test-model"
        )
        patcher_key.start()
        patcher_model.start()
        self.addCleanup(patcher_key.stop)
        self.addCleanup(patcher_model.stop)

    def test_dedupes_repeats_and_realigns_to_every_source_line(self) -> None:
        texts = [line["text"] for line in SYNCED_LINES]
        reply = _groq_reply(
            {"source_language": "EN", "lines": ["Hallo Welt", "Auf Wiedersehen, Mond"]}
        )
        with patch.object(lyrics_translation.requests, "post", return_value=reply) as post:
            result = lyrics_translation.translate_lines(texts, "de")
        sent = json.loads(post.call_args.kwargs["json"]["messages"][1]["content"])
        self.assertEqual(sent, {"lines": ["Hello world", "Goodbye moon"]})
        self.assertEqual(post.call_args.kwargs["json"]["model"], "test-model")
        self.assertFalse(result.already_in_target)
        self.assertEqual(result.source_language, "en")
        self.assertEqual(
            result.lines,
            ["Hallo Welt", "", "Hallo Welt", "Auf Wiedersehen, Mond"],
        )

    def test_already_in_target_returns_flag_without_lines(self) -> None:
        reply = _groq_reply({"source_language": "de", "lines": []})
        with patch.object(lyrics_translation.requests, "post", return_value=reply):
            result = lyrics_translation.translate_lines(["Hallo Welt"], "de")
        self.assertTrue(result.already_in_target)
        self.assertIsNone(result.lines)

    def test_misaligned_reply_fails_loudly(self) -> None:
        reply = _groq_reply({"source_language": "en", "lines": ["Nur eine"]})
        with patch.object(lyrics_translation.requests, "post", return_value=reply):
            with self.assertRaisesRegex(
                lyrics_translation.GroqTranslationError, "misaligned"
            ):
                lyrics_translation.translate_lines(["One", "Two"], "de")

    def test_truncated_reply_fails_loudly(self) -> None:
        reply = _groq_reply({"source_language": "en", "lines": ["Eins"]}, "length")
        with patch.object(lyrics_translation.requests, "post", return_value=reply):
            with self.assertRaisesRegex(
                lyrics_translation.GroqTranslationError, "stopped early"
            ):
                lyrics_translation.translate_lines(["One"], "de")

    def test_missing_key_fails_loudly(self) -> None:
        with patch.object(lyrics_translation, "GROQ_API_KEY", ""):
            with self.assertRaisesRegex(
                lyrics_translation.GroqTranslationError, "GROQ_API_KEY"
            ):
                lyrics_translation.translate_lines(["One"], "de")


class LyricsTranslationEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.engine = create_engine(
            f"sqlite:///{Path(self.tmp.name) / 'translation.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        with self.SessionFactory() as db:
            user = User(email="t@example.test", password_hash="x", is_approved=True)
            db.add(user)
            db.add(
                StoredLyrics(
                    deezer_id="1001",
                    lines_json=json.dumps(SYNCED_LINES),
                    synced=True,
                    source="lrclib",
                    ai_generated=False,
                )
            )
            db.commit()
            db.refresh(user)
            self.user_id = user.id

        def override_db():
            session = self.SessionFactory()
            try:
                yield session
            finally:
                session.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)
        self.headers = {"Cookie": f"sf_session={create_token(self.user_id)}"}

    def tearDown(self) -> None:
        self.client.close()
        app.dependency_overrides.pop(get_db, None)
        self.engine.dispose()
        self.tmp.cleanup()

    def _get(self, **params):
        return self.client.get(
            "/api/lyrics/translation", params=params, headers=self.headers
        )

    def test_translates_keeps_timestamps_and_caches(self) -> None:
        translation = lyrics_translation.LyricsTranslation(
            source_language="en",
            already_in_target=False,
            lines=["Hallo Welt", "", "Hallo Welt", "Auf Wiedersehen, Mond"],
            model="test-model",
        )
        with (
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(
                lyrics_router.lyrics_translation,
                "translate_lines",
                return_value=translation,
            ) as translate,
        ):
            first = self._get(deezer_id="1001", lang="de")
            second = self._get(deezer_id="1001", lang="de")

        self.assertEqual(first.status_code, 200, first.text)
        body = first.json()
        self.assertFalse(body["cached"])
        self.assertFalse(body["already_in_target"])
        self.assertEqual(body["source_language"], "en")
        self.assertEqual(
            [(line["t"], line["text"], line["translation"]) for line in body["lines"]],
            [
                (5.5, "Hello world", "Hallo Welt"),
                (8.0, "", ""),
                (10.0, "Hello world", "Hallo Welt"),
                (12.25, "Goodbye moon", "Auf Wiedersehen, Mond"),
            ],
        )
        self.assertEqual(second.status_code, 200)
        self.assertTrue(second.json()["cached"])
        self.assertEqual(second.json()["lines"], body["lines"])
        translate.assert_called_once_with(
            ["Hello world", "", "Hello world", "Goodbye moon"], "de"
        )

    def test_already_in_target_is_flagged_and_cached(self) -> None:
        translation = lyrics_translation.LyricsTranslation(
            source_language="en",
            already_in_target=True,
            lines=None,
            model="test-model",
        )
        with (
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(
                lyrics_router.lyrics_translation,
                "translate_lines",
                return_value=translation,
            ),
        ):
            response = self._get(deezer_id="1001", lang="en")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["already_in_target"])
        self.assertIsNone(response.json()["lines"])
        with self.SessionFactory() as db:
            row = db.get(StoredLyricsTranslation, ("1001", "en", "default"))
            self.assertIsNotNone(row)
            self.assertIsNone(row.lines_json)

    def test_changed_source_lyrics_invalidate_cached_translation(self) -> None:
        with self.SessionFactory() as db:
            db.add(
                StoredLyricsTranslation(
                    deezer_id="1001",
                    language="de",
                    variant="default",
                    source_hash="stale",
                    source_language="en",
                    already_in_target=False,
                    lines_json=json.dumps(["alt"]),
                    model="old",
                )
            )
            db.commit()
        translation = lyrics_translation.LyricsTranslation(
            source_language="en",
            already_in_target=False,
            lines=["a", "", "a", "b"],
            model="test-model",
        )
        with (
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(
                lyrics_router.lyrics_translation,
                "translate_lines",
                return_value=translation,
            ) as translate,
        ):
            response = self._get(deezer_id="1001", lang="de")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()["cached"])
        translate.assert_called_once()

    def test_missing_groq_key_answers_503(self) -> None:
        with patch.object(lyrics_router.groq, "configured", return_value=False):
            response = self._get(deezer_id="1001", lang="de")
        self.assertEqual(response.status_code, 503)
        self.assertIn("GROQ_API_KEY", response.json()["detail"])

    def test_unknown_track_answers_404(self) -> None:
        response = self._get(deezer_id="999", lang="de")
        self.assertEqual(response.status_code, 404)
        self.assertIn("/api/lyrics", response.json()["detail"])

    def test_ai_variant_without_transcription_answers_404(self) -> None:
        response = self._get(deezer_id="1001", lang="de", variant="ai")
        self.assertEqual(response.status_code, 404)
        self.assertIn("variant=ai", response.json()["detail"])

    def test_unsupported_language_is_rejected(self) -> None:
        response = self._get(deezer_id="1001", lang="xx")
        self.assertEqual(response.status_code, 422)

    def test_groq_failure_surfaces_cause(self) -> None:
        with (
            patch.object(lyrics_router.groq, "configured", return_value=True),
            patch.object(
                lyrics_router.lyrics_translation,
                "translate_lines",
                side_effect=lyrics_translation.GroqTranslationError("HTTP 429"),
            ),
        ):
            response = self._get(deezer_id="1001", lang="de")
        self.assertEqual(response.status_code, 500)
        self.assertIn("HTTP 429", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
