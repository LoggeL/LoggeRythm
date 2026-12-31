"""Only synthetic text. A stored result is not permission to search another listener's library."""
import json
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import delete, text
from sqlalchemy.orm import Session

from support import memory_engine
from app.auth import get_current_user
from app.db.models import Like, Play, Playlist, PlaylistTrack, StoredLyrics, User
from app.db.session import get_db
from app.routers import lyrics
from app.services import lyric_search as ls


def body(phrase, time=23.5):
    return json.dumps([{"text": phrase, "t": time}])


class SearchTests(TestCase):
    def setUp(self):
        self.engine = memory_engine()
        self.addCleanup(self.engine.dispose)
        self.db = Session(self.engine, expire_on_commit=False)
        self.addCleanup(self.db.close)
        self.me = User(email="mine@example.test", password_hash="x", display_name="Test")
        self.other = User(email="other@example.test", password_hash="x", display_name="Other")
        self.db.add_all([self.me, self.other])
        self.db.commit()
        self.id = self.me.id
        self.db.add_all([
            Play(user_id=self.id, artist_id="10", artist="Me", title="Night bus", deezer_id="1",
                 duration_sec=180),
            StoredLyrics(deezer_id="1", lines_json=json.dumps([
                {"text": "Der letzte Bus fährt rückwärts durch den Schnee", "t": 29},
                {"text": "Der letzte Bus fährt rückwärts", "t": 83.5},
                {"text": "Der letzte Bus fährt rückwärts", "t": 210},
            ])),
            Like(user_id=self.other.id, deezer_id="2", title="Other"),
            StoredLyrics(deezer_id="2", lines_json=body("Nur du weißt es allein")),
        ])
        self.db.commit()
        ls.install_index(self.engine)
        ls.install_index(self.engine)

    def test_exact_accent_case_refrain_and_bounds(self):
        hit, = ls.search(self.db, self.id, "DER LETZTE bus fahrt RÜCKWÄRTS!")
        self.assertFalse(hit.approximate)
        self.assertEqual(hit.track.title, "Night bus")
        self.assertEqual(hit.highlights, [0, 1, 2, 3, 4])
        self.assertEqual(hit.times, [29, 83.5])
        self.assertEqual(ls.search(self.db, self.id, "Nur du weisst es"), [])
        self.assertEqual(ls.search(self.db, self.other.id, "letzte bus"), [])
        self.assertEqual(ls.search(self.db, self.other.id, "WEISST ES")[0].track.id, "2")

    def test_a_printed_hyphenated_word_is_not_duplicated_or_marked_twice(self):
        self.db.add_all([Like(user_id=self.id, deezer_id="6"),
                         StoredLyrics(deezer_id="6", lines_json=body("Mit der U-Bahn gegen Mitternacht"))])
        self.db.commit()
        hit, = ls.search(self.db, self.id, "mit der u bahn gegen")
        self.assertEqual(hit.excerpt, "Mit der U-Bahn gegen Mitternacht")
        self.assertEqual(hit.highlights, [0, 1, 2, 3])
        self.assertEqual(hit.times, [23.5])

    def test_fuzzy_order_and_distance(self):
        hit, = ls.search(self.db, self.id, "der letzte bus rollt rückwärts")
        self.assertTrue(hit.approximate)
        self.assertEqual(hit.highlights, [0, 1, 2, 4])
        self.assertEqual(hit.times, [29, 83.5])
        self.assertFalse(ls.search(self.db, self.id, "der letzte van rollt rückwärts"))
        self.assertFalse(ls.search(self.db, self.id, "der letzte rollt den schnee"))
        self.assertFalse(ls.search(self.db, self.id, "letzte * OR NEAR"))
        self.assertFalse(ls.search(self.db, self.id, "''''"))

    def test_updates_unsynced_instrumental_and_deletion(self):
        self.db.add_all([Like(user_id=self.id, deezer_id="3"),
                         StoredLyrics(deezer_id="3", lines_json=body("Fünf Löffel für's Krokodil"), synced=False)])
        self.db.commit()
        hit, = ls.search(self.db, self.id, "loffel fürs")
        self.assertEqual(hit.times, [])
        self.db.execute(text("UPDATE stored_lyrics SET lines_json=:raw WHERE deezer_id='3'"),
                        {"raw": body("Sieben neue Sterne")})
        self.db.commit()
        self.assertFalse(ls.search(self.db, self.id, "loffel fürs"))
        self.assertTrue(ls.search(self.db, self.id, "neue sterne"))
        self.db.get(StoredLyrics, "3").instrumental = True
        self.db.commit()
        self.assertFalse(ls.search(self.db, self.id, "neue sterne"))
        self.db.execute(delete(StoredLyrics).where(StoredLyrics.deezer_id == "1"))
        self.db.commit()
        self.assertFalse(ls.search(self.db, self.id, "letzte bus"))

    def test_repeated_plays_resolve_one_latest_personal_row_and_prefer_a_like(self):
        self.db.add_all([Play(user_id=self.id, artist_id="10", artist="Me", title=f"Own {i}",
                              deezer_id="1") for i in range(75)])
        self.db.add(Play(user_id=self.other.id, artist_id="11", artist="Other",
                         title="Other version", deezer_id="1"))
        self.db.commit()
        hit, = ls.search(self.db, self.id, "letzte bus")
        self.assertEqual(hit.track.title, "Own 74")
        self.db.add(Like(user_id=self.id, deezer_id="1", title="Liked version"))
        self.db.commit()
        self.assertEqual(ls.search(self.db, self.id, "letzte bus")[0].track.title, "Liked version")

    def test_playlist_scope_and_loss_of_membership(self):
        playlist = Playlist(user_id=self.id, name="Test")
        self.db.add(playlist)
        self.db.flush()
        self.db.add(PlaylistTrack(playlist_id=playlist.id, deezer_id="2", title="Ours", artist="Us"))
        self.db.commit()
        self.assertEqual(ls.search(self.db, self.id, "du weisst")[0].track.title, "Ours")
        self.db.execute(delete(PlaylistTrack))
        self.db.commit()
        self.assertFalse(ls.search(self.db, self.id, "du weisst"))

    def test_single_word_excerpt_stays_inside_the_matching_line(self):
        hit, = ls.search(self.db, self.id, "Schnee")
        self.assertEqual(hit.excerpt, "durch den Schnee")
        self.assertEqual(hit.highlights, [2])
        self.assertEqual(hit.times, [29])

    def test_cross_line_query_and_missing_word(self):
        self.assertTrue(ls.search(self.db, self.id, "den Schnee der letzte"))
        self.assertTrue(ls.search(self.db, self.id, "der letzte kleine bus fährt rückwärts"))
        self.assertFalse(ls.search(self.db, self.id, "der letzte kleine bus"))

    def test_authenticated_api_no_provider(self):
        app = FastAPI()
        app.include_router(lyrics.router)
        app.dependency_overrides[get_db] = lambda: self.db
        with TestClient(app) as client, patch.object(lyrics, "_lrclib_lookup", side_effect=AssertionError):
            url = "/api/search/lyrics"
            self.assertEqual(client.post(url, json={"q": "letzte bus"}).status_code, 401)
            app.dependency_overrides[get_current_user] = lambda: self.me
            response = client.post(url, json={"q": "letzte bus"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()[0]["times"], [29, 83.5])
            self.assertEqual(client.post(url, json={"q": "test " * 25}).status_code, 422)
