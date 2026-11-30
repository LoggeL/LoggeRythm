"""Playlist exports laid out for media servers such as Jellyfin."""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from app.services import deezer_client as dc
from app.services.download_templates import TrackAlbumInfo
from app.services.playlist_export import (
    PlaylistExportError,
    PlaylistExportTrack,
    build_playlist_archive,
)
from app.services.track_album_info import load_album_info

JELLYFIN = "{album_artist}/{album}/{disc_number}-{track_number} {title}"

INFOS = {
    "1": TrackAlbumInfo("Daft Punk", track_number=1, disc_number=1, year="2001"),
    "2": TrackAlbumInfo("Daft Punk", track_number=2, disc_number=1, year="2001"),
    "3": TrackAlbumInfo("Various Artists", track_number=7, disc_number=2, year="1999"),
}


def _loader(calls: list[str]):
    def load(deezer_id: str, _album_artists: dict[str, str]) -> TrackAlbumInfo:
        calls.append(deezer_id)
        return INFOS[deezer_id]

    return load


class JellyfinLayoutTests(unittest.TestCase):
    def setUp(self) -> None:
        fd, self.mp3_path = tempfile.mkstemp(suffix=".mp3")
        with os.fdopen(fd, "wb") as audio:
            audio.write(b"ID3-not-really")
        self.addCleanup(os.remove, self.mp3_path)
        self.tracks = [
            PlaylistExportTrack("1", "Daft Punk", "One More Time", cover_url="https://c/1.jpg", album="Discovery"),
            PlaylistExportTrack("2", "Daft Punk", "Aerodynamic", cover_url="https://c/1.jpg", album="Discovery"),
            PlaylistExportTrack("3", "Moby", "Porcelain", cover_url="https://c/3.jpg", album="Hits"),
        ]

    def _names(self, archive_path: str) -> list[str]:
        with zipfile.ZipFile(archive_path) as archive:
            return archive.namelist()

    @patch("app.services.playlist_export._fetch_cover_jpeg", side_effect=lambda url, cache: f"jpeg:{url}".encode())
    @patch("app.services.playlist_export.storage.looks_like_mp3", return_value=False)
    @patch("app.services.playlist_export.storage.media_type_for_path", return_value="audio/mpeg")
    @patch("app.services.playlist_export.storage.materialize")
    def test_album_folders_with_one_cover_each(self, materialize, _media, _mp3, _cover) -> None:
        materialize.return_value = self.mp3_path
        calls: list[str] = []
        archive_path, _ = build_playlist_archive(
            "Mix", self.tracks, entry_pattern=JELLYFIN, album_info_loader=_loader(calls)
        )
        self.addCleanup(os.remove, archive_path)

        self.assertEqual(calls, ["1", "2", "3"])
        self.assertEqual(
            self._names(archive_path),
            [
                "Daft Punk/Discovery/1-01 One More Time.mp3",
                "Daft Punk/Discovery/1-02 Aerodynamic.mp3",
                "Various Artists/Hits/2-07 Porcelain.mp3",
                "Daft Punk/Discovery/cover.jpg",
                "Various Artists/Hits/cover.jpg",
            ],
        )
        with zipfile.ZipFile(archive_path) as archive:
            self.assertEqual(archive.read("Various Artists/Hits/cover.jpg"), b"jpeg:https://c/3.jpg")

    @patch("app.services.playlist_export.storage.materialize")
    def test_flat_patterns_skip_album_lookups_and_covers(self, materialize) -> None:
        materialize.return_value = self.mp3_path
        calls: list[str] = []
        with patch("app.services.playlist_export.storage.looks_like_mp3", return_value=False):
            archive_path, _ = build_playlist_archive(
                "Mix", self.tracks, album_info_loader=_loader(calls)
            )
        self.addCleanup(os.remove, archive_path)
        self.assertEqual(calls, [])
        self.assertNotIn("cover.jpg", " ".join(self._names(archive_path)))

    def test_failed_album_lookup_names_the_track_before_fetching_audio(self) -> None:
        def failing(deezer_id: str, _cache: dict[str, str]) -> TrackAlbumInfo:
            raise dc.DeezerClientError("Deezer track 2 has no album.")

        with patch("app.services.playlist_export.storage.materialize") as materialize:
            with self.assertRaisesRegex(PlaylistExportError, "Track 1 „Daft Punk – One More Time“.*no album"):
                build_playlist_archive("Mix", self.tracks, entry_pattern=JELLYFIN, album_info_loader=failing)
            materialize.assert_not_called()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg not installed")
    def test_flac_entries_get_vorbis_tags(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            flac = os.path.join(directory, "3.flac")
            subprocess.run(
                ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", flac],
                check=True,
            )
            original = open(flac, "rb").read()
            calls: list[str] = []
            track = PlaylistExportTrack(
                "3", "Moby", "Porcelain", album="Hits", artists=("Moby", "Guest")
            )
            with patch("app.services.playlist_export.storage.materialize", return_value=flac):
                # A flat pattern needs no album info for naming; FLAC tags still do.
                archive_path, _ = build_playlist_archive(
                    "Mix", [track], entry_pattern="{index} {title}", album_info_loader=_loader(calls)
                )
            self.addCleanup(os.remove, archive_path)
            self.assertEqual(calls, ["3"])
            self.assertEqual(open(flac, "rb").read(), original)

            extracted = os.path.join(directory, "out.flac")
            with zipfile.ZipFile(archive_path) as archive:
                self.assertEqual(archive.namelist(), ["01 Porcelain.flac"])
                with open(extracted, "wb") as handle:
                    handle.write(archive.read("01 Porcelain.flac"))
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "format_tags", "-of", "json", extracted],
                check=True, capture_output=True,
            )
            tags = {k.lower(): v for k, v in json.loads(probe.stdout)["format"]["tags"].items()}
            self.assertEqual(tags["title"], "Porcelain")
            self.assertEqual(tags["artist"], "Moby; Guest")
            self.assertEqual(tags["album"], "Hits")
            self.assertEqual(tags["album_artist"], "Various Artists")
            self.assertEqual(tags["track"], "7")
            self.assertEqual(tags["disc"], "2")
            self.assertEqual(tags["date"], "1999")


class AlbumInfoLoaderTests(unittest.TestCase):
    def test_loads_each_album_artist_once(self) -> None:
        responses = {
            "/track/1": {"track_position": 4, "disk_number": 1, "release_date": "2001-03-12", "album": {"id": 9}},
            "/track/2": {"track_position": 5, "disk_number": 1, "release_date": "2001-03-12", "album": {"id": 9}},
            "/album/9": {"artist": {"name": "Daft Punk"}},
        }
        calls: list[str] = []

        def fake_get(path: str) -> dict:
            calls.append(path)
            return responses[path]

        cache: dict[str, str] = {}
        with patch.object(dc, "_public_get", side_effect=fake_get):
            first = load_album_info("1", cache)
            second = load_album_info("2", cache)
        self.assertEqual(first, TrackAlbumInfo("Daft Punk", 4, 1, "2001"))
        self.assertEqual(second.track_number, 5)
        self.assertEqual(calls, ["/track/1", "/album/9", "/track/2"])

    def test_missing_fields_fail_with_the_track_id(self) -> None:
        cases = {
            "no album": {"track_position": 1, "disk_number": 1, "release_date": "2001-01-01"},
            "track_position": {"disk_number": 1, "release_date": "2001-01-01", "album": {"id": 9}},
            "disk_number": {"track_position": 1, "disk_number": 0, "release_date": "2001-01-01", "album": {"id": 9}},
            "release date": {"track_position": 1, "disk_number": 1, "release_date": "", "album": {"id": 9}},
        }
        for message, track in cases.items():
            with self.subTest(message=message):
                with patch.object(dc, "_public_get", side_effect=lambda path, t=track: t):
                    with self.assertRaisesRegex(dc.DeezerClientError, f"7.*{message}"):
                        load_album_info("7", {"9": "Artist"})


if __name__ == "__main__":
    unittest.main()
