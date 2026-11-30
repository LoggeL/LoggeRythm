"""Build downloadable ZIP archives containing a playlist's audio files.

Entry paths follow the user's download template; with folders in the
pattern (e.g. ``{album_artist}/{album}/{track_number} {title}``) the archive
matches the Artist/Album layout of media servers such as Jellyfin: every
album folder gets a ``cover.jpg`` and FLAC files are tagged, since Deezer
delivers them without metadata.
"""

import os
import posixpath
import re
import subprocess
import tempfile
import zipfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass

import requests

from . import deezer, storage
from .download_templates import (
    BUILTIN_PLAYLIST_PATTERN,
    TemplateRenderError,
    TemplateTrack,
    TrackAlbumInfo,
    needs_album_info,
    render_playlist_entry_stem,
    safe_filename_component,
)
from .track_album_info import load_album_info

AlbumInfoLoader = Callable[[str, dict[str, str]], TrackAlbumInfo]
FOLDER_COVER_NAME = "cover.jpg"

_COVER_SIZE_RE = re.compile(r"/\d+x\d+(-\d+-\d+-\d+-\d+)?\.jpg$", re.IGNORECASE)


class PlaylistExportError(RuntimeError):
    """A playlist could not be exported completely."""


class PlaylistNamingError(PlaylistExportError):
    """The chosen filename template cannot name every playlist entry uniquely."""


@dataclass(frozen=True)
class PlaylistExportTrack:
    deezer_id: str
    artist: str
    title: str
    cover_url: str | None = None
    album: str = ""
    # Every credited performer; empty means "only the primary artist".
    artists: tuple[str, ...] = ()

    def template_track(self, album_info: TrackAlbumInfo | None = None) -> TemplateTrack:
        return TemplateTrack(
            deezer_id=self.deezer_id,
            title=self.title,
            artist=self.artist,
            artists=self.artists or (self.artist,),
            album=self.album,
            album_info=album_info,
        )


def _tag_flac(source_path: str, dest_path: str, track: TemplateTrack) -> None:
    """Copy a FLAC stream to ``dest_path`` with Vorbis comments for media servers."""
    info = track.album_info
    if info is None:
        raise ValueError(f"Track {track.deezer_id}: FLAC tagging needs album info.")
    tags = {
        "title": track.title,
        # Jellyfin splits multiple artists on ";".
        "artist": "; ".join(name for name in track.artists if name.strip()) or track.artist,
        "album": track.album,
        "album_artist": info.album_artist,
        "track": str(info.track_number),
        "disc": str(info.disc_number),
        "date": info.year,
    }
    command = ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y", "-i", source_path,
               "-map", "0:a:0", "-c", "copy"]
    for key, value in tags.items():
        command += ["-metadata", f"{key}={value}"]
    command.append(dest_path)
    try:
        subprocess.run(command, check=True, capture_output=True, timeout=300)
    except (OSError, subprocess.SubprocessError) as exc:
        reason = str(exc)
        if isinstance(exc, subprocess.CalledProcessError) and exc.stderr:
            reason = exc.stderr.decode(errors="replace").strip()
        raise PlaylistExportError(f"FLAC tagging failed: {reason}") from exc


def _hi_res_cover_url(url: str) -> str:
    if "dzcdn.net/images/cover/" in url:
        return _COVER_SIZE_RE.sub("/1200x1200.jpg", url)
    return url


def _fetch_cover_jpeg(cover_url: str, cache: dict[str, bytes]) -> bytes:
    hi_res = _hi_res_cover_url(cover_url)
    if hi_res in cache:
        return cache[hi_res]
    resp = requests.get(hi_res, timeout=(5, 15))
    resp.raise_for_status()
    data = resp.content
    if not data:
        raise PlaylistExportError(f"Empty cover image response from {hi_res}")
    cache[hi_res] = data
    return data


def load_album_infos(
    tracks: Sequence[PlaylistExportTrack],
    loader: AlbumInfoLoader,
) -> list[TrackAlbumInfo]:
    """Album context for every track, failing with the track that could not be resolved."""
    album_artists: dict[str, str] = {}
    infos: list[TrackAlbumInfo] = []
    for index, track in enumerate(tracks, start=1):
        try:
            infos.append(loader(track.deezer_id, album_artists))
        except Exception as exc:  # noqa: BLE001 - add track context
            raise PlaylistExportError(
                f"Album-Infos für Track {index} „{track.artist} – {track.title}“ "
                f"konnten nicht geladen werden: {exc}"
            ) from exc
    return infos


def playlist_entry_stems(
    playlist_name: str,
    tracks: Sequence[PlaylistExportTrack],
    entry_pattern: str,
    album_infos: Sequence[TrackAlbumInfo] | None = None,
) -> list[str]:
    """Render every ZIP entry name (without extension) before any audio is fetched.

    Raises :class:`PlaylistNamingError` naming the track when a name cannot be
    rendered or when two entries would collide inside the archive.
    """
    stems: list[str] = []
    first_index_by_stem: dict[str, int] = {}
    total = len(tracks)
    for index, track in enumerate(tracks, start=1):
        if not track.deezer_id.isdigit():
            raise PlaylistExportError(
                f"Track {index} has an invalid Deezer id: {track.deezer_id!r}."
            )
        try:
            stem = render_playlist_entry_stem(
                entry_pattern,
                track.template_track(album_infos[index - 1] if album_infos else None),
                index=index,
                total=total,
                playlist_name=playlist_name,
            )
        except TemplateRenderError as exc:
            raise PlaylistNamingError(
                f"Track {index} „{track.artist} – {track.title}“ kann mit der "
                f"Vorlage „{entry_pattern}“ nicht benannt werden: {exc}"
            ) from exc
        key = stem.casefold()
        if key in first_index_by_stem:
            raise PlaylistNamingError(
                f"Die Vorlage „{entry_pattern}“ ergibt für Track "
                f"{first_index_by_stem[key]} und Track {index} denselben Dateinamen "
                f"„{stem}“. Ergänze z. B. {{index}}."
            )
        first_index_by_stem[key] = index
        stems.append(stem)
    return stems


def build_playlist_archive(
    playlist_name: str,
    tracks: Sequence[PlaylistExportTrack],
    *,
    requested_by_user_id: int | None = None,
    entry_pattern: str = BUILTIN_PLAYLIST_PATTERN,
    album_info_loader: AlbumInfoLoader = load_album_info,
) -> tuple[str, str]:
    """Materialize every track and return ``(temp_path, download_filename)``.

    The export is all-or-nothing: a failed track removes the temporary archive
    and raises a contextual error instead of returning a partial playlist.
    """
    if not tracks:
        raise PlaylistExportError("An empty playlist cannot be exported.")

    try:
        safe_playlist_name = safe_filename_component(playlist_name, "Playlist-Name")
    except TemplateRenderError as exc:
        raise PlaylistNamingError(f"Playlist-Name ist als Dateiname ungeeignet: {exc}") from exc
    archive_filename = f"{safe_playlist_name}.zip"
    album_infos: list[TrackAlbumInfo | None] = [None] * len(tracks)
    if needs_album_info(entry_pattern):
        album_infos = list(load_album_infos(tracks, album_info_loader))
    entry_stems = playlist_entry_stems(
        playlist_name,
        tracks,
        entry_pattern,
        album_infos if needs_album_info(entry_pattern) else None,
    )
    album_artist_cache: dict[str, str] = {}
    # First cover per album folder, written as cover.jpg (Jellyfin prefers it).
    folder_covers: dict[str, str] = {}
    fd, archive_path = tempfile.mkstemp(
        prefix="loggerhythm-playlist-",
        suffix=".zip",
    )
    os.close(fd)

    cover_cache: dict[str, bytes] = {}
    try:
        with zipfile.ZipFile(
            archive_path,
            mode="w",
            compression=zipfile.ZIP_STORED,
        ) as archive:
            for index, (track, entry_stem) in enumerate(
                zip(tracks, entry_stems, strict=True), start=1
            ):
                tagged_tmp: str | None = None
                try:
                    source_path = storage.materialize(
                        track.deezer_id,
                        requested_by_user_id=requested_by_user_id,
                        source="playlist_export",
                    )
                    is_flac = storage.media_type_for_path(source_path) == "audio/flac"
                    ext = "flac" if is_flac else "mp3"
                    write_path = source_path
                    if is_flac:
                        if album_infos[index - 1] is None:
                            album_infos[index - 1] = album_info_loader(
                                track.deezer_id, album_artist_cache
                            )
                        tfd, tagged_tmp = tempfile.mkstemp(
                            prefix="loggerhythm-export-track-",
                            suffix=".flac",
                        )
                        os.close(tfd)
                        _tag_flac(
                            source_path,
                            tagged_tmp,
                            track.template_track(album_infos[index - 1]),
                        )
                        write_path = tagged_tmp
                    elif track.cover_url and storage.looks_like_mp3(source_path):
                        cover_bytes = _fetch_cover_jpeg(track.cover_url, cover_cache)
                        tfd, tagged_tmp = tempfile.mkstemp(
                            prefix="loggerhythm-export-track-",
                            suffix=".mp3",
                        )
                        os.close(tfd)
                        deezer.inject_cover_art_to_mp3(source_path, cover_bytes, tagged_tmp)
                        write_path = tagged_tmp
                    archive.write(
                        write_path,
                        arcname=f"{entry_stem}.{ext}",
                    )
                    folder = posixpath.dirname(entry_stem)
                    if folder and track.cover_url and folder not in folder_covers:
                        folder_covers[folder] = track.cover_url
                except Exception as exc:  # noqa: BLE001 - add track context
                    raise PlaylistExportError(
                        f"Could not export track {index} “{track.artist} – "
                        f"{track.title}”: {exc}"
                    ) from exc
                finally:
                    if tagged_tmp and os.path.exists(tagged_tmp):
                        os.remove(tagged_tmp)
            for folder, cover_url in folder_covers.items():
                try:
                    archive.writestr(
                        f"{folder}/{FOLDER_COVER_NAME}",
                        _fetch_cover_jpeg(cover_url, cover_cache),
                    )
                except Exception as exc:  # noqa: BLE001 - add folder context
                    raise PlaylistExportError(
                        f"Cover für Ordner „{folder}“ konnte nicht geladen werden: {exc}"
                    ) from exc
    except Exception:
        os.remove(archive_path)
        raise

    return archive_path, archive_filename
