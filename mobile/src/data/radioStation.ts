import type { QueryClient } from '@tanstack/react-query';
import type { Genre, Playlist, Track } from '../api/types';
import { queryKeys, type QueryScope } from './queryKeys';
import type { MusicRepository } from './repositories';
import type { RadioStationParams } from '../navigationLinks';
import { orderedUniqueRadioTracks } from '../screens/radioModel';

type RadioSource = Pick<MusicRepository, 'getTrack' | 'getRadio' | 'getGenreProfile' | 'getGenreChart'
  | 'getMood' | 'getPlaylist' | 'getLikes' | 'getSeededRadio'>;

interface RadioPreview {
  name?: string;
  cover?: string;
  artist?: string;
  tracks: Track[];
}

async function fromLibrary(source: RadioSource, tracks: Track[], signal: AbortSignal): Promise<Track[]> {
  const ids = orderedUniqueRadioTracks(tracks).slice(0, 10).map((track) => track.id);
  if (!ids.length) return [];
  if (!source.getSeededRadio) throw new Error('Seeded radio endpoint unavailable');
  const results = await source.getSeededRadio({ track_ids: ids, limit: 30 }, signal);
  return orderedUniqueRadioTracks(results);
}

/** A station query is read-only. Even a late response cannot replace the playing queue. */
export async function fetchRadioStation(
  station: RadioStationParams,
  source: RadioSource,
  client: Pick<QueryClient, 'getQueryData'>,
  scope: QueryScope,
  signal: AbortSignal,
): Promise<RadioPreview> {
  switch (station.kind) {
    case 'song': {
      const id = station.stationId;
      const [song, tracks] = await Promise.all([
        client.getQueryData<Track>(queryKeys.catalog.track(id)) ?? source.getTrack(id, signal),
        source.getRadio(id, signal),
      ]);
      if (song.id !== id || !song.title.trim()) throw new Error('Invalid song radio seed');
      const fresh = orderedUniqueRadioTracks(tracks).filter((track) => track.id !== id);
      return {
        name: song.title,
        artist: song.artist,
        cover: song.cover,
        tracks: fresh.length > 0 ? [song, ...fresh] : [],
      };
    }
    case 'genre': {
      const id = station.stationId;
      const [genre, chart] = await Promise.all([
        client.getQueryData<Genre[]>(queryKeys.catalog.genres())?.find((item) => item.id === id)
          ?? source.getGenreProfile(id, signal),
        source.getGenreChart(id, signal),
      ]);
      if (genre.id !== id || !genre.name.trim()) throw new Error('Invalid genre radio seed');
      return { name: genre.name, cover: genre.picture, tracks: orderedUniqueRadioTracks(chart.tracks) };
    }
    case 'mood':
    case 'tag':
      return { tracks: orderedUniqueRadioTracks(await source.getMood(station.stationId, signal)) };
    case 'playlist': {
      const playlistId = Number(station.stationId);
      const playlist = client.getQueryData<Playlist>(queryKeys.playlists.detail(scope, playlistId))
        ?? await source.getPlaylist(playlistId, signal);
      if (playlist.id !== playlistId || !playlist.name.trim()) throw new Error('Invalid playlist radio seed');
      return {
        name: playlist.name,
        cover: playlist.cover_url ?? undefined,
        tracks: await fromLibrary(source, playlist.tracks, signal),
      };
    }
    case 'liked': {
      const likes = client.getQueryData<Track[]>(queryKeys.library.likes(scope)) ?? await source.getLikes(signal);
      return { tracks: await fromLibrary(source, likes, signal) };
    }
  }
}
