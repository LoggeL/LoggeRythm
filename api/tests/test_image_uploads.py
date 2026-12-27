import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy.orm import sessionmaker

from support import memory_engine, use_sessions
from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import Playlist, User
from app.main import app
from app.routers import playlists, profile
from app.uploads import MAX_IMAGE_UPLOAD_BYTES


def image_bytes(color, fmt="PNG"):
    data = io.BytesIO()
    Image.new("RGB", (2, 2), color).save(data, format=fmt)
    return data.getvalue()


class ImageUploadTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.avatars = Path(temp, "avatars")
        self.covers = Path(temp, "covers")
        self.enterContext(patch.object(profile, "_AVATARS_DIR", str(self.avatars)))
        self.enterContext(patch.object(playlists, "_COVERS_DIR", str(self.covers)))
        self.publish = self.enterContext(patch.object(playlists.playlist_bus, "publish"))
        engine = memory_engine()
        self.addCleanup(engine.dispose)
        self.sessions = sessionmaker(bind=engine, expire_on_commit=False)
        use_sessions(self, self.sessions)
        with self.sessions.begin() as db:
            db.add(User(id=1, email="a@example.org", password_hash="x", is_approved=True))
            db.add(Playlist(id=1, name="Test", user_id=1))
        self.client = TestClient(app, headers={"Cookie": f"{SESSION_COOKIE}={create_token(1)}"})
        self.addCleanup(self.client.close)

    def upload(self, path, data, mime="image/png"):
        return self.client.put(path, files={"file": ("file", data, mime)})

    def test_two_changes_within_a_second_update_both_urls_and_files(self):
        self.assertEqual(self.client.get("/api/users/1/avatar").status_code, 404)
        with patch("os.path.getmtime", return_value=1234567.5):
            for path, key in (("/api/me/avatar", "avatar_url"), ("/api/playlists/1/cover", "cover_url")):
                first = self.upload(path, image_bytes("blue"))
                self.assertEqual(first.status_code, 200, first.text)
                latest = image_bytes("red")
                second = self.upload(path, latest)
                self.assertEqual(second.status_code, 200, second.text)
                self.assertNotEqual(first.json()[key], second.json()[key])
                self.assertEqual(self.client.get(second.json()[key]).content, latest)
        self.assertEqual(self.publish.call_count, 2)

    def test_corrupt_image_with_valid_prefix_never_replaces_the_original(self):
        original = image_bytes("blue")
        url = self.upload("/api/me/avatar", original).json()["avatar_url"]
        response = self.upload("/api/me/avatar", original[:22])
        self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(self.client.get(url).content, original)
        self.assertEqual([p.name for p in self.avatars.iterdir()], ["1.png"])

    def test_bad_image_or_oversize_upload_leaves_no_files_or_revision_change(self):
        path = "/api/playlists/1/cover"
        with self.sessions() as db:
            original_revision = db.get(Playlist, 1).revision
        for data, mime, status in (
            (b"", "image/png", 400),
            (image_bytes("red"), "image/webp", 400),
            (image_bytes("red"), "text/plain", 400),
            (b"x" * (MAX_IMAGE_UPLOAD_BYTES + 1), "image/png", 413),
        ):
            with self.subTest(mime=mime, size=len(data)):
                self.assertEqual(self.upload(path, data, mime).status_code, status)
        self.assertEqual(list(self.covers.iterdir()), [])
        self.publish.assert_not_called()
        with self.sessions() as db:
            self.assertEqual(db.get(Playlist, 1).revision, original_revision)

    def test_db_failure_restores_old_file_including_on_change_of_format(self):
        for path, key, directory in (
            ("/api/me/avatar", "avatar_url", self.avatars),
            ("/api/playlists/1/cover", "cover_url", self.covers),
        ):
            original = image_bytes("blue")
            url = self.upload(path, original).json()[key]
            self.publish.reset_mock()
            for fmt, mime in (("PNG", "image/png"), ("JPEG", "image/jpeg")):
                with (
                    self.subTest(path=path, fmt=fmt),
                    patch("app.main.print", create=True),
                    patch.object(self.sessions.class_, "commit", side_effect=RuntimeError("db busy")),
                    self.assertRaisesRegex(RuntimeError, "db busy"),
                ):
                    self.upload(path, image_bytes("red", fmt), mime)
                self.assertEqual(self.client.get(url).content, original)
                self.assertEqual([p.name for p in directory.iterdir()], ["1.png"])
                self.publish.assert_not_called()

    def test_notification_failure_after_commit_keeps_new_cover(self):
        self.upload("/api/playlists/1/cover", image_bytes("blue"))
        latest = image_bytes("red", "JPEG")
        with (
            patch("app.main.print", create=True),
            patch.object(playlists.playlist_bus, "publish", side_effect=RuntimeError("publish")),
            self.assertRaisesRegex(RuntimeError, "publish"),
        ):
            self.upload("/api/playlists/1/cover", latest, "image/jpeg")
        with self.sessions() as db:
            url = db.get(Playlist, 1).cover_url
        self.assertEqual(self.client.get(url).content, latest)
        self.assertEqual([p.name for p in self.covers.iterdir()], ["1.jpg"])
