from __future__ import annotations

import unittest
from unittest.mock import patch

from fastapi import BackgroundTasks
from sqlalchemy import select
from sqlalchemy.orm import Session

from support import memory_engine
from app.db.models import Like, Play, StoredTrack, TrackRequest, User
from app.routers import likes, stats
from app.schemas.track import Track
from app.services import cover_repair, deezer_client, likes_dedup

_REDIRECT = "https://api.deezer.com/album/302127/image?size=big"
_CDN = "https://cdn-images.dzcdn.net/images/cover/abc/500x500-000000-80-0-0.jpg"
_KEPT = "https://cdn.example.test/kept.jpg"
_PLACEHOLDER = _CDN.replace("abc", "d167d9a9b2f3f49ed72878a00530415b")
_EMPTY_ART = _CDN.replace("abc", "d41d8cd98f00b204e9800998ecf8427e")


def recording(track_id, *, album_id=302127, isrc="DEABC1234567", artist=123, title="Example",
              image=_PLACEHOLDER, album="Original"):
    return {"id": track_id, "isrc": isrc, "artist": {"id": artist, "name": "Demo"},
            "title": title, "title_short": title,
            "album": {"id": album_id, "title": album, "cover_big": image}}


class CoverRepairTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = memory_engine()
        self.addCleanup(self.engine.dispose)
        self.db = Session(self.engine, expire_on_commit=False)
        self.addCleanup(self.db.close)
        self.user = User(email="cover@example.test", password_hash="x", is_approved=True)
        self.db.add(self.user)
        self.db.commit()
        deezer_client._album_cover_flights.discard_where(lambda _: True)

    def _play(self, album_id: str, cover_url: str | None) -> Play:
        play = Play(
            user_id=self.user.id, deezer_id="1", album_id=album_id, cover_url=cover_url
        )
        self.db.add(play)
        self.db.commit()
        return play

    def _covers(self, *rows) -> list[str | None]:
        for row in rows:
            self.db.refresh(row)
        return [row.cover_url for row in rows]

    def _report(self, **fields) -> BackgroundTasks:
        tasks = BackgroundTasks()
        stats.record_play(
            track=Track.model_validate(
                {"id": "31337", "title": "Song", "artist": "Artist", **fields}
            ),
            background_tasks=tasks,
            user=self.user,
            db=self.db,
        )
        return tasks

    def _run(self, tasks: BackgroundTasks) -> None:
        for task in tasks.tasks:
            task.func(*task.args, **task.kwargs)

    def test_only_missing_and_redirecting_covers_need_a_lookup(self) -> None:
        needed = cover_repair.album_needing_cover
        self.assertEqual(needed("", "302127"), "302127")
        self.assertEqual(needed(None, 302127), "302127")
        self.assertEqual(needed(_REDIRECT, ""), "302127")
        self.assertEqual(needed("https://api.deezer.com/album/302127/image", "7"), "302127")
        self.assertIsNone(needed(_KEPT, "302127"))
        for album_id in ("", "0", "album-legacy", " ", "١٢٣", None):
            with self.subTest(album_id=album_id):
                self.assertIsNone(needed("", album_id))

    def test_play_without_cover_gets_the_cdn_address_after_the_response(self) -> None:
        with patch.object(deezer_client, "_public_get", return_value={"cover_big": _CDN}):
            tasks = self._report(album_id="302127")
            stored = self.db.scalars(select(Play)).one()
            self.assertIsNone(stored.cover_url)  # the request itself asks Deezer nothing
            self._run(tasks)

        self.assertEqual(self._covers(stored), [_CDN])

    def test_play_with_a_loadable_cover_looks_nothing_up(self) -> None:
        tasks = self._report(album_id="302127", cover=_KEPT)

        self.assertEqual(tasks.tasks, [])
        self.assertEqual(self.db.scalars(select(Play)).one().cover_url, _KEPT)

    def test_journal_without_album_id_and_missing_like_use_local_track_metadata(self):
        fields = dict(deezer_id="31337", title="Song", artist="Artist", album="Demo")
        self.db.add(StoredTrack(file_path="unused", cover_url=_CDN, **fields))
        like = Like(user_id=self.user.id, album_id="4001", **fields)
        self.db.add(like)
        self.db.commit()
        with patch.object(deezer_client, "_public_get") as public:
            tasks = self._report(album="Demo")
            self._run(tasks)
            play = self.db.scalars(select(Play)).one()
            self.assertEqual(play.cover_url, _CDN)
            self.assertEqual(play.album_id, "")
            self.assertIsNone(like.cover_url)
            pending = cover_repair.pending_tracks(self.engine)
            self.assertEqual(len(pending), 1)
            self.assertEqual(cover_repair.repair_track_covers(self.engine, pending), 1)
            self.assertEqual(self._covers(like), [_CDN])
            self.assertEqual(like.album_id, "4001")
            self.assertEqual(cover_repair.pending_tracks(self.engine), [])
            public.assert_not_called()

    def test_startup_repairs_a_track_once_and_preserves_a_custom_cover(self):
        rows = [self._play("", address) for address in (None, "", _KEPT)]
        for row in rows:
            row.title, row.artist, row.album = "Song", "Artist", "Demo"
        self.db.commit()
        detail = {"id": 1, "title": "Song (Remastered)", "artist": {"name": "Artist"},
                  "album": {"id": 55, "title": "Demo", "cover_big": _CDN}}
        with (
            patch.object(cover_repair, "engine", self.engine),
            patch.object(cover_repair, "print", create=True),
            patch.object(cover_repair.threading, "Thread") as thread,
            patch.object(deezer_client, "_public_get", return_value=detail) as public,
        ):
            cover_repair.start()
            thread.assert_called_once()
            thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])
            public.assert_called_once_with("/track/1")
            self.assertEqual(self._covers(*rows), [_CDN, _CDN, _KEPT])
            self.assertTrue(all(row.album_id == "" and row.title == "Song" for row in rows))
            cover_repair.start()
            thread.assert_called_once()

    def test_missing_like_can_use_an_authoritative_artwork_id_without_a_url(self):
        like = Like(user_id=self.user.id, deezer_id="123", title="Song", artist="Artist",
                    album="Demo", album_id="22")
        self.db.add(like)
        self.db.commit()
        key = "a" * 32
        detail = {"id": 123, "title": "Song", "artist": {"name": "Artist"},
                  "album": {"title": "Demo", "id": 22, "md5_image": key}}
        expected = f"https://e-cdns-images.dzcdn.net/images/cover/{key}/500x500.jpg"
        with patch.object(deezer_client, "_public_get", return_value=detail):
            pending = cover_repair.pending_tracks(self.engine)
            self.assertEqual(cover_repair.repair_track_covers(self.engine, pending), 1)
            self.assertEqual(self._covers(like), [expected])
            self.assertEqual(deezer_client.normalize_public_track(detail)["cover"], expected)

    def test_unrelated_track_or_album_cannot_fill_in_missing_history(self):
        row = self._play("", None)
        row.album, row.title, row.artist = "Original", "Example", "Demo"
        self.db.add(StoredTrack(deezer_id="1", title="Example", artist="Demo",
                                album="Other", file_path="unused", cover_url=_CDN))
        self.db.commit()
        wrong_artist = recording(1, image=_CDN, title="Another")
        wrong_artist["artist"]["name"] = "Somebody else"
        for payload in (recording(2, image=_CDN), recording(1, album="Other", image=_CDN), wrong_artist):
            with self.subTest(payload=payload), patch.object(deezer_client, "_public_get", return_value=payload):
                with self.assertRaises(cover_repair.CoverRepairError):
                    cover_repair.repair_track_covers(self.engine, cover_repair.pending_tracks(self.engine))
                self.assertEqual(self._covers(row), [None])

    def test_repeated_like_with_incomplete_metadata_preserves_existing_artwork(self):
        track = Track(id="1", title="Song", artist="Artist", album="Demo", isrc="DEABC1234567")
        like = Like(user_id=self.user.id, deezer_id="1", title="Song", artist="Artist",
                    album="Demo", isrc=track.isrc, cover_url=_KEPT)
        self.db.add(like)
        self.db.commit()
        with patch.object(deezer_client, "hydrate_track_for_persistence", return_value=track):
            likes_dedup.upsert_deduped_like(self.db, self.user.id, "1", track)
        self.assertEqual(self._covers(like), [_KEPT])

    def test_new_like_schedules_only_missing_artwork_and_checks_the_committed_row(self):
        track = Track(id="1", title="Song", artist="Artist", album="Demo",
                      isrc="DEABC1234567", cover=_PLACEHOLDER)
        with patch.object(deezer_client, "hydrate_track_for_persistence", return_value=track):
            response = likes.add_like("1", track, user=self.user, db=self.db)
        self.assertEqual(response.status_code, 204)
        like = self.db.scalars(select(Like)).one()
        self.assertIsNone(like.cover_url)
        self.assertIsNotNone(response.background)
        def late(_path):
            like.cover_url = _KEPT
            self.db.commit()
            return {"id": 1, "title": "Song", "artist": {"name": "Artist"},
                    "album": {"id": 55, "title": "Demo", "cover_big": _CDN}}
        with patch.object(deezer_client, "_public_get", side_effect=late):
            task = response.background
            task.func(*task.args, **task.kwargs)
        self.assertEqual(self._covers(like), [_KEPT])

    def test_startup_continues_after_album_lookup_error_and_reports_both_groups(self):
        first = self._play("2", None)
        old = self._play("", None)
        old.title, old.artist, old.album = "Title", "Artist", "Album"
        self.db.commit()
        with (
            patch.object(cover_repair, "engine", self.engine),
            patch.object(cover_repair, "print", create=True),
            patch.object(cover_repair.threading, "Thread") as thread,
            patch.object(deezer_client, "_public_get",
                         side_effect=deezer_client.DeezerClientError("service unavailable")) as public,
            self.assertRaises(ExceptionGroup) as raised,
        ):
            cover_repair.start()
            thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])
        self.assertEqual(public.call_count, 2)
        self.assertEqual(len(raised.exception.exceptions), 2)
        self.assertEqual(self._covers(first, old), [None, None])

    def test_exact_local_album_evidence_repairs_plays_without_a_catalog_call(self) -> None:
        self.db.add(StoredTrack(deezer_id="31337", file_path="unused", album="Demo", cover_url=_CDN))
        self.db.commit()
        tasks = self._report(album_id="302127", album="Demo")
        other = self._play("302127", _REDIRECT)
        other.album = "Demo"
        untouched = self._play("302127", _KEPT)
        with patch.object(deezer_client, "_public_get") as public:
            self._run(tasks)
        public.assert_not_called()
        self.assertEqual(self._covers(other, untouched), [_CDN, _KEPT])
        self.assertEqual(cover_repair.pending_albums(self.engine), [])

    def test_historical_request_can_identify_a_cover_after_eviction(self) -> None:
        self.db.add(TrackRequest(deezer_id="31337", source="stream", title="Song", artist="Artist", cover_url=_CDN))
        self.db.commit()
        tasks = self._report(album_id="302127", album="Demo", cover=_REDIRECT)
        with patch.object(deezer_client, "_public_get") as public:
            self._run(tasks)
        public.assert_not_called()
        self.assertEqual(self.db.scalars(select(Play.cover_url)).one(), _CDN)

    def test_ambiguous_evidence_is_never_guessed_or_copied(self) -> None:
        self.db.add(StoredTrack(deezer_id="31337", file_path="unused", album="Demo", cover_url=_CDN))
        self.db.add(TrackRequest(deezer_id="31337", source="stream", title="Song", artist="Artist",
                                 cover_url=_CDN.replace("abc", "def")))
        self.db.commit()
        tasks = self._report(album_id="302127", album="Demo")
        confirmed = _CDN.replace("abc", "012")
        with patch.object(deezer_client, "_public_get", return_value={"cover_big": confirmed}) as public:
            self._run(tasks)
        public.assert_called_once()
        self.assertEqual(self.db.scalars(select(Play.cover_url)).one(), confirmed)

    def test_only_exact_redirects_are_updated_by_remote_repair(self) -> None:
        custom = self._play("302127", _REDIRECT + "&variant=custom")
        valid = self._play("302127", _REDIRECT)
        with patch.object(deezer_client, "_public_get", return_value={"cover_big": _CDN}):
            self.assertEqual(cover_repair.repair_covers(self.engine, ["302127"]), 1)
        self.assertEqual(self._covers(custom, valid), [_REDIRECT + "&variant=custom", _CDN])

    def test_excessively_long_album_ids_cannot_break_the_next_startup(self) -> None:
        self._play("1" * 5000, None)
        self._play("1", f"https://api.deezer.com/album/{'9' * 5000}/image")
        self.assertEqual(cover_repair.pending_albums(self.engine), [])

    def test_repair_rewrites_redirecting_and_missing_covers_only(self) -> None:
        redirecting = self._play("302127", _REDIRECT)
        missing = self._play("302127", None)
        blank = self._play("302127", "")
        kept = self._play("302127", _KEPT)
        other_album = self._play("3021270", "https://api.deezer.com/album/3021270/image")
        legacy = self._play("album-legacy", None)
        like = Like(
            user_id=self.user.id,
            deezer_id="2",
            title="Liked",
            artist="Artist",
            cover_url=_REDIRECT,
        )
        self.db.add(like)
        self.db.commit()

        self.assertEqual(cover_repair.pending_albums(self.engine), ["302127", "3021270"])
        with patch.object(deezer_client, "_public_get", return_value={"cover_big": _CDN}):
            changed = cover_repair.repair_covers(self.engine, ["302127"])

        self.assertEqual(changed, 4)
        self.assertEqual(
            self._covers(redirecting, missing, blank, like, kept, legacy),
            [_CDN, _CDN, _CDN, _CDN, _KEPT, None],
        )
        self.assertEqual(
            self._covers(other_album), ["https://api.deezer.com/album/3021270/image"]
        )
        self.assertEqual(cover_repair.pending_albums(self.engine), ["3021270"])

    def test_failed_lookups_are_reported_after_every_album_was_tried(self) -> None:
        gone = self._play("7", None)
        found = self._play("8", None)

        def lookup(path: str, *args, **kwargs) -> dict:
            if path == "/album/7":
                raise deezer_client.TrackUnavailable("no data")
            return {"cover_big": _CDN}

        with patch.object(deezer_client, "_public_get", side_effect=lookup):
            with self.assertRaises(cover_repair.CoverRepairError) as raised:
                cover_repair.repair_covers(self.engine, ["7", "8"])

        self.assertIn("album 7: TrackUnavailable", str(raised.exception))
        self.assertIn("1 of 2 albums (1 rows repaired)", str(raised.exception))
        self.assertEqual(self._covers(gone, found), [None, _CDN])

    def test_startup_looks_up_pending_covers_on_a_background_thread(self) -> None:
        waiting = self._play("302127", _REDIRECT)

        with (
            patch.object(cover_repair, "engine", self.engine),
            patch.object(deezer_client, "_public_get", return_value={"cover_big": _CDN}),
            patch.object(cover_repair, "print", create=True),
            patch.object(cover_repair.threading, "Thread") as thread,
        ):
            cover_repair.start()
            thread.assert_called_once()
            thread.call_args.kwargs["target"](*thread.call_args.kwargs["args"])
            self.assertEqual(self._covers(waiting), [_CDN])

            thread.reset_mock()
            cover_repair.start()
            thread.assert_not_called()  # nothing left to look up

    def test_an_answer_without_a_cdn_cover_is_an_error(self) -> None:
        for answer in ({}, {"cover_big": ""}, {"cover_big": _REDIRECT},
                       {"cover_big": "https://example.test/other.dzcdn.net/images/cover/abc/image.jpg"}):
            with self.subTest(answer=answer):
                with patch.object(deezer_client, "_public_get", return_value=answer):
                    with self.assertRaisesRegex(
                        deezer_client.DeezerClientError, "no CDN cover address"
                    ):
                        deezer_client.album_cover("302127")

    def test_withdrawn_album_is_confirmed_by_exact_track_and_album_ids(self):
        row = self._play("302127", _REDIRECT)
        with patch.object(deezer_client, "_public_get", side_effect=[
            deezer_client.TrackUnavailable("no data"),
            {"id": 1, "album": {"id": 302127, "cover_medium": _CDN}},
        ]) as lookup:
            self.assertEqual(cover_repair.repair_covers(self.engine, ["302127"]), 1)
            self.assertEqual([call.args[0] for call in lookup.call_args_list], ["/album/302127", "/track/1"])
        self.assertEqual(self._covers(row), [_CDN])

    def test_generic_cdn_placeholders_are_pending_but_custom_images_are_untouched(self):
        broken = self._play("302127", _PLACEHOLDER)
        blank = self._play("302127", _EMPTY_ART)
        custom = self._play("302127", _PLACEHOLDER + "?private=true")
        for value in (_PLACEHOLDER, _EMPTY_ART):
            self.assertFalse(deezer_client.is_cdn_cover(value))
            self.assertEqual(cover_repair.album_needing_cover(value, "302127"), "302127")
        self.assertEqual(cover_repair.pending_albums(self.engine), ["302127"])
        with patch.object(deezer_client, "_public_get", return_value={"cover_big": _CDN}):
            self.assertEqual(cover_repair.repair_covers(self.engine, ["302127"]), 2)
        self.assertEqual(self._covers(broken, blank, custom), [_CDN, _CDN, _PLACEHOLDER + "?private=true"])
        self.assertEqual(cover_repair.pending_albums(self.engine), [])

    def test_other_edition_art_is_scoped_to_the_verified_recording(self):
        first = self._play("302127", _PLACEHOLDER)
        second = self._play("302127", _PLACEHOLDER)
        second.deezer_id = "2"
        second.album = "Stored album"
        second.title = "Original spelling"
        self.db.commit()
        other = _CDN.replace("abc", "other")
        unrelated = self._play("302127", _KEPT)
        second_source = recording(2, title="Song Two", isrc="DEABC1212345")

        def lookup(path):
            if path == "/album/302127":
                raise deezer_client.TrackUnavailable("withdrawn")
            if path == "/track/1":
                return recording(1)
            if path == "/track/2":
                return second_source
            if path.startswith("/search?q="):
                return {"data": [
                    recording(11, album_id=5, image=other, isrc="USXYZ1200000"),
                    recording(12, album_id=5, image=other, artist=909),
                    recording(13, album_id=5, image=other, title="Different"),
                    recording(14, album_id=5, image=_EMPTY_ART),
                    recording(15, album_id=5, image=_CDN, album="Other edition"),
                    recording(16, album_id=6, image=other, album="Different release",
                              title="Song Two", isrc="DEABC1212345"),
                ]}
            self.fail(f"unexpected catalog request {path}")

        with patch.object(deezer_client, "_public_get", side_effect=lookup):
            self.assertEqual(cover_repair.repair_covers(self.engine, ["302127"]), 2)
        self.assertEqual(self._covers(first, second, unrelated), [_CDN, other, _KEPT])
        self.assertEqual((second.deezer_id, second.album_id, second.album, second.title),
                         ("2", "302127", "Stored album", "Original spelling"))
        self.assertEqual(cover_repair.pending_albums(self.engine), [])

    def test_missing_or_unconfirmed_recording_never_borrows_a_cover(self):
        row = self._play("302127", _PLACEHOLDER)
        for code in ("", "bad", "DEABC1234567"):
            with self.subTest(isrc=code), patch.object(deezer_client, "_public_get", side_effect=[
                {"id": 302127, "cover_big": _PLACEHOLDER},
                recording(1, isrc=code),
                {"data": [recording(3, isrc="DEABC1200000", album_id=44, image=_CDN)]},
            ]) as lookup:
                with self.assertRaises(cover_repair.CoverRepairError):
                    cover_repair.repair_covers(self.engine, ["302127"])
                self.assertEqual(lookup.call_count, 3 if len(code) == 12 else 2)
                self.assertEqual(self._covers(row), [_PLACEHOLDER])

    def test_artwork_prefers_same_album_and_never_uses_another_recordings_cache(self):
        primary = recording(1)
        first = recording(11, album_id=91, image=_CDN, album="Compilation")
        exact = recording(12, album_id=92, image=_CDN.replace("abc", "preferred"))
        with patch.object(deezer_client, "_public_get", side_effect=[
            primary, {"data": [first, exact]}, recording(2, album_id=54321),
        ]) as lookup:
            cover = deezer_client.recording_cover("302127", "1")
            self.assertEqual(cover, exact["album"]["cover_big"])
            self.assertEqual(deezer_client.recording_cover("302127", "1"), cover)
            with self.assertRaisesRegex(deezer_client.TrackUnavailable, "does not confirm"):
                deezer_client.recording_cover("302127", "2")
            self.assertEqual(lookup.call_count, 3)

    def test_track_repair_rechecks_after_provider_call_and_reports_every_miss(self):
        rows = [self._play("302127", _PLACEHOLDER) for _ in range(3)]
        for i, row in enumerate(rows, 1):
            row.deezer_id = str(i)
        self.db.commit()

        def find(_aid, tid, **kwargs):
            if tid == "1":
                rows[0].cover_url = _KEPT
                self.db.commit()
                return _CDN
            raise deezer_client.TrackUnavailable(f"Missing track {tid}")

        with (
            patch.object(deezer_client, "_public_get", return_value={"cover_big": _PLACEHOLDER}),
            patch.object(deezer_client, "recording_cover", side_effect=find),
            self.assertRaises(cover_repair.CoverRepairError) as raised,
        ):
            cover_repair.repair_covers(self.engine, ["302127"])
        self.assertIn("1 of 1 albums", str(raised.exception))
        for tid in ("2", "3"):
            self.assertIn(f"Missing track {tid}", str(raised.exception))
        self.assertEqual(self._covers(*rows), [_KEPT, _PLACEHOLDER, _PLACEHOLDER])

    def test_wrong_track_or_album_and_upstream_errors_never_change_a_cover(self):
        row = self._play("302127", _REDIRECT)
        for track, album in [(2, 302127), (1, 333)]:
            with patch.object(deezer_client, "_public_get", side_effect=[
                deezer_client.TrackUnavailable("no data"),
                {"id": track, "album": {"id": album, "cover_big": _CDN}},
            ]), self.assertRaisesRegex(cover_repair.CoverRepairError, "does not confirm"):
                cover_repair.repair_covers(self.engine, ["302127"])
        with patch.object(deezer_client, "_public_get", side_effect=deezer_client.DeezerClientError("timeout")) as public:
            with self.assertRaisesRegex(cover_repair.CoverRepairError, "timeout"):
                cover_repair.repair_covers(self.engine, ["302127"])
            public.assert_called_once()
        self.assertEqual(self._covers(row), [_REDIRECT])


if __name__ == "__main__":
    unittest.main()
