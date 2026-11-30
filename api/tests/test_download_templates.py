import os
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.auth import get_current_user
from app.db.models import DownloadTemplate, Playlist, PlaylistTrack, User
from app.db.session import Base, get_db
from app.routers import download_templates as router
from app.routers import playlists, stream
from app.routers.profile import purge_user_account
from app.schemas.download_template import DownloadTemplateCreate, DownloadTemplateUpdate
from app.services.download_templates import (
    BUILTIN_PLAYLIST_PATTERN,
    BUILTIN_TRACK_PATTERN,
    TemplatePatternError,
    TemplateRenderError,
    TemplateTrack,
    render_playlist_entry_stem,
    render_track_stem,
    TrackAlbumInfo,
    needs_album_info,
    validate_pattern,
)

TRACK = TemplateTrack(
    deezer_id="3135556",
    title="Harder, Better: Faster",
    artist="Daft Punk",
    artists=("Daft Punk", "Kanye West"),
    album="Discovery",
)


class PatternValidationTests(unittest.TestCase):
    def test_accepts_known_placeholders_and_strips(self) -> None:
        self.assertEqual(
            validate_pattern("  {artist} - {title} ", kind="track"),
            "{artist} - {title}",
        )
        self.assertEqual(
            validate_pattern("{index}. {playlist} - {artists} - {album} [{id}]", kind="playlist"),
            "{index}. {playlist} - {artists} - {album} [{id}]",
        )

    def test_rejects_invalid_patterns_with_specific_messages(self) -> None:
        cases = [
            ("", "track", "leer"),
            ("Song", "track", "mindestens einen Platzhalter"),
            ("{titel}", "track", "Unbekannter Platzhalter {titel}"),
            ("{index} {title}", "track", "nur bei Playlist-Einträgen"),
            ("{artist}/{title}", "track", "Ordner"),
            ("{album}//{title}", "playlist", "Ordnername im Muster ist leer"),
            ("/{title}", "playlist", "Ordnername im Muster ist leer"),
            ("{album}/Cover", "playlist", "nach dem letzten"),
            ("../{title}", "playlist", "kein gültiger Ordner"),
            ("{album}\\{title}", "playlist", "nicht erlaubt"),
            ("{title} {", "track", "Geschweifte Klammern"),
            ("{" + "title}" * 40, "track", "länger als 200"),
        ]
        for pattern, kind, message in cases:
            with self.subTest(pattern=pattern):
                with self.assertRaisesRegex(TemplatePatternError, message):
                    validate_pattern(pattern, kind=kind)

    def test_folders_are_allowed_in_playlist_patterns(self) -> None:
        pattern = "Musik/{album_artist}/{album}/{disc_number}-{track_number} {title}"
        self.assertEqual(validate_pattern(pattern, kind="playlist"), pattern)
        self.assertTrue(needs_album_info(pattern))
        self.assertFalse(needs_album_info("{index} {artist} - {title}"))

    def test_builtin_patterns_are_valid(self) -> None:
        validate_pattern(BUILTIN_TRACK_PATTERN, kind="track")
        validate_pattern(BUILTIN_PLAYLIST_PATTERN, kind="playlist")


class RenderTests(unittest.TestCase):
    def test_track_filename_sanitizes_values_only(self) -> None:
        self.assertEqual(
            render_track_stem("{artists} - {title} ({album})", TRACK),
            "Daft Punk, Kanye West - Harder, Better_ Faster (Discovery)",
        )

    def test_placeholder_text_inside_values_is_not_expanded(self) -> None:
        track = TemplateTrack("1", "{album}", "A", ("A",), "Real Album")
        self.assertEqual(render_track_stem("{title}", track), "{album}")

    def test_playlist_index_is_zero_padded_to_total(self) -> None:
        name = render_playlist_entry_stem(
            "{index} {title}", TRACK, index=7, total=120, playlist_name="Mix"
        )
        self.assertEqual(name, "007 Harder, Better_ Faster")

    def test_folder_pattern_renders_sanitized_segments(self) -> None:
        track = TemplateTrack(
            "1", "Song/Part 2", "A", ("A",), "Best: Of",
            album_info=TrackAlbumInfo("AC/DC", track_number=3, disc_number=2, year="1980"),
        )
        self.assertEqual(
            render_playlist_entry_stem(
                "{album_artist}/{album} ({year})/{disc_number}-{track_number} {title}",
                track, index=1, total=1, playlist_name="Mix",
            ),
            "AC_DC/Best_ Of (1980)/2-03 Song_Part 2",
        )

    def test_album_placeholder_without_loaded_info_is_a_programming_error(self) -> None:
        with self.assertRaisesRegex(ValueError, "needs album info"):
            render_track_stem("{track_number} {title}", TRACK)

    def test_empty_value_fails_loudly(self) -> None:
        track = TemplateTrack("1", "Song", "A", ("A",), "")
        with self.assertRaisesRegex(TemplateRenderError, "Albumtitel ist leer"):
            render_track_stem("{album} - {title}", track)


class SchemaTests(unittest.TestCase):
    def test_create_rejects_bad_pattern_and_blank_name(self) -> None:
        with self.assertRaisesRegex(ValidationError, "Unbekannter Platzhalter"):
            DownloadTemplateCreate(name="DJ", track_pattern="{bpm}", playlist_pattern="{title}")
        with self.assertRaisesRegex(ValidationError, "Name der Vorlage ist leer"):
            DownloadTemplateCreate(name="  ", track_pattern="{title}", playlist_pattern="{title}")

    def test_update_validates_only_given_fields(self) -> None:
        self.assertIsNone(DownloadTemplateUpdate(name="X").track_pattern)
        with self.assertRaises(ValidationError):
            DownloadTemplateUpdate(playlist_pattern="{nope}")


class TemplateRouterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:", future=True)
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.user = User(email="a@example.test", password_hash="x", is_approved=True)
        self.other = User(email="b@example.test", password_hash="x", is_approved=True)
        self.db.add_all([self.user, self.other])
        self.db.commit()

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def create(self, name: str, *, default: bool = False, user: User | None = None):
        return router.create_download_template(
            DownloadTemplateCreate(
                name=name,
                track_pattern=f"{name} {{title}}",
                playlist_pattern=f"{{index}} {name} {{title}}",
                is_default=default,
            ),
            user=user or self.user,
            db=self.db,
        )

    def test_without_templates_builtin_patterns_apply(self) -> None:
        self.assertEqual(
            router.resolve_patterns(self.db, self.user, None),
            (BUILTIN_TRACK_PATTERN, BUILTIN_PLAYLIST_PATTERN),
        )
        listing = router.list_download_templates(user=self.user, db=self.db)
        self.assertEqual(listing.templates, [])
        self.assertIn("index", {p.name for p in listing.placeholders if p.playlist_only})

    def test_only_one_default_at_a_time(self) -> None:
        first = self.create("DJ", default=True)
        second = self.create("Auto", default=True)
        listing = router.list_download_templates(user=self.user, db=self.db)
        defaults = {t.name: t.is_default for t in listing.templates}
        self.assertEqual(defaults, {"Auto": True, "DJ": False})
        self.assertEqual(
            router.resolve_patterns(self.db, self.user, None),
            ("Auto {title}", "{index} Auto {title}"),
        )

        router.update_download_template(
            first.id, DownloadTemplateUpdate(is_default=True), user=self.user, db=self.db
        )
        self.assertEqual(router.resolve_patterns(self.db, self.user, None)[0], "DJ {title}")
        self.assertEqual(
            router.resolve_patterns(self.db, self.user, second.id)[0], "Auto {title}"
        )

    def test_deleting_default_returns_to_builtin(self) -> None:
        template = self.create("DJ", default=True)
        router.delete_download_template(template.id, user=self.user, db=self.db)
        self.assertEqual(
            router.resolve_patterns(self.db, self.user, None)[0], BUILTIN_TRACK_PATTERN
        )

    def test_duplicate_name_is_conflict(self) -> None:
        template = self.create("DJ")
        self.create("Auto")
        with self.assertRaises(HTTPException) as ctx:
            self.create("DJ")
        self.assertEqual(ctx.exception.status_code, 409)
        with self.assertRaises(HTTPException) as ctx:
            router.update_download_template(
                template.id, DownloadTemplateUpdate(name="Auto"), user=self.user, db=self.db
            )
        self.assertEqual(ctx.exception.status_code, 409)
        # Another user may reuse the name.
        self.create("DJ", user=self.other)

    def test_foreign_template_is_not_found(self) -> None:
        foreign = self.create("Theirs", user=self.other)
        for call in (
            lambda: router.resolve_patterns(self.db, self.user, foreign.id),
            lambda: router.delete_download_template(foreign.id, user=self.user, db=self.db),
            lambda: router.update_download_template(
                foreign.id, DownloadTemplateUpdate(name="Mine"), user=self.user, db=self.db
            ),
        ):
            with self.assertRaises(HTTPException) as ctx:
                call()
            self.assertEqual(ctx.exception.status_code, 404)

    def test_account_purge_removes_templates(self) -> None:
        self.create("DJ")
        purge_user_account(self.db, self.user)
        self.assertEqual(self.db.query(DownloadTemplate).count(), 0)


class DownloadEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            future=True,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.user = User(email="a@example.test", password_hash="x", is_approved=True)
        self.db.add(self.user)
        self.db.flush()
        self.playlist = Playlist(user_id=self.user.id, name="Road Trip")
        self.db.add(self.playlist)
        self.db.flush()
        for position, (deezer_id, title) in enumerate((("11", "One"), ("22", "Two"))):
            self.db.add(
                PlaylistTrack(
                    playlist_id=self.playlist.id,
                    deezer_id=deezer_id,
                    title=title,
                    artist="Band",
                    artists_json='[{"id": "1", "name": "Band"}, {"id": "2", "name": "Guest"}]',
                    album="LP",
                    position=position,
                )
            )
        self.db.commit()

        fd, self.audio_path = tempfile.mkstemp(suffix=".mp3")
        with os.fdopen(fd, "wb") as audio:
            audio.write(b"mp3-bytes")
        self.addCleanup(os.remove, self.audio_path)

        api = FastAPI()
        api.include_router(stream.router)
        api.include_router(playlists.router)
        api.include_router(router.router)
        api.dependency_overrides[get_current_user] = lambda: self.user
        api.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(api)

    def tearDown(self) -> None:
        self.client.close()
        self.db.close()
        self.engine.dispose()

    def _create_template(self, **body) -> int:
        response = self.client.post("/api/me/download-templates", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def test_invalid_pattern_is_422_with_reason(self) -> None:
        response = self.client.post(
            "/api/me/download-templates",
            json={"name": "X", "track_pattern": "{bpm}", "playlist_pattern": "{title}"},
        )
        self.assertEqual(response.status_code, 422)
        self.assertIn("Unbekannter Platzhalter {bpm}", response.text)

    @patch("app.routers.stream.storage.looks_like_mp3", return_value=True)
    @patch("app.routers.stream.storage.is_ready", return_value=False)
    @patch("app.routers.stream.storage.materialize")
    @patch("app.routers.stream.dc.track_public")
    def test_track_download_names_file_by_template(
        self, track_public, materialize, _is_ready, _looks_like_mp3
    ) -> None:
        track_public.return_value = {
            "id": "11",
            "title": "Ünïcode Song",
            "artist": "Band",
            "artists": [{"id": "1", "name": "Band"}, {"id": "2", "name": "Guest"}],
            "album": "LP",
        }
        materialize.return_value = self.audio_path

        response = self.client.get("/api/tracks/11/download")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.content, b"mp3-bytes")
        self.assertEqual(response.headers["content-type"], "audio/mpeg")
        self.assertIn(
            "filename*=utf-8''Band%20-%20%C3%9Cn%C3%AFcode%20Song.mp3",
            response.headers["content-disposition"],
        )

        template_id = self._create_template(
            name="Album", track_pattern="{album} - {artists} - {title}",
            playlist_pattern="{index} {title}",
        )
        response = self.client.get(f"/api/tracks/11/download?template_id={template_id}")
        self.assertIn(
            "LP%20-%20Band%2C%20Guest%20-%20%C3%9Cn%C3%AFcode%20Song.mp3",
            response.headers["content-disposition"],
        )

    @patch("app.routers.stream.load_album_info")
    @patch("app.routers.stream.storage.looks_like_mp3", return_value=True)
    @patch("app.routers.stream.storage.is_ready", return_value=False)
    @patch("app.routers.stream.storage.materialize")
    @patch("app.routers.stream.dc.track_public")
    def test_track_download_loads_album_info_only_when_needed(
        self, track_public, materialize, _is_ready, _looks_like_mp3, load_info
    ) -> None:
        track_public.return_value = {"id": "11", "title": "Song", "artist": "Band", "album": "LP"}
        materialize.return_value = self.audio_path
        load_info.return_value = TrackAlbumInfo("Band", track_number=4, disc_number=1, year="2020")

        self.client.get("/api/tracks/11/download")
        load_info.assert_not_called()

        template_id = self._create_template(
            name="Numbered", track_pattern="{track_number} {title} ({year})",
            playlist_pattern="{album_artist}/{album}/{track_number} {title}",
        )
        response = self.client.get(f"/api/tracks/11/download?template_id={template_id}")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("04%20Song%20%282020%29.mp3", response.headers["content-disposition"])
        load_info.assert_called_once()

    @patch("app.routers.stream.storage.materialize")
    @patch("app.routers.stream.dc.track_public")
    def test_track_download_with_unknown_template_is_404(self, track_public, materialize) -> None:
        response = self.client.get("/api/tracks/11/download?template_id=999")
        self.assertEqual(response.status_code, 404)
        track_public.assert_not_called()
        materialize.assert_not_called()

    @patch("app.services.playlist_export.storage.materialize")
    def test_playlist_export_uses_default_then_explicit_template(self, materialize) -> None:
        materialize.return_value = self.audio_path
        self._create_template(
            name="Default", track_pattern="{title}",
            playlist_pattern="{index}_{title}", is_default=True,
        )
        other = self._create_template(
            name="Other", track_pattern="{title}",
            playlist_pattern="{playlist} - {artists} - {title}",
        )

        def names(url: str) -> list[str]:
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, response.text)
            path = os.path.join(tempfile.mkdtemp(), "out.zip")
            with open(path, "wb") as handle:
                handle.write(response.content)
            with zipfile.ZipFile(path) as archive:
                return archive.namelist()

        base = f"/api/playlists/{self.playlist.id}/export"
        self.assertEqual(names(base), ["01_One.mp3", "02_Two.mp3"])
        self.assertEqual(
            names(f"{base}?template_id={other}"),
            ["Road Trip - Band, Guest - One.mp3", "Road Trip - Band, Guest - Two.mp3"],
        )

    @patch("app.services.playlist_export.storage.materialize")
    def test_playlist_export_with_colliding_template_is_422(self, materialize) -> None:
        template_id = self._create_template(
            name="Album only", track_pattern="{album}", playlist_pattern="{album}",
        )
        response = self.client.get(
            f"/api/playlists/{self.playlist.id}/export?template_id={template_id}"
        )
        self.assertEqual(response.status_code, 422)
        self.assertIn("denselben Dateinamen", response.text)
        materialize.assert_not_called()


if __name__ == "__main__":
    unittest.main()
