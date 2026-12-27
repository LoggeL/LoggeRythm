"""Two clients updating the same library snapshot must both succeed."""
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.orm import sessionmaker

from support import file_engine, use_sessions
from app.auth import create_token
from app.config import SESSION_COOKIE
from app.db.models import FollowedArtist, HiddenRecommendation, LibraryPin, SavedAlbum, User
from app.main import app


class LibraryWriteTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = file_engine(Path(tmp) / "library.db")
        self.addCleanup(self.engine.dispose)
        self.sessions = sessionmaker(bind=self.engine, expire_on_commit=False)
        use_sessions(self, self.sessions)
        with self.sessions.begin() as db:
            for uid in (1, 2):
                db.add(User(id=uid, email=f"{uid}@example.test", password_hash="x", is_approved=True))
        self.headers = {"Cookie": f"{SESSION_COOKIE}={create_token(1)}"}
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_following_crud_is_private_and_refreshes_metadata(self):
        url = "/api/me/following/artists"
        self.assertEqual(self.client.get(url).status_code, 401)
        self.assertEqual(self.client.get(url + "/contains", headers=self.headers).json(), {})
        for name in ("before", "after"):
            artist = {"id": "42", "name": name, "picture": name + ".jpg"}
            response = self.client.put(url + "/42", headers=self.headers, json=artist)
            self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(self.client.get(url, headers=self.headers).json(), [artist])
        self.assertEqual(self.client.get(
            url + "/contains", headers=self.headers, params={"ids": " 42, 43,,42 "}
        ).json(), {"42": True, "43": False})
        other = {"Cookie": f"{SESSION_COOKIE}={create_token(2)}"}
        self.assertEqual(self.client.get(url, headers=other).json(), [])
        self.assertEqual(self.client.delete(url + "/42", headers=self.headers).status_code, 204)
        self.assertEqual(self.client.get(url, headers=self.headers).json(), [])

    def test_artist_path_and_payload_must_agree(self):
        for path_id, payload_id in (("42", "7"), ("z", "z"), ("7" * 33, "7" * 33)):
            with self.subTest(path_id=path_id):
                response = self.client.put(
                    "/api/me/following/artists/" + path_id,
                    headers=self.headers, json={"id": payload_id, "name": "test"},
                )
                self.assertEqual(response.status_code, 422)
        with self.sessions() as db:
            self.assertEqual(list(db.scalars(select(FollowedArtist))), [])

    def test_concurrent_puts_are_idempotent(self):
        for model, path, body, expected in (
            (FollowedArtist, "following/artists/42", {"id": "42", "name": "Test"}, 204),
            (SavedAlbum, "albums/43", {"title": "Test"}, 204),
            (HiddenRecommendation, "hidden/track/44", {"title": "Test"}, 204),
            (LibraryPin, "library/pins/liked/liked", {}, 200),
        ):
            with self.subTest(table=model.__tablename__):
                ready = threading.Barrier(2, timeout=5)

                def before_insert(_conn, _cursor, statement, *args):
                    if statement.startswith("INSERT INTO " + model.__tablename__ + " "):
                        ready.wait()

                def put(_):
                    return self.client.put("/api/me/" + path, headers=self.headers, json=body)

                event.listen(self.engine, "before_cursor_execute", before_insert)
                try:
                    with ThreadPoolExecutor(max_workers=2) as workers:
                        responses = list(workers.map(put, range(2)))
                finally:
                    event.remove(self.engine, "before_cursor_execute", before_insert)
                self.assertEqual([res.status_code for res in responses], [expected, expected])
                with self.sessions() as db:
                    self.assertEqual(len(db.scalars(select(model)).all()), 1)
