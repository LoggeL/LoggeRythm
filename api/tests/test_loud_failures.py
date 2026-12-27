"""Failures that used to be swallowed are visible, without costing playback."""
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import Response, UploadFile
from PIL import Image
from sqlalchemy.orm import Session
from starlette.datastructures import Headers

from support import memory_engine
from app import main, uploads
from app.db.models import Playlist, User
from app.routers import playlists, profile, radio
from app.services import audio_analysis, deezer, storage
from app.services import deezer_client as dc

SONG = {
    "SNG_ID": "7",
    "SNG_TITLE": "Über Song",
    "ART_NAME": "Artist",
    "ALB_TITLE": "Album",
    "DURATION": "120",
    "TRACK_NUMBER": "3",
    "DISK_NUMBER": 1,
    "ISRC": None,
    "_ALBUM_DATA": {
        "PHYSICAL_RELEASE_DATE": "2008-11-21",
        "DIGITAL_RELEASE_DATE": "2009-01-02",
        "LABEL_NAME": "Label",
        "TRACKS": "12",
    },
}


def frames(song: dict) -> dict[str, str]:
    out = io.BytesIO()
    deezer.writeid3v2(out, song)
    raw = out.getvalue()[10:]
    found = {}
    while raw:
        size = int.from_bytes(raw[4:8], "big")
        found[raw[:4].decode()] = raw[11:10 + size].decode()
        raw = raw[10 + size:]
    return found


class Id3TagTests(unittest.TestCase):
    def test_regular_tags_are_written(self) -> None:
        tags = frames(SONG)
        self.assertEqual(tags["TIT2"], "Über Song")
        self.assertEqual(tags["TRCK"], " 3/12")
        self.assertEqual((tags["TORY"], tags["TYER"], tags["TDAT"]), ("2008", "2009", "2111"))
        self.assertEqual(tags["TPOS"], "1")
        self.assertEqual(tags["TSRC"], "", "a missing ISRC is not the text None")
        out = io.BytesIO()
        deezer.writeid3v1_1(out, SONG)
        self.assertEqual(len(out.getvalue()), 128)
        self.assertEqual(out.getvalue()[126], 3)

    def test_unreadable_tag_is_logged_and_left_out(self) -> None:
        broken = {**SONG, "ART_NAME": {"unexpected": "object"}, "TRACK_NUMBER": "300"}
        with self.assertLogs(deezer.logger, "ERROR") as logs:
            self.assertEqual(frames(broken)["TPE1"], "")
        self.assertIn("Track 7", logs.output[0])
        self.assertIn("ART_NAME", logs.output[0])
        with self.assertLogs(deezer.logger, "ERROR"):
            out = io.BytesIO()
            deezer.writeid3v1_1(out, broken)
        self.assertEqual(out.getvalue()[126], 0, "300 does not fit the one-byte field")


class StorageProbeTests(unittest.TestCase):
    def test_unreadable_audio_is_an_error_not_a_guess(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = os.path.join(tmp, "1.flac")
            with self.assertRaises(FileNotFoundError):
                storage.media_type_for_path(missing)
            with self.assertRaises(FileNotFoundError):
                storage._looks_like_real_audio(missing, 5000)


class FfmpegTests(unittest.TestCase):
    def test_rejected_analysis_can_be_resubmitted(self) -> None:
        with (
            patch.object(audio_analysis._executor, "submit", side_effect=RuntimeError("closed")),
            self.assertRaisesRegex(RuntimeError, "closed"),
        ):
            audio_analysis.schedule_analysis("833", "audio", "meta")
        with (
            patch.object(audio_analysis._executor, "submit", side_effect=lambda run: run()),
            patch.object(audio_analysis, "get_or_analyze") as analyze,
        ):
            audio_analysis.schedule_analysis("833", "audio", "meta")
        analyze.assert_called_once_with("833", "audio", "meta")

    def test_startup_stops_without_ffmpeg(self) -> None:
        with (
            patch.object(main, "validate_runtime_config"),
            patch.object(main, "init_db") as init_db,
            patch.object(audio_analysis.shutil, "which", return_value=None),
            self.assertRaisesRegex(audio_analysis.AudioAnalysisUnavailableError, "ffmpeg"),
        ):
            main._startup()
        init_db.assert_not_called()

    def test_scheduled_analysis_reports_missing_ffmpeg(self) -> None:
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(audio_analysis.shutil, "which", return_value=None),
            patch.object(
                audio_analysis._executor, "submit", side_effect=lambda run: run()
            ),
            self.assertLogs(audio_analysis.logger, "ERROR") as logs,
        ):
            Path(tmp, "1.mp3").write_bytes(b"ID3")
            audio_analysis.schedule_analysis("1", f"{tmp}/1.mp3", f"{tmp}/1.json")
        self.assertIn("ffmpeg", logs.output[0])


class RemoveUploadsTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        for name in ("7.png", "7.jpg", "77.png"):
            (self.directory / name).write_bytes(b"image")

    def names(self) -> list[str]:
        return sorted(path.name for path in self.directory.iterdir())

    def test_only_the_owners_other_files_are_removed(self) -> None:
        uploads.remove_uploads(str(self.directory), "7", str(self.directory / "7.jpg"))
        self.assertEqual(self.names(), ["7.jpg", "77.png"])

    def test_undeletable_file_is_reported_after_the_others_are_gone(self) -> None:
        remove = os.remove
        # Whichever file comes first, so the other one is really still ahead.
        denied: list[str] = []

        def deny_first(path: str) -> None:
            if not denied:
                denied.append(os.path.basename(path))
                raise PermissionError(13, "denied", path)
            remove(path)

        with patch.object(uploads.os, "remove", side_effect=deny_first):
            with self.assertRaisesRegex(RuntimeError, r"denied.*7\.(png|jpg)"):
                uploads.remove_uploads(str(self.directory), "7")
        self.assertEqual(self.names(), sorted([*denied, "77.png"]))


class ImageCleanupTests(unittest.TestCase):
    """The routes that own images really delete the files."""

    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.avatars = Path(directory.name, "avatars")
        self.covers = Path(directory.name, "covers")
        self.avatars.mkdir()
        self.covers.mkdir()
        self.enterContext(patch.object(profile, "_AVATARS_DIR", str(self.avatars)))
        self.enterContext(patch.object(profile, "STORAGE_DIR", directory.name))
        self.enterContext(patch.object(playlists, "_COVERS_DIR", str(self.covers)))
        engine = memory_engine(foreign_keys=True)
        self.addCleanup(engine.dispose)
        self.db = Session(engine)
        self.addCleanup(self.db.close)
        self.user = User(email="user@example.com", password_hash="x", is_approved=True)
        self.db.add(self.user)
        self.db.flush()
        self.lists = [Playlist(user_id=self.user.id, name=name) for name in ("One", "Two")]
        self.db.add_all(self.lists)
        self.db.commit()
        for playlist in self.lists:
            Path(self.covers, f"{playlist.id}.jpg").write_bytes(b"image")

    def covers_left(self) -> list[str]:
        return sorted(path.name for path in self.covers.iterdir())

    def test_deleting_a_playlist_deletes_its_cover(self) -> None:
        gone, kept = self.lists
        playlists.delete_playlist(gone.id, user=self.user, db=self.db)
        self.assertEqual(self.covers_left(), [f"{kept.id}.jpg"])

    def test_a_new_avatar_replaces_one_of_another_type(self) -> None:
        old = self.avatars / f"{self.user.id}.jpg"
        old.write_bytes(b"image")
        data = io.BytesIO()
        Image.new("RGB", (1, 1)).save(data, format="PNG")
        data.seek(0)
        png = UploadFile(data, headers=Headers({"content-type": "image/png"}))
        profile.set_avatar(png, user=self.user, db=self.db)
        self.assertEqual([path.name for path in self.avatars.iterdir()], [f"{self.user.id}.png"])

    def test_playlist_survives_when_its_cover_cannot_be_deleted(self) -> None:
        playlist_id = self.lists[0].id
        original_files = self.covers_left()
        (self.covers / f"{playlist_id}.png").mkdir()
        with (
            patch.object(playlists.playlist_bus, "publish_deleted") as published,
            self.assertRaisesRegex(RuntimeError, rf"{playlist_id}\.png"),
        ):
            playlists.delete_playlist(playlist_id, user=self.user, db=self.db)
        self.db.rollback()
        self.assertIsNotNone(self.db.get(Playlist, playlist_id))
        self.assertEqual(self.covers_left(), sorted([*original_files, f"{playlist_id}.png"]))
        published.assert_not_called()

    def test_commit_failure_restores_images_for_playlist_and_account(self) -> None:
        user_id, playlist_id = self.user.id, self.lists[0].id
        avatar = self.avatars / f"{user_id}.png"
        avatar.write_bytes(b"avatar")
        original_files = self.covers_left()
        for action in ("playlist", "account"):
            with self.subTest(action=action):
                with (
                    patch.object(self.db, "commit", side_effect=RuntimeError("commit failed")),
                    self.assertRaisesRegex(RuntimeError, "commit failed"),
                ):
                    if action == "playlist":
                        playlists.delete_playlist(playlist_id, user=self.user, db=self.db)
                    else:
                        profile.purge_user_account(self.db, self.user)
                self.db.rollback()
                self.assertEqual(self.covers_left(), original_files)
                self.assertEqual(avatar.read_bytes(), b"avatar")
                self.assertEqual([p.read_bytes() for p in self.covers.iterdir()], [b"image"] * 2)

    def test_account_survives_when_one_of_its_images_cannot_be_deleted(self) -> None:
        user_id = self.user.id
        original_files = self.covers_left()
        # A directory cannot be removed like a file.
        (self.avatars / f"{user_id}.png").mkdir()
        (self.avatars / f"{user_id}.jpg").write_bytes(b"image")
        response = Response()
        with self.assertRaisesRegex(ExceptionGroup, "was not deleted") as raised:
            profile.delete_me(response=response, user=self.user, db=self.db)
        self.db.rollback()
        self.assertIn(f"{user_id}.png", str(raised.exception.exceptions[0]))
        self.assertEqual(sorted(path.name for path in self.avatars.iterdir()),
                         [f"{user_id}.jpg", f"{user_id}.png"])
        self.assertEqual(self.covers_left(), original_files)
        self.assertIsNotNone(self.db.get(User, user_id))
        self.assertNotIn("set-cookie", response.headers)

        # Once the cause is gone, a second attempt completes the deletion.
        (self.avatars / f"{user_id}.png").rmdir()
        profile.delete_me(response=response, user=self.user, db=self.db)
        self.assertIsNone(self.db.get(User, user_id))
        self.assertEqual(self.covers_left(), [])
        self.assertEqual(list(self.avatars.iterdir()), [])
        self.assertIn("Max-Age=0", response.headers["set-cookie"])


class DeezerPayloadTests(unittest.TestCase):
    """A changed or broken answer is an error; an empty list is a real result."""

    def setUp(self) -> None:
        self.reset()
        self.addCleanup(self.reset)

    def reset(self) -> None:
        for cache in (dc._charts_flights, dc._genres_flights, dc._artist_albums_flights):
            cache.discard_where(lambda _key: True)

    def test_missing_lists_raise_and_are_not_cached(self) -> None:
        loads = {
            "charts": dc.charts,
            "genres": dc.genres,
            "artist albums": lambda: dc.artist_albums("5"),
            "album tracks": lambda: dc.album_detail("6"),
            "artist radio": lambda: radio._deezer_mix("7", "5"),
            "album genres": lambda: radio._genre_charts("6"),
        }
        for name, load in loads.items():
            with self.subTest(name), patch.object(dc, "_public_get", return_value={"id": 6}) as get:
                for _ in range(2):
                    with self.assertRaises(dc.DeezerClientError):
                        load()
                self.assertEqual(get.call_count, 2)

    def test_empty_lists_stay_empty_results(self) -> None:
        empty = {"id": 6, "data": [], "tracks": {"data": []}, "genres": {"data": []}}
        with patch.object(dc, "_public_get", return_value=empty):
            self.assertEqual(dc.charts(), [])
            self.assertEqual(dc.genres(), [])
            self.assertEqual(dc.artist_albums("5"), [])
            self.assertEqual(dc.album_detail("6")["tracks"], [])
            self.assertEqual(radio._deezer_mix("7", "5"), [])
            self.assertEqual(radio._genre_charts("6"), [])


class DeezerSessionTests(unittest.TestCase):
    def test_a_session_without_arl_is_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "ARL is empty"):
            deezer.init_deezer_session(" ")


if __name__ == "__main__":
    unittest.main()
