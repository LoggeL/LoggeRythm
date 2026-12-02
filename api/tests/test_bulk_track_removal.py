"""Atomic multi-select removal: playlist entries and liked tracks."""
from __future__ import annotations

import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.auth import get_current_user
from app.db.models import Like, Playlist, PlaylistCollaborator, PlaylistTrack, User
from app.db.session import Base, get_db
from app.routers import likes, playlists
from app.schemas.like import LikesRemove
from app.schemas.playlist import PlaylistEntriesRemove


def _user(db: Session, email: str) -> User:
    user = User(email=email, password_hash="unused", display_name=email, is_approved=True)
    db.add(user)
    db.flush()
    return user


class PlaylistEntriesRemoveTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:", future=True)
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.owner = _user(self.db, "owner@example.test")
        self.stranger = _user(self.db, "stranger@example.test")
        self.collaborator = _user(self.db, "collab@example.test")
        self.playlist = Playlist(
            user_id=self.owner.id, name="Mix", is_public=True, is_collaborative=False
        )
        self.other = Playlist(user_id=self.owner.id, name="Other")
        self.db.add_all([self.playlist, self.other])
        self.db.flush()
        self.db.add(
            PlaylistCollaborator(playlist_id=self.playlist.id, user_id=self.collaborator.id)
        )
        self.entries = [
            self._add(self.playlist.id, deezer_id, position)
            for position, deezer_id in enumerate(["1", "2", "1", "3", "4"])
        ]
        self.foreign = self._add(self.other.id, "1", 0)
        self.db.commit()
        self.revision_before = int(self.playlist.revision or 0)
        publish = patch.object(playlists.playlist_bus, "publish")
        self.publish = publish.start()
        self.addCleanup(publish.stop)

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def _add(self, playlist_id: int, deezer_id: str, position: int) -> PlaylistTrack:
        row = PlaylistTrack(
            playlist_id=playlist_id,
            deezer_id=deezer_id,
            title=f"Track {deezer_id}",
            artist="Artist",
            position=position,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def _rows(self) -> list[tuple[int, str, int]]:
        self.db.expire_all()
        return [
            (row.id, row.deezer_id, row.position)
            for row in self.db.scalars(
                select(PlaylistTrack)
                .where(PlaylistTrack.playlist_id == self.playlist.id)
                .order_by(PlaylistTrack.position, PlaylistTrack.id)
            )
        ]

    def _remove(self, entry_ids: list[int], user: User | None = None):
        return playlists.remove_playlist_entries(
            playlist_id=self.playlist.id,
            body=PlaylistEntriesRemove(entry_ids=entry_ids),
            user=user or self.owner,
            db=self.db,
        )

    def test_removes_duplicates_independently_renormalizes_and_bumps_once(self) -> None:
        first, second, duplicate, third, fourth = self.entries
        response = self._remove([duplicate.id, first.id, third.id])

        self.assertEqual(response.status_code, 204)
        self.assertEqual(
            self._rows(),
            [(second.id, "2", 0), (fourth.id, "4", 1)],
        )
        self.db.refresh(self.playlist)
        self.assertEqual(self.playlist.revision, self.revision_before + 1)
        self.publish.assert_called_once_with(
            self.playlist.id, self.revision_before + 1, event="updated"
        )
        self.assertIsNotNone(self.db.get(PlaylistTrack, self.foreign.id))

    def test_foreign_or_missing_id_is_404_naming_them_and_changes_nothing(self) -> None:
        before = self._rows()
        with self.assertRaises(HTTPException) as raised:
            self._remove([self.entries[0].id, self.foreign.id, 999_999])

        self.assertEqual(raised.exception.status_code, 404)
        self.assertIn(str(self.foreign.id), raised.exception.detail)
        self.assertIn("999999", raised.exception.detail)
        self.assertNotIn(str(self.entries[0].id) + ",", raised.exception.detail)
        self.db.rollback()
        self.assertEqual(self._rows(), before)
        self.db.refresh(self.playlist)
        self.assertEqual(self.playlist.revision, self.revision_before)
        self.publish.assert_not_called()

    def test_non_editor_gets_403(self) -> None:
        before = self._rows()
        for user in (self.stranger, self.collaborator):
            with self.subTest(user=user.email):
                with self.assertRaises(HTTPException) as raised:
                    self._remove([self.entries[0].id], user=user)
                self.assertEqual(raised.exception.status_code, 403)
        self.assertEqual(self._rows(), before)
        self.publish.assert_not_called()

    def test_active_collaborator_may_remove(self) -> None:
        self.playlist.is_collaborative = True
        self.db.commit()
        self._remove([self.entries[1].id], user=self.collaborator)
        self.assertEqual([row[1] for row in self._rows()], ["1", "1", "3", "4"])
        self.assertEqual([row[2] for row in self._rows()], [0, 1, 2, 3])

    def test_body_validation(self) -> None:
        with self.assertRaises(ValidationError):
            PlaylistEntriesRemove(entry_ids=[])
        with self.assertRaises(ValidationError):
            PlaylistEntriesRemove(entry_ids=[1, 1])
        with self.assertRaises(ValidationError):
            PlaylistEntriesRemove(entry_ids=list(range(1, 502)))
        self.assertEqual(len(PlaylistEntriesRemove(entry_ids=list(range(1, 501))).entry_ids), 500)


class LikesRemoveTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            future=True,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.user = _user(self.db, "liker@example.test")
        self.other = _user(self.db, "other@example.test")
        for deezer_id, isrc, title in (
            ("10", "DEA111111111", "Song A"),
            ("11", "DEA222222222", "Song B"),
            ("12", "DEA333333333", "Song C"),
        ):
            self.db.add(
                Like(
                    user_id=self.user.id,
                    deezer_id=deezer_id,
                    isrc=isrc,
                    title=title,
                    artist="X",
                    duration_sec=200,
                )
            )
        self.db.add(Like(user_id=self.other.id, deezer_id="13", isrc="", title="Other", artist="Y"))
        self.db.commit()

        api = FastAPI()
        api.include_router(likes.router)
        api.dependency_overrides[get_current_user] = lambda: self.user
        api.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(api)

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def _liked(self, user: User) -> list[str]:
        self.db.expire_all()
        return sorted(
            self.db.scalars(select(Like.deezer_id).where(Like.user_id == user.id)).all()
        )

    def test_removes_all_given_likes_in_one_request(self) -> None:
        response = self.client.post("/api/me/likes/remove", json={"deezer_ids": ["10", "12"]})
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(self._liked(self.user), ["11"])
        self.assertEqual(self._liked(self.other), ["13"])

    def test_unliked_id_is_404_listing_it_and_nothing_is_removed(self) -> None:
        response = self.client.post(
            "/api/me/likes/remove", json={"deezer_ids": ["10", "13", "999"]}
        )
        self.assertEqual(response.status_code, 404)
        detail = response.json()["detail"]
        self.assertIn("13", detail)
        self.assertIn("999", detail)
        self.assertEqual(self._liked(self.user), ["10", "11", "12"])
        self.assertEqual(self._liked(self.other), ["13"])

    def test_alternate_release_of_a_removed_like_is_removed_too(self) -> None:
        self.db.add(
            Like(
                user_id=self.user.id,
                deezer_id="20",
                isrc="",
                title="Song A",
                artist="X",
                duration_sec=201,
            )
        )
        self.db.commit()
        response = self.client.post("/api/me/likes/remove", json={"deezer_ids": ["10"]})
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(self._liked(self.user), ["11", "12"])

    def test_body_validation(self) -> None:
        for body in ({"deezer_ids": []}, {"deezer_ids": ["10", "10"]}, {"deezer_ids": [""]}):
            with self.subTest(body=body):
                response = self.client.post("/api/me/likes/remove", json=body)
                self.assertEqual(response.status_code, 422)
        with self.assertRaises(ValidationError):
            LikesRemove(deezer_ids=[str(i) for i in range(501)])
        self.assertEqual(self._liked(self.user), ["10", "11", "12"])


if __name__ == "__main__":
    unittest.main()
