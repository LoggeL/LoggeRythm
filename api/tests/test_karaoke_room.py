"""Only released songs, exact turns, membership and fair ordering in a Karaoke Jam."""
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException, Response
from sqlalchemy.orm import Session

from support import file_engine
from app.db.models import User
from app.party_auth import PartyActor, get_party_actor
from app.routers import party
from app.schemas.karaoke import KaraokeLibraryEntry, KaraokeLibraryResponse
from app.schemas.party import KaraokeCommand, PartyGuestJoin
from app.schemas.track import Track
from app.services.karaoke_room import karaoke


class KaraokeRoomTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.engine = file_engine(Path(directory.name) / "room.db")
        self.addCleanup(self.engine.dispose)
        self.db = Session(self.engine, expire_on_commit=False)
        self.addCleanup(self.db.close)
        self.host = User(email="host@example.test", display_name="Chris",
                         password_hash="x", is_approved=True)
        self.other = User(email="other@example.test", password_hash="x", is_approved=True)
        self.db.add_all([self.host, self.other])
        self.db.commit()
        self.actor = PartyActor(user=self.host)
        self.publish = self.enterContext(patch.object(party.party_bus, "publish"))
        self.preload = self.enterContext(patch.object(party.party_preload, "schedule"))
        self.enterContext(patch.object(karaoke, "list_library", return_value=KaraokeLibraryResponse(
            tracks=[KaraokeLibraryEntry(track=Track(id=str(i), title=f"Test {i}", artist="Ada"))
                    for i in range(1, 6)])))
        self.status = self.enterContext(patch.object(karaoke, "get_status"))
        self.status.return_value.status = "ready"
        self.state = party.create_party(party.PartyCreate(karaoke_ids=["1", "2", "3", "4"]),
                                        self.host, self.db)
        self.code = self.state.code
        self.a, self.b, self.c = [self.join(name) for name in ("Anna", "Ben", "Caro")]

    def join(self, name):
        response = Response()
        party.join_as_guest(self.code, PartyGuestJoin(nickname=name), response, self.db)
        token = response.headers["set-cookie"].split(";", 1)[0].split("=", 1)[1]
        return get_party_actor(self.code, None, token, self.db)

    def act(self, who, verb, target):
        return party.update_karaoke(self.code, KaraokeCommand(action=verb, target=target),
                                     who, self.db).karaoke

    def reject(self, status, *args):
        with self.assertRaises(HTTPException) as ctx:
            self.act(*args)
        self.assertEqual(ctx.exception.status_code, status)
        self.db.rollback()

    def test_round_robin_and_manual_start_survive_reload(self):
        for who, song in [(self.a, "1"), (self.a, "2"), (self.a, "3"), (self.b, "4"), (self.c, "2")]:
            self.act(who, "request", song)
        room = self.act(self.a, "request", "1")
        self.assertEqual([x.singer for x in room.queue], ["Anna", "Ben", "Caro", "Anna", "Anna"])
        self.assertIsNone(room.current)
        self.reject(403, self.b, "start", room.queue[0].id)
        self.reject(409, self.actor, "start", room.queue[1].id)
        started = self.act(self.actor, "start", room.queue[0].id)
        self.assertEqual(started, self.act(self.actor, "start", room.queue[0].id))
        self.assertEqual(started.current.singer, "Anna")
        self.assertEqual(self.act(self.a, "request", "1"), started)
        self.reject(409, self.actor, "start", started.queue[0].id)
        self.reject(403, self.a, "finish", started.current.id)
        self.db.expire_all()
        saved = party.get_party(self.code, self.actor, self.db, require_member=True)
        self.assertEqual(saved.karaoke, started)
        self.assertEqual(saved.tracks, [])
        self.assertEqual(saved.playback_revision, 0)
        self.assertFalse(saved.is_playing)
        ended = self.act(self.actor, "finish", started.current.id)
        self.assertIsNone(ended.current)
        self.assertEqual(ended.queue[0].singer, "Ben")
        self.assertIsNone(self.publish.call_args.args[1].payload["karaoke"]["current"])
        self.preload.assert_not_called()

    def test_prepare_allowlist_and_member_access(self):
        self.assertEqual([s.track_id for s in self.state.karaoke.songs], ["1", "2", "3", "4"])
        self.reject(403, PartyActor(user=self.other), "request", "1")
        self.reject(403, self.a, "request", "5")
        room = self.act(self.b, "request", "1")
        self.status.return_value.status = "preparing"
        self.reject(409, self.actor, "start", room.queue[0].id)
        self.reject(409, self.a, "request", "1")
        self.reject(403, self.c, "remove", room.queue[0].id)
        self.assertFalse(self.act(self.b, "remove", room.queue[0].id).queue)
        with self.assertRaises(HTTPException):
            party.add_track(self.code, Track(id="1"), self.a, self.db)
        with self.assertRaises(HTTPException):
            party.create_party(party.PartyCreate(karaoke_ids=["9"]), self.host, self.db)
        with self.assertRaises(HTTPException):
            party.create_party(party.PartyCreate(karaoke_ids=["1"], tracks=[Track(id="2")]),
                               self.host, self.db)

    def test_removed_singer_and_guest_departure_release_places(self):
        first = self.act(self.a, "request", "1").queue[0]
        self.act(self.actor, "start", first.id)
        self.act(self.a, "request", "3")
        self.act(self.b, "request", "4")
        key = self.a.key
        party.kick_member(self.code, key, self.host, self.db)
        reloaded = party.get_party(self.code, self.actor, self.db, require_member=True)
        self.assertIsNone(reloaded.karaoke.current)
        self.assertEqual([t.singer for t in reloaded.karaoke.queue], ["Ben"])
        self.reject(409, self.actor, "finish", first.id)
        party.leave_party(self.code, self.b, self.db)
        self.assertEqual(self.publish.call_args.args[1].payload["karaoke"]["queue"], [])

    def test_concurrent_taps_do_not_duplicate_or_drop_other_requests(self):
        self.db.commit()
        def send(song):
            with Session(self.engine) as db:
                host = PartyActor(user=db.get(User, self.host.id))
                party.update_karaoke(self.code, KaraokeCommand(action="request", target=song), host, db)
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(send, ["1", "1", "2", "3"]))
        self.db.expire_all()
        room = party.get_party(self.code, self.actor, self.db, require_member=True).karaoke
        self.assertEqual(sorted(t.song.track_id for t in room.queue), ["1", "2", "3"])
