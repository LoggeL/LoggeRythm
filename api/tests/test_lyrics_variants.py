from __future__ import annotations

import asyncio
import json
import threading
import unittest
from unittest import mock

from fastapi import FastAPI
from sqlalchemy.orm import Session

from support import memory_engine
from app import main
from app.auth import get_current_user
from app.db.models import StoredLyrics, User
from app.db.session import get_db
from app.routers import lyrics as lyrics_router
from app.services import lyrics_jobs
from app.services.karaoke import ASR_SOURCE


async def _asgi_get(api: FastAPI, path: str, query: str) -> tuple[int, bytes]:
    messages: list[dict[str, object]] = []

    async def receive() -> dict[str, object]:
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query.encode(),
        "headers": [],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }
    await api(scope, receive, send)

    status = 0
    body = b""
    for message in messages:
        if message["type"] == "http.response.start":
            status = int(message["status"])
        elif message["type"] == "http.response.body":
            body += message.get("body", b"")
    return status, body


class LyricsVariantTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()

        self.api = FastAPI()
        self.api.include_router(lyrics_router.router)

        def override_db():
            with Session(self.engine) as session:
                yield session

        self.api.dependency_overrides[get_db] = override_db
        self.api.dependency_overrides[get_current_user] = lambda: User(
            email="listener@example.test",
            password_hash="unused",
            display_name="Listener",
            is_approved=True,
        )

    def tearDown(self) -> None:
        self.engine.dispose()

    def _get(self, query: str) -> tuple[int, dict]:
        status, body = asyncio.run(_asgi_get(self.api, "/api/lyrics", query))
        return status, json.loads(body)

    def _seed(self, **overrides: object) -> None:
        row = StoredLyrics(
            deezer_id="42",
            lines_json=json.dumps([{"t": 1.0, "text": "hello"}]),
            synced=True,
            source="lrclib",
            ai_generated=False,
        )
        for key, value in overrides.items():
            setattr(row, key, value)
        with Session(self.engine) as session:
            session.merge(row)
            session.commit()

    def test_ai_variant_requires_deezer_id(self) -> None:
        status, body = self._get("artist=a&title=b&variant=ai")
        self.assertEqual(status, 400)
        self.assertIn("deezer_id", body["detail"])

    def test_ai_variant_rejects_unknown_value(self) -> None:
        status, _ = self._get("artist=a&title=b&deezer_id=42&variant=nope")
        self.assertEqual(status, 422)

    def test_ai_variant_returns_cached_ai_primary(self) -> None:
        self._seed(
            lines_json=json.dumps([{"t": 2.0, "text": "ai line"}]),
            synced=False,
            source=ASR_SOURCE,
            ai_generated=True,
        )
        status, body = self._get("artist=a&title=b&deezer_id=42&variant=ai")
        self.assertEqual(status, 200)
        self.assertTrue(body["cached"])
        self.assertTrue(body["ai_generated"])
        self.assertEqual(body["lines"], [{"t": 2.0, "text": "ai line"}])

    def test_ai_variant_returns_cached_whisper_columns(self) -> None:
        self._seed(
            whisper_lines_json=json.dumps([{"t": 3.0, "text": "whisper"}]),
            whisper_source=ASR_SOURCE,
        )
        status, body = self._get("artist=a&title=b&deezer_id=42&variant=ai")
        self.assertEqual(status, 200)
        self.assertTrue(body["cached"])
        self.assertTrue(body["ai_generated"])
        self.assertEqual(body["source"], ASR_SOURCE)
        self.assertEqual(body["lines"], [{"t": 3.0, "text": "whisper"}])
        self.assertTrue(body["synced"])

    def test_cached_versions_stay_visible_until_the_new_words_are_committed(self) -> None:
        old = json.dumps([{"t": 2.0, "text": "line without words"}])
        redone = json.loads(self._heard("new", 2.0))
        for source in ("groq", "groq-word-v2", "groq-word-v3", "groq-word-v4", "karaoke-groq-vocal"):
            for variant in ("default", "ai", "secondary"):
                with self.subTest(source=source, variant=variant):
                    if variant == "secondary":
                        self._seed(whisper_lines_json=old, whisper_source=source)
                    else:
                        self._seed(lines_json=old, source=source, ai_generated=True)
                    ready = threading.Event()
                    release = threading.Event()
                    jobs = []

                    def recognize(*args, **kwargs):
                        jobs.append(kwargs["job"])
                        ready.set()
                        self.assertTrue(release.wait(5))
                        return redone

                    query = "artist=a&title=b&deezer_id=42&variant=" + ("ai" if variant == "secondary" else variant)
                    with (
                        mock.patch.object(lyrics_jobs, "configured", return_value=True),
                        mock.patch.object(lyrics_router, "_fetch", side_effect=AssertionError("cache hit")),
                        mock.patch.object(lyrics_jobs, "transcribe", side_effect=recognize) as worker,
                    ):
                        try:
                            status, body = self._get(query)
                            self.assertEqual(status, 200)
                            self.assertTrue(ready.wait(5))
                            self.assertEqual(body["lines"], json.loads(old))
                            self.assertIn(body["transcription"]["state"], ("queued", "processing"))
                            self.assertEqual(self._get(query)[1]["source"], source)
                        finally:
                            release.set()
                            for job in jobs:
                                job.future.result(timeout=5)
                        worker.assert_called_once()
                    status, body = self._get(query)
                    self.assertEqual(status, 200)
                    self.assertEqual(body["lines"], redone)
                    self.assertEqual(body["source"], ASR_SOURCE)
                    self.assertNotIn("transcription", body)
                    with Session(self.engine) as session:
                        row = session.get(StoredLyrics, "42")
                        if variant == "secondary":
                            self.assertEqual(row.source, "lrclib")
                            self.assertEqual(row.whisper_source, ASR_SOURCE)
                        else:
                            self.assertEqual(row.source, ASR_SOURCE)
                            self.assertEqual(json.loads(row.lines_json), redone)

    def test_ai_variant_fails_loud_when_engine_unconfigured(self) -> None:
        self._seed()  # provider lyrics exist, but no whisper cache
        with mock.patch.object(lyrics_jobs, "configured", return_value=False):
            status, body = self._get("artist=a&title=b&deezer_id=42&variant=ai")
        self.assertEqual(status, 503)
        self.assertIn("Gesangserkennung", body["detail"])

    def test_ai_variant_transcribes_and_persists_next_to_primary(self) -> None:
        self._seed()
        transcribed = json.loads(self._heard("hello", 0.5))
        with (
            mock.patch.object(lyrics_jobs, "configured", return_value=True),
            mock.patch.object(
                lyrics_jobs, "transcribe", return_value=transcribed
            ),
        ):
            status, body = self._get("artist=a&title=b&deezer_id=42&variant=ai")
        self.assertEqual(status, 200)
        self.assertTrue(body["ai_generated"])
        self.assertTrue(body["synced"])
        self.assertEqual(body["lines"], transcribed)

        with Session(self.engine) as session:
            row = session.get(StoredLyrics, "42")
            assert row is not None
            # Primary (provider) lyrics stay untouched.
            self.assertEqual(row.source, "lrclib")
            self.assertFalse(row.ai_generated)
            self.assertEqual(json.loads(row.whisper_lines_json), transcribed)
            self.assertEqual(row.whisper_source, ASR_SOURCE)

    def test_empty_transcription_is_retryable_and_never_persisted(self) -> None:
        with (
            mock.patch.object(lyrics_jobs, "configured", return_value=True),
            mock.patch.object(lyrics_jobs, "transcribe", return_value=[]),
        ):
            status, body = self._get("artist=a&title=b&deezer_id=42&variant=ai")
        self.assertEqual(status, 500)
        self.assertIn("Gesang", body["detail"])
        with Session(self.engine) as session:
            self.assertIsNone(session.get(StoredLyrics, "42"))

    def test_blank_primary_and_secondary_cache_entries_are_repaired_on_demand(self) -> None:
        transcribed = json.loads(self._heard("hello", 1.2))
        with (
            mock.patch.object(lyrics_jobs, "configured", return_value=True),
            mock.patch.object(lyrics_router, "_fetch", return_value={"lines": None}),
            mock.patch.object(lyrics_jobs, "transcribe", return_value=transcribed) as transcribe,
            self.assertLogs("app.routers.lyrics", "WARNING"),
        ):
            for variant in ("default", "ai"):
                self._seed(lines_json="[]", source=ASR_SOURCE, ai_generated=True)
                query = f"artist=a&title=b&deezer_id=42&variant={variant}"
                self.assertEqual(self._get(query)[1]["lines"], transcribed)
                self.assertTrue(self._get(query)[1]["cached"])
            self._seed(whisper_lines_json='[{"t":1,"text":" "}]',
                       whisper_source=ASR_SOURCE)
            query = "artist=a&title=b&deezer_id=42"
            original = self._get(query)[1]
            self.assertEqual(original["source"], "lrclib")
            self.assertNotIn("word_alignment", original)
            self.assertEqual(self._get(query + "&variant=words")[1]["word_alignment"]["aligned_lines"], 1)
            self.assertTrue(self._get(query + "&variant=ai")[1]["cached"])
            self.assertEqual(transcribe.call_count, 3)

    def test_data_migration_marks_stored_transcriptions_as_synced(self) -> None:
        timed = json.dumps([{"t": 2.0, "text": "ai line"}])
        self._seed(deezer_id="1", lines_json=timed, synced=False,
                   source="groq-word-v4", ai_generated=True)
        self._seed(deezer_id="2", lines_json=timed, synced=False,
                   source="groq-word-v2", ai_generated=True)
        self._seed(deezer_id="3", lines_json="[]", synced=False,
                   source="groq-word-v4", ai_generated=True)
        self._seed(deezer_id="4", synced=False, source="lrclib-plain")

        with mock.patch.object(main, "print", create=True):
            main._run_data_migrations(target_engine=self.engine)

        with Session(self.engine) as session:
            synced = {key: session.get(StoredLyrics, key).synced for key in "1234"}
        self.assertEqual(synced, {"1": True, "2": True, "3": False, "4": False})

    def test_default_variant_still_serves_primary_cache(self) -> None:
        self._seed()
        status, body = self._get("artist=a&title=b&deezer_id=42")
        self.assertEqual(status, 200)
        self.assertTrue(body["cached"])
        self.assertFalse(body["ai_generated"])
        self.assertEqual(body["lines"], [{"t": 1.0, "text": "hello"}])

    def _assert_database_does_not_block_api(self, operation: str, variant: str) -> None:
        started = threading.Event()
        release = threading.Event()
        original = getattr(Session, operation)

        def delayed(session, *args, **kwargs):
            started.set()
            if not release.wait(2):
                raise AssertionError(f"Lyrics {operation} blocked the API event loop")
            return original(session, *args, **kwargs)

        @self.api.get("/ping")
        async def ping():
            return {"ok": True}

        async def requests():
            task = asyncio.create_task(_asgi_get(
                self.api, "/api/lyrics", f"artist=a&title=b&deezer_id=42&variant={variant}",
            ))
            try:
                self.assertTrue(await asyncio.to_thread(started.wait, 1))
                self.assertFalse(task.done())
                status, body = await asyncio.wait_for(_asgi_get(self.api, "/ping", ""), 0.5)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), {"ok": True})
                self.assertFalse(task.done())
            finally:
                release.set()
                status, _ = await task
            self.assertEqual(status, 200)

        with (
            mock.patch.object(Session, operation, delayed),
            mock.patch.object(lyrics_jobs, "configured", return_value=True),
            mock.patch.object(lyrics_router, "_fetch", return_value={
                "lines": [{"t": 1.0, "text": "provider"}],
                "synced": True, "source": "lrclib", "ai_generated": False,
            }),
            mock.patch.object(lyrics_jobs, "transcribe", return_value=[
                {"t": 1.0, "text": "AI", "words": [{"text": "AI", "t": 1.0, "end": 1.2}]},
            ]),
        ):
            asyncio.run(requests())

    def test_default_variant_adds_the_stored_word_timings(self) -> None:
        self._seed(whisper_lines_json=self._heard("hello", 1.2),
                   whisper_source=ASR_SOURCE)
        status, body = self._get("artist=a&title=b&deezer_id=42")
        self.assertEqual(status, 200)
        self.assertEqual(body["source"], "lrclib")
        self.assertFalse(body["ai_generated"])
        self.assertEqual(body["lines"], [{
            "t": 1.0, "text": "hello",
            "words": [{"t": 1.2, "end": 1.6, "text": "hello"}],
        }])
        self.assertEqual(body["word_alignment"],
                         {"aligned_lines": 1, "text_lines": 1})

    def test_default_variant_ignores_an_outdated_transcription(self) -> None:
        self._seed(whisper_lines_json=json.dumps([{"t": 3.0, "text": "old"}]),
                   whisper_source="groq-word-v2")
        status, body = self._get("artist=a&title=b&deezer_id=42")
        self.assertEqual(status, 200)
        self.assertEqual(body["lines"], [{"t": 1.0, "text": "hello"}])
        self.assertNotIn("word_alignment", body)

    def test_words_variant_transcribes_once_and_keeps_the_provider_text(self) -> None:
        self._seed()
        transcribed = json.loads(self._heard("Hello!", 1.2))
        with (
            mock.patch.object(lyrics_jobs, "configured", return_value=True),
            mock.patch.object(lyrics_jobs, "transcribe",
                              return_value=transcribed) as transcribe,
        ):
            first = self._get("artist=a&title=b&deezer_id=42&variant=words")
            second = self._get("artist=a&title=b&deezer_id=42&variant=words")
        self.assertEqual(first, second)
        self.assertEqual(first[0], 200)
        self.assertEqual(first[1]["lines"][0]["text"], "hello")
        self.assertEqual(first[1]["lines"][0]["words"],
                         [{"t": 1.2, "end": 1.6, "text": "hello"}])
        self.assertEqual(transcribe.call_count, 1)

    def test_words_variant_needs_stored_timed_provider_lyrics(self) -> None:
        status, _ = self._get("artist=a&title=b&deezer_id=42&variant=words")
        self.assertEqual(status, 404)
        for overrides in ({"synced": False},
                          {"ai_generated": True, "source": ASR_SOURCE}):
            with self.subTest(overrides=overrides):
                self._seed(**{"synced": True, "ai_generated": False,
                              "source": "lrclib", **overrides})
                status, _ = self._get("artist=a&title=b&deezer_id=42&variant=words")
                self.assertEqual(status, 409)

    def test_words_variant_fails_loud_when_engine_unconfigured(self) -> None:
        for overrides in ({}, {"whisper_lines_json": "[]",
                               "whisper_source": "groq-word-v2"}):
            with self.subTest(overrides=overrides):
                self._seed(**overrides)
                with mock.patch.object(lyrics_jobs, "configured", return_value=False):
                    status, body = self._get(
                        "artist=a&title=b&deezer_id=42&variant=words")
                self.assertEqual(status, 503)
                self.assertIn("Gesangserkennung", body["detail"])

    @staticmethod
    def _heard(word: str, start: float) -> str:
        return json.dumps([{"t": start, "text": word, "words": [
            {"t": start, "end": round(start + 0.4, 2), "text": word},
        ]}])

    def test_slow_cached_read_does_not_block_other_api_requests(self) -> None:
        self._seed(whisper_lines_json=json.dumps(
                       [{"t": 3.0, "text": "whisper", "words": []}]),
                   whisper_source=ASR_SOURCE)
        for variant in ("default", "ai"):
            with self.subTest(variant=variant):
                self._assert_database_does_not_block_api("get", variant)

    def test_slow_persistence_does_not_block_other_api_requests(self) -> None:
        # Default writes provider lyrics, then AI writes the separate variant.
        for variant in ("default", "ai"):
            with self.subTest(variant=variant):
                self._assert_database_does_not_block_api("commit", variant)


if __name__ == "__main__":
    unittest.main()
