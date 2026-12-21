from datetime import datetime, timezone
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from support import memory_engine
from app.db.models import PartyMember, PartySession, PartyTrack, User
from app.party_auth import PartyActor
from app.routers import party


class PartyQueueTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.db = Session(self.engine)
        self.host = User(email="host@example.test", password_hash="unused")
        self.guest = User(email="guest@example.test", password_hash="unused")
        self.db.add_all([self.host, self.guest])
        self.db.flush()
        self.stamp = datetime(2026, 10, 1, 12, tzinfo=timezone.utc)
        self.session = PartySession(
            code="QATEST",
            host_id=self.host.id,
            current_index=1,
            is_playing=True,
            position_sec=42.0,
            playback_updated_at=self.stamp,
        )
        self.other_session = PartySession(code="OTHER", host_id=self.host.id)
        self.db.add_all([self.session, self.other_session])
        self.db.flush()
        self.first = self.add_track(self.session.code, "42", 0)
        self.current = self.add_track(self.session.code, "42", 1)
        self.last = self.add_track(self.session.code, "77", 2)
        self.foreign = self.add_track(self.other_session.code, "90", 0)
        self.db.commit()
        self.publisher = patch.object(party.party_bus, "publish")
        self.publish = self.publisher.start()
        self.preloader = patch.object(party.party_preload, "schedule")
        self.schedule = self.preloader.start()

    def tearDown(self) -> None:
        self.preloader.stop()
        self.publisher.stop()
        self.db.close()
        self.engine.dispose()

    def add_track(self, code: str, deezer_id: str, position: int) -> PartyTrack:
        track = PartyTrack(
            session_code=code,
            deezer_id=deezer_id,
            title=f"Track {deezer_id}",
            position=position,
        )
        self.db.add(track)
        self.db.flush()
        return track

    def rows(self) -> list[PartyTrack]:
        return list(self.db.scalars(
            select(PartyTrack)
            .where(PartyTrack.session_code == self.session.code)
            .order_by(PartyTrack.position, PartyTrack.id)
        ))

    def remove(self, item_id: int):
        return party.remove_track(self.session.code, item_id, PartyActor(user=self.host), self.db)

    def reorder(self, ids: list[int]):
        return party.reorder_tracks(
            self.session.code, party.OrderUpdate(ids=ids), PartyActor(user=self.host), self.db
        )

    def test_removing_earlier_track_preserves_active_occurrence_and_playback_clock(self):
        self.assertEqual(self.remove(self.first.id).status_code, 204)

        rows = self.rows()
        self.assertEqual([(row.id, row.position) for row in rows], [
            (self.current.id, 0), (self.last.id, 1),
        ])
        self.assertEqual(rows[self.session.current_index].id, self.current.id)
        self.assertEqual(self.session.position_sec, 42.0)
        self.assertEqual(self.session.playback_updated_at.replace(tzinfo=timezone.utc), self.stamp)
        self.assertTrue(self.session.is_playing)

    def test_removing_current_track_selects_next_and_resets_clock(self):
        self.assertEqual(self.remove(self.current.id).status_code, 204)

        self.assertEqual(self.rows()[self.session.current_index].id, self.last.id)
        self.assertEqual(self.session.position_sec, 0.0)
        self.assertGreater(self.session.playback_updated_at.replace(tzinfo=timezone.utc), self.stamp)
        self.assertTrue(self.session.is_playing)

    def test_removing_current_last_track_selects_previous_then_stops_empty_queue(self):
        self.session.current_index = 2
        self.db.commit()
        self.remove(self.last.id)
        self.assertEqual(self.rows()[self.session.current_index].id, self.current.id)
        self.assertEqual(self.session.position_sec, 0.0)

        self.db.expire(self.session, ["tracks"])
        self.remove(self.current.id)
        self.db.expire(self.session, ["tracks"])
        self.remove(self.first.id)

        self.assertEqual(self.rows(), [])
        self.assertEqual(self.session.current_index, -1)
        self.assertFalse(self.session.is_playing)
        self.assertEqual(self.session.position_sec, 0.0)

    def test_auto_dj_picks_are_fetched_before_the_removal_writes(self):
        self.session.auto_dj = True
        self.db.commit()

        def fetch(seed: str) -> list[dict]:
            self.assertEqual(seed, "77")
            self.assertFalse(self.db.in_transaction(), "no transaction during the lookup")
            return [{"id": "500", "title": "Pick", "artist": "DJ"}]

        with patch.object(party.radio_router, "_radio", side_effect=fetch) as radio:
            self.remove(self.current.id)
        radio.assert_called_once()
        self.assertEqual([row.deezer_id for row in self.rows()], ["42", "77", "500"])
        self.assertEqual(self.rows()[self.session.current_index].deezer_id, "77")

    def test_failed_auto_dj_lookup_removes_nothing(self):
        self.session.auto_dj = True
        self.db.commit()
        failure = party.dc.DeezerClientError("radio down")
        with patch.object(party.radio_router, "_radio", side_effect=failure):
            with self.assertRaisesRegex(HTTPException, "radio down"):
                self.remove(self.current.id)
        self.assertEqual(len(self.rows()), 3)
        self.publish.assert_not_called()

    def test_auto_dj_picks_for_a_changed_queue_are_dropped(self):
        self.session.auto_dj = True
        self.db.commit()
        first, current, last = self.first.id, self.current.id, self.last.id

        def reorder_meanwhile(_seed: str) -> list[dict]:
            self.reorder([last, first, current])
            return [{"id": "500", "title": "Pick", "artist": "DJ"}]

        with patch.object(party.radio_router, "_radio", side_effect=reorder_meanwhile):
            self.remove(current)
        self.assertEqual([row.id for row in self.rows()], [last, first])
        self.assertEqual(self.rows()[self.session.current_index].id, first)

    def test_vote_skip_does_not_return_to_the_network_after_writing_picks(self):
        self.session.auto_dj = True
        self.session.current_index = 2
        self.db.add(PartyMember(session_code=self.session.code, user_id=self.host.id))
        self.db.commit()
        pick = [{"id": "500", "title": "Pick", "artist": "DJ"}]
        with patch.object(party.radio_router, "_radio", return_value=pick) as radio:
            result = party.vote_skip_party_track(
                self.session.code, PartyActor(user=self.host), self.db
            )
        self.assertTrue(result.skipped)
        self.assertEqual(result.state.current_index, 3)
        radio.assert_called_once()

    def test_removing_foreign_or_unknown_track_fails_without_mutation(self):
        for item_id in (self.foreign.id, 99999):
            with self.subTest(item_id=item_id):
                with self.assertRaises(HTTPException) as raised:
                    self.remove(item_id)
                self.assertEqual(raised.exception.status_code, 404)
                self.assertEqual(len(self.rows()), 3)
                self.assertEqual(self.session.current_index, 1)
        self.publish.assert_not_called()

    def test_reorder_preserves_active_duplicate_occurrence_and_playback_clock(self):
        self.reorder([self.current.id, self.last.id, self.first.id])

        self.assertEqual(self.session.current_index, 0)
        self.assertEqual([row.id for row in self.rows()], [
            self.current.id, self.last.id, self.first.id,
        ])
        self.assertEqual(self.session.position_sec, 42.0)
        self.assertEqual(self.session.playback_updated_at.replace(tzinfo=timezone.utc), self.stamp)
        self.assertTrue(self.session.is_playing)

    def test_stale_duplicate_and_foreign_reorders_fail_atomically(self):
        invalid = (
            [self.first.id, self.current.id],
            [self.first.id, self.first.id, self.last.id],
            [self.first.id, self.current.id, self.foreign.id],
            [self.first.id, self.current.id, self.last.id, self.foreign.id],
        )
        before = [(row.id, row.position) for row in self.rows()]
        for ids in invalid:
            with self.subTest(ids=ids):
                with self.assertRaises(HTTPException) as raised:
                    self.reorder(ids)
                self.assertEqual(raised.exception.status_code, 409)
                self.assertEqual([(row.id, row.position) for row in self.rows()], before)
                self.assertEqual(self.session.current_index, 1)
        self.publish.assert_not_called()

    def test_reorder_keeps_unselected_queue_stopped(self):
        self.session.current_index = -1
        self.session.is_playing = False
        self.db.commit()
        self.reorder([self.last.id, self.first.id, self.current.id])
        self.assertEqual(self.session.current_index, -1)
        self.assertFalse(self.session.is_playing)

    def test_out_of_bounds_current_indices_fail_without_mutation(self):
        for index in (-2, 3, 100):
            with self.subTest(index=index):
                with self.assertRaises(HTTPException) as raised:
                    party.set_current(
                        self.session.code,
                        party.CurrentUpdate(index=index),
                        PartyActor(user=self.host),
                        self.db,
                    )
                self.assertEqual(raised.exception.status_code, 422)
                self.assertEqual(self.session.current_index, 1)
                self.assertEqual(self.session.position_sec, 42.0)
        self.publish.assert_not_called()

    def test_deselecting_current_track_stops_playback(self):
        party.set_current(
            self.session.code,
            party.CurrentUpdate(index=-1),
            PartyActor(user=self.host),
            self.db,
        )
        self.assertEqual(self.session.current_index, -1)
        self.assertFalse(self.session.is_playing)
        self.assertEqual(self.session.position_sec, 0.0)

    def test_playback_rejects_invalid_positions_without_mutation(self):
        for position in (-1.0, float("nan"), float("inf"), float("-inf")):
            with self.subTest(position=position):
                with self.assertRaises(HTTPException) as raised:
                    party.set_playback(
                        self.session.code,
                        party.PlaybackUpdate(is_playing=False, position_sec=position),
                        PartyActor(user=self.host),
                        self.db,
                    )
                self.assertEqual(raised.exception.status_code, 422)
                self.assertTrue(self.session.is_playing)
                self.assertEqual(self.session.position_sec, 42.0)
        self.publish.assert_not_called()

    def test_playback_cannot_start_without_selected_track(self):
        self.session.current_index = -1
        self.session.is_playing = False
        self.db.commit()
        with self.assertRaises(HTTPException) as raised:
            party.set_playback(
                self.session.code,
                party.PlaybackUpdate(is_playing=True, position_sec=0.0),
                PartyActor(user=self.host),
                self.db,
            )
        self.assertEqual(raised.exception.status_code, 409)
        self.assertFalse(self.session.is_playing)
        self.publish.assert_not_called()

    def test_guest_cannot_mutate_queue_or_playback(self):
        guest_actor = PartyActor(user=self.guest)
        mutations = (
            lambda: party.remove_track(
                self.session.code, self.first.id, guest_actor, self.db
            ),
            lambda: party.reorder_tracks(
                self.session.code,
                party.OrderUpdate(ids=[self.last.id, self.current.id, self.first.id]),
                guest_actor,
                self.db,
            ),
            lambda: party.set_current(
                self.session.code, party.CurrentUpdate(index=0), guest_actor, self.db
            ),
            lambda: party.set_playback(
                self.session.code,
                party.PlaybackUpdate(is_playing=False, position_sec=0.0),
                guest_actor,
                self.db,
            ),
        )
        for mutate in mutations:
            with self.assertRaises(HTTPException) as raised:
                mutate()
            self.assertEqual(raised.exception.status_code, 403)
        self.assertEqual(len(self.rows()), 3)
        self.assertEqual(self.session.current_index, 1)
        self.publish.assert_not_called()

    def test_creating_party_adopts_host_queue_and_playhead(self):
        body = party.PartyCreate(
            tracks=[
                party.Track(id="11", title="One", artist="A", artist_id=5),
                party.Track(id="22", title="Two"),
                party.Track(id="11", title="One again"),
            ],
            current_index=1,
            is_playing=True,
            position_sec=73.5,
        )
        state = party.create_party(body, self.host, self.db)
        self.assertTrue(state.is_host)
        self.assertEqual([t.deezer_id for t in state.tracks], ["11", "22", "11"])
        self.assertEqual(len({t.id for t in state.tracks}), 3)
        self.assertEqual(state.tracks[0].artist_id, "5")
        self.assertEqual(state.current_index, 1)
        self.assertTrue(state.is_playing)
        self.assertEqual(state.position_sec, 73.5)
        self.assertIsNotNone(state.playback_updated_at)
        self.publish.assert_called_once()

    def test_creating_empty_party_stays_stopped(self):
        state = party.create_party(party.PartyCreate(), self.host, self.db)
        self.assertEqual(state.tracks, [])
        self.assertEqual(state.current_index, -1)
        self.assertFalse(state.is_playing)
        self.assertIsNone(state.playback_updated_at)

    def test_creating_party_rejects_inconsistent_playhead(self):
        cases = (
            party.PartyCreate(tracks=[party.Track(id="1")], current_index=1),
            party.PartyCreate(tracks=[party.Track(id="1")], current_index=-2),
            party.PartyCreate(is_playing=True),
            party.PartyCreate(
                tracks=[party.Track(id="1")], current_index=0, position_sec=-1.0
            ),
            party.PartyCreate(
                tracks=[party.Track(id="1")], current_index=0, position_sec=float("nan")
            ),
        )
        before = self.db.scalar(select(func.count()).select_from(PartySession))
        for body in cases:
            with self.assertRaises(HTTPException) as raised:
                party.create_party(body, self.host, self.db)
            self.assertEqual(raised.exception.status_code, 422)
        after = self.db.scalar(select(func.count()).select_from(PartySession))
        self.assertEqual(before, after)
        self.publish.assert_not_called()


class PartyPlaybackKeepAliveTests(unittest.TestCase):
    """The host's keep-alive restating extrapolated playback is a no-op."""

    # Same fixture as PartyQueueTests without re-running its tests.
    add_track = PartyQueueTests.add_track
    tearDown = PartyQueueTests.tearDown

    def setUp(self) -> None:
        PartyQueueTests.setUp(self)  # type: ignore[arg-type]
        self.session.playback_changed_by = f"u:{self.host.id}"
        self.session.playback_revision = 5
        self.db.commit()

    def patch_now(self, seconds_after_stamp: float):
        from datetime import timedelta

        return patch.object(
            party, "_utcnow",
            return_value=self.stamp + timedelta(seconds=seconds_after_stamp),
        )

    def send(self, *, is_playing: bool, position_sec: float, user=None):
        return party.set_playback(
            self.session.code,
            party.PlaybackUpdate(is_playing=is_playing, position_sec=position_sec),
            PartyActor(user=user or self.host),
            self.db,
        )

    def test_restating_extrapolated_position_neither_commits_nor_publishes(self):
        with self.patch_now(30.0):
            response = self.send(is_playing=True, position_sec=72.9)
        self.assertEqual(response.status_code, 204)
        self.publish.assert_not_called()
        self.db.refresh(self.session)
        self.assertEqual(self.session.playback_revision, 5)
        self.assertEqual(self.session.position_sec, 42.0)

    def test_paused_restatement_is_a_no_op(self):
        self.session.is_playing = False
        self.db.commit()
        with self.patch_now(30.0):
            self.send(is_playing=False, position_sec=42.5)
        self.publish.assert_not_called()

    def test_seek_beyond_tolerance_commits_and_publishes(self):
        with self.patch_now(30.0):
            self.send(is_playing=True, position_sec=120.0)
        self.publish.assert_called_once()
        self.db.refresh(self.session)
        self.assertEqual(self.session.playback_revision, 6)
        self.assertEqual(self.session.position_sec, 120.0)

    def test_play_state_change_commits(self):
        with self.patch_now(30.0):
            self.send(is_playing=False, position_sec=72.0)
        self.publish.assert_called_once()
        self.assertFalse(self.session.is_playing)

    def test_other_actor_restating_playback_still_commits(self):
        self.session.guests_can_control = True
        self.db.commit()
        with self.patch_now(30.0):
            self.send(is_playing=True, position_sec=72.0, user=self.guest)
        self.publish.assert_called_once()
        self.assertEqual(self.session.playback_changed_by, f"u:{self.guest.id}")


class PartyParticipantPauseTests(unittest.TestCase):
    """A participant pausing with a stale baseline does not rewind everyone."""

    add_track = PartyQueueTests.add_track
    tearDown = PartyQueueTests.tearDown
    patch_now = PartyPlaybackKeepAliveTests.patch_now
    send = PartyPlaybackKeepAliveTests.send

    def setUp(self) -> None:
        PartyQueueTests.setUp(self)  # type: ignore[arg-type]
        self.session.guests_can_control = True
        self.session.playback_changed_by = f"u:{self.host.id}"
        self.session.playback_revision = 5
        self.db.commit()

    def test_participant_pause_with_stale_baseline_uses_extrapolated_position(self):
        # Stored 42 s three minutes ago; the client sends the raw baseline.
        with self.patch_now(180.0):
            self.send(is_playing=False, position_sec=42.0, user=self.guest)
        self.db.refresh(self.session)
        self.assertFalse(self.session.is_playing)
        self.assertEqual(self.session.position_sec, 222.0)
        self.assertEqual(self.session.playback_revision, 6)

    def test_participant_pause_near_extrapolated_position_is_kept(self):
        with self.patch_now(180.0):
            self.send(is_playing=False, position_sec=221.0, user=self.guest)
        self.db.refresh(self.session)
        self.assertEqual(self.session.position_sec, 221.0)

    def test_participant_seek_backwards_while_playing_is_kept(self):
        with self.patch_now(180.0):
            self.send(is_playing=True, position_sec=5.0, user=self.guest)
        self.db.refresh(self.session)
        self.assertTrue(self.session.is_playing)
        self.assertEqual(self.session.position_sec, 5.0)

    def test_host_pause_position_is_authoritative(self):
        with self.patch_now(180.0):
            self.send(is_playing=False, position_sec=42.0)
        self.db.refresh(self.session)
        self.assertEqual(self.session.position_sec, 42.0)


if __name__ == "__main__":
    unittest.main()
