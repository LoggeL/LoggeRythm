import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from support import file_engine, memory_engine
from app.db.models import ImportJob, Playlist, PlaylistTrack, User
from app.routers import resolve as resolve_router
from app.services import import_jobs, spotify, spotify_import

LINK = "https://open.spotify.com/playlist/abc123"


def deezer_track(track_id: str) -> dict:
    return {
        "id": track_id,
        "title": f"Title {track_id}",
        "artist": "Artist",
        "album": "Album",
        "cover": "",
        "duration": 180,
    }


class ImportJobTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.Session = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        self.submitted: list[str] = []
        patches = [
            patch.object(import_jobs, "SessionLocal", self.Session),
            # Run jobs only when a test says so, on the test thread.
            patch.object(import_jobs._executor, "submit", lambda fn, job_id: self.submitted.append(job_id)),
            patch.object(spotify, "is_configured", lambda: True),
            patch.object(import_jobs, "PROGRESS_INTERVAL", 0),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.db = self.Session()
        self.user = self.add_user("owner@example.test")
        self.other = self.add_user("other@example.test")

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def add_user(self, email: str) -> User:
        user = User(email=email, password_hash="unused", is_approved=True)
        self.db.add(user)
        self.db.commit()
        return user

    def spotify_meta(self, count: int, total: int | None = None) -> dict:
        return {
            "type": "playlist",
            "name": "Big Playlist",
            "image": "https://img.test/cover.jpg",
            "total": total if total is not None else count,
            "tracks": [
                {"title": f"Song {i}", "artist": "Artist", "isrc": f"ISRC{i}"}
                for i in range(count)
            ],
        }

    def job(self, job_id: str) -> ImportJob | None:
        with self.Session() as db:
            return db.get(ImportJob, job_id)

    def test_job_runs_in_background_and_stores_result_in_source_order(self) -> None:
        progress: list[tuple[int, int]] = []
        job = import_jobs.start(self.db, self.user, f"  {LINK}  ")
        self.assertEqual(job.status, "queued")
        self.assertEqual(job.url, LINK)
        self.assertEqual(self.submitted, [job.id])

        def match(title, artist, isrc):
            index = int(title.split()[-1])
            return None if index == 2 else deezer_track(f"dz{index}")

        original_write = import_jobs._write

        def spy_write(job_id, **values):
            original_write(job_id, **values)
            if "processed" in values and "status" not in values:
                progress.append((values["processed"], values["matched"]))

        with (
            patch.object(spotify, "resolve", lambda url, limit: self.spotify_meta(4, total=9)),
            patch.object(spotify_import.dc, "match_track", match),
            patch.object(import_jobs, "_write", spy_write),
        ):
            import_jobs._run(job.id)

        stored = self.job(job.id)
        assert stored is not None
        self.assertEqual(stored.status, "done")
        self.assertEqual((stored.total, stored.source_total), (4, 9))
        self.assertEqual((stored.processed, stored.matched), (4, 3))
        self.assertEqual(stored.name, "Big Playlist")
        self.assertIsNotNone(stored.finished_at)
        self.assertEqual(progress[-1], (4, 3))
        result = json.loads(stored.result_json or "")
        self.assertEqual([t["id"] for t in result["tracks"]], ["dz0", "dz1", "dz3"])
        self.assertEqual(result["unmatched"], [{"title": "Song 2", "artist": "Artist"}])

        self.db.expire_all()  # a request would open a fresh session
        detail = resolve_router.get_import_job(job.id, user=self.user, db=self.db)
        self.assertEqual(detail.status, "done")
        assert detail.result is not None
        self.assertEqual(detail.result.matched, 3)
        self.assertEqual(detail.created_at.utcoffset().total_seconds(), 0)

    def test_failed_lookups_are_counted_and_named_instead_of_hidden(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK)

        def match(title, artist, isrc):
            if title == "Song 1":
                raise RuntimeError("Deezer 500")
            return deezer_track(title)

        with (
            patch.object(spotify, "resolve", lambda url, limit: self.spotify_meta(3)),
            patch.object(spotify_import.dc, "match_track", match),
        ):
            import_jobs._run(job.id)

        stored = self.job(job.id)
        assert stored is not None
        self.assertEqual(stored.status, "done")
        self.assertEqual(stored.failed_lookups, 1)
        self.assertIn("Song 1", stored.lookup_error or "")
        self.assertIn("RuntimeError: Deezer 500", stored.lookup_error or "")

    def test_spotify_error_fails_the_job_with_its_cause(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK)

        def missing(url, limit):
            raise spotify.SpotifyNotFound("Spotify-Ressource nicht gefunden.")

        with patch.object(spotify, "resolve", missing):
            import_jobs._run(job.id)

        stored = self.job(job.id)
        assert stored is not None
        self.assertEqual(stored.status, "failed")
        self.assertEqual(stored.error, "Spotify-Ressource nicht gefunden.")
        self.assertIsNone(stored.result_json)

    def test_unexpected_error_fails_the_job_with_type_and_message(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK)

        def broken(url, limit):
            raise KeyError("tracks")

        with patch.object(spotify, "resolve", broken):
            import_jobs._run(job.id)

        stored = self.job(job.id)
        assert stored is not None
        self.assertEqual(stored.status, "failed")
        self.assertIn("KeyError", stored.error or "")

    def test_deleting_a_running_job_stops_matching_and_removes_it(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK)
        first_lookup = threading.Event()
        release = threading.Event()
        calls: list[str] = []

        def slow_match(title, artist, isrc):
            calls.append(title)
            first_lookup.set()
            release.wait(5)
            return deezer_track(title)

        with (
            patch.object(spotify, "resolve", lambda url, limit: self.spotify_meta(200)),
            patch.object(spotify_import.dc, "match_track", slow_match),
        ):
            worker = threading.Thread(target=import_jobs._run, args=(job.id,))
            worker.start()
            self.assertTrue(first_lookup.wait(5))
            resolve_router.delete_import_job(job.id, user=self.user, db=self.db)
            release.set()
            worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertIsNone(self.job(job.id))
        # Only the lookups already running when the job was deleted may finish.
        self.assertLessEqual(len(calls), spotify_import.MATCH_WORKERS)
        self.assertNotIn(job.id, import_jobs._cancelled)

    def test_cancel_after_final_lookup_cannot_create_or_append_to_a_playlist(self) -> None:
        target = Playlist(user_id=self.user.id, name="Existing", revision=7)
        self.db.add(target)
        self.db.commit()
        for options in ({"create_playlist_name": "Cancelled"}, {"target_playlist_id": target.id}):
            with self.subTest(target=options):
                job = import_jobs.start(self.db, self.user, LINK, **options)

                def cancel_before_save(*args, **kwargs):
                    # The matcher already finished, so even an extra cancellation
                    # check after future.result() cannot catch this interleaving.
                    resolved = spotify_import.resolve_link(*args, **kwargs)
                    with self.Session() as db:
                        resolve_router.delete_import_job(
                            job.id, user=self.user, db=db, cancel_only=True
                        )
                    return resolved

                with (
                    patch.object(import_jobs, "PROGRESS_INTERVAL", 0.75),
                    patch.object(spotify, "resolve", return_value=self.spotify_meta(2)),
                    patch.object(spotify_import.dc, "match_track", side_effect=lambda t, a, i: deezer_track(t)),
                    patch.object(import_jobs, "resolve_link", side_effect=cancel_before_save),
                    patch.object(import_jobs.playlist_bus, "publish") as publish,
                ):
                    import_jobs._run(job.id)
                self.assertIsNone(self.job(job.id))
                self.assertNotIn(job.id, import_jobs._cancelled)
                publish.assert_not_called()
                with self.Session() as db:
                    self.assertEqual(list(db.execute(select(Playlist.name, Playlist.revision))), [("Existing", 7)])
                    self.assertEqual(list(db.scalars(select(PlaylistTrack))), [])

    def test_completed_import_rejects_stale_cancel_and_can_still_clear_history(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK, create_playlist_name="Saved")
        with (
            patch.object(spotify, "resolve", return_value=self.spotify_meta(1)),
            patch.object(spotify_import.dc, "match_track", return_value=deezer_track("42")),
            patch.object(import_jobs.playlist_bus, "publish") as publish,
        ):
            import_jobs._run(job.id)
        saved = self.job(job.id)
        self.assertEqual(saved.status, "done")
        publish.assert_called_once_with(saved.created_playlist_id, 1)

        # A stale ORM snapshot and a fresh request with stale UI intent must
        # both reject the cancellation without losing the completed result.
        with self.assertRaises(HTTPException) as stale:
            resolve_router.delete_import_job(job.id, user=self.user, db=self.db)
        self.assertEqual(stale.exception.status_code, 409)
        with self.Session() as db:
            with self.assertRaises(HTTPException) as fresh:
                resolve_router.delete_import_job(job.id, user=self.user, db=db, cancel_only=True)
            self.assertEqual(fresh.exception.status_code, 409)
            self.assertEqual(self.job(job.id).status, "done")
            resolve_router.delete_import_job(job.id, user=self.user, db=db)
        self.assertIsNone(self.job(job.id))
        self.assertEqual(list(self.db.scalars(select(PlaylistTrack.deezer_id))), ["42"])

    def test_failed_save_rolls_back_creation_and_does_not_publish(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK, create_playlist_name="Discard")
        with (
            patch.object(spotify, "resolve", return_value=self.spotify_meta(1)),
            patch.object(spotify_import.dc, "match_track", return_value=deezer_track("42")),
            patch.object(import_jobs, "advance_revision", side_effect=RuntimeError("write rejected")),
            patch.object(import_jobs.playlist_bus, "publish") as publish,
        ):
            import_jobs._run(job.id)
        stored = self.job(job.id)
        self.assertEqual(stored.status, "failed")
        self.assertIn("write rejected", stored.error)
        self.assertIsNone(stored.result_json)
        self.assertIsNone(stored.created_playlist_id)
        self.assertEqual(list(self.db.scalars(select(Playlist))), [])
        self.assertEqual(list(self.db.scalars(select(PlaylistTrack))), [])
        publish.assert_not_called()

    def test_restart_marks_unfinished_jobs_failed(self) -> None:
        running = import_jobs.start(self.db, self.user, LINK)
        queued = import_jobs.start(self.db, self.user, LINK)
        import_jobs._write(running.id, status="running")
        with self.Session() as db:
            done = ImportJob(id="done1", user_id=self.user.id, url=LINK, status="done", result_json="{}")
            db.add(done)
            db.commit()

        self.assertEqual(import_jobs.fail_interrupted(), 2)
        for job_id in (running.id, queued.id):
            stored = self.job(job_id)
            assert stored is not None
            self.assertEqual(stored.status, "failed")
            self.assertEqual(stored.error, import_jobs.INTERRUPTED_ERROR)
        self.assertEqual(self.job("done1").status, "done")

    def test_active_job_limit_and_link_validation_are_enforced_up_front(self) -> None:
        with self.assertRaises(spotify.SpotifyBadLink):
            import_jobs.start(self.db, self.user, "https://example.com/not-spotify")
        for _ in range(import_jobs.MAX_ACTIVE_JOBS_PER_USER):
            import_jobs.start(self.db, self.user, LINK)
        with self.assertRaises(HTTPException) as ctx:
            resolve_router.start_import_job(
                resolve_router.ImportJobCreate(url=LINK), user=self.user, db=self.db
            )
        self.assertEqual(ctx.exception.status_code, 429)
        # Another account is not affected by this user's jobs.
        import_jobs.start(self.db, self.other, LINK)

    def test_concurrent_starts_obey_the_same_per_user_limit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            engine = file_engine(Path(tmp) / "imports.db")
            sessions = sessionmaker(bind=engine, expire_on_commit=False)
            workers = import_jobs.MAX_ACTIVE_JOBS_PER_USER + 5
            ready = threading.Barrier(workers, timeout=10)

            def submit(_):
                with sessions() as db:
                    user = db.get(User, 1)
                    ready.wait()
                    try:
                        return import_jobs.start(db, user, LINK).id
                    except import_jobs.TooManyActiveJobs:
                        return None

            try:
                with sessions.begin() as db:
                    db.add(User(id=1, email="import@example.test", password_hash="x"))
                with ThreadPoolExecutor(max_workers=workers) as pool:
                    results = list(pool.map(submit, range(workers)))
                started = [job_id for job_id in results if job_id is not None]
                self.assertEqual(len(started), import_jobs.MAX_ACTIVE_JOBS_PER_USER)
                self.assertCountEqual(started, self.submitted)
                with sessions() as db:
                    self.assertCountEqual(db.scalars(select(ImportJob.id)), started)
            finally:
                engine.dispose()

    def test_import_cannot_outlive_its_original_account(self):
        for reused in (False, True):
            with self.subTest(id_reused=reused), self.Session() as db:
                if not reused:
                    self.db.delete(self.other)
                    self.db.commit()
                else:
                    db.add(User(id=self.other.id, email="new@example.test", password_hash="x"))
                    db.commit()
                with self.assertRaises(HTTPException) as ctx:
                    resolve_router.start_import_job(
                        resolve_router.ImportJobCreate(url=LINK), user=self.other, db=db
                    )
                self.assertEqual(ctx.exception.status_code, 409)
                self.assertEqual(self.submitted, [])
                self.assertIsNone(db.scalar(select(ImportJob)))

    def test_failed_dispatch_finishes_the_job_and_releases_capacity(self) -> None:
        with (
            patch.object(import_jobs._executor, "submit", side_effect=RuntimeError("pool stopped")),
            self.assertRaises(HTTPException) as ctx,
        ):
            resolve_router.start_import_job(
                resolve_router.ImportJobCreate(url=LINK), user=self.user, db=self.db
            )
        self.assertEqual(ctx.exception.status_code, 503)
        with self.Session() as db:
            job = db.scalars(select(ImportJob)).one()
            self.assertEqual(job.status, "failed")
            self.assertIsNotNone(job.finished_at)
            self.assertIn("Import", job.error)
            with patch.object(import_jobs, "resolve_link") as resolve:
                import_jobs._run(job.id)
                resolve.assert_not_called()
        for _ in range(import_jobs.MAX_ACTIVE_JOBS_PER_USER):
            import_jobs.start(self.db, self.user, LINK)

    def test_worker_crash_cannot_leave_job_active_or_regress_completed_job(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK)
        with (
            patch.object(import_jobs, "_execute", side_effect=ValueError("test crash")),
            patch("builtins.print"),
            self.assertRaisesRegex(ValueError, "test crash"),
        ):
            import_jobs._run(job.id)
        self.assertEqual(self.job(job.id).status, "failed")
        with self.Session.begin() as db:
            db.get(ImportJob, job.id).status = "done"
        with (
            patch.object(import_jobs, "_execute", side_effect=ValueError("after commit")),
            patch("builtins.print"),
            self.assertRaisesRegex(ValueError, "after commit"),
        ):
            import_jobs._run(job.id)
        self.assertEqual(self.job(job.id).status, "done")

    def test_unconfigured_spotify_is_rejected_before_a_job_exists(self) -> None:
        with patch.object(spotify, "is_configured", lambda: False):
            with self.assertRaises(HTTPException) as ctx:
                resolve_router.start_import_job(
                    resolve_router.ImportJobCreate(url=LINK), user=self.user, db=self.db
                )
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertEqual(self.db.scalars(select(ImportJob)).all(), [])

    def test_jobs_are_private_to_their_owner(self) -> None:
        job = import_jobs.start(self.db, self.user, LINK)
        self.assertEqual(
            [j.id for j in resolve_router.list_import_jobs(user=self.other, db=self.db)], []
        )
        for call in (resolve_router.get_import_job, resolve_router.delete_import_job):
            with self.assertRaises(HTTPException) as ctx:
                call(job.id, user=self.other, db=self.db)
            self.assertEqual(ctx.exception.status_code, 404)
        self.assertIsNotNone(self.job(job.id))

    def test_old_finished_jobs_are_pruned_when_a_new_one_starts(self) -> None:
        with self.Session() as db:
            for i in range(import_jobs.KEEP_FINISHED_JOBS_PER_USER + 5):
                db.add(ImportJob(id=f"old{i:02d}", user_id=self.user.id, url=LINK, status="failed"))
            db.commit()
        import_jobs.start(self.db, self.user, LINK)
        with self.Session() as db:
            finished = db.scalars(
                select(ImportJob).where(ImportJob.user_id == self.user.id, ImportJob.status == "failed")
            ).all()
        self.assertEqual(len(finished), import_jobs.KEEP_FINISHED_JOBS_PER_USER)


if __name__ == "__main__":
    unittest.main()
