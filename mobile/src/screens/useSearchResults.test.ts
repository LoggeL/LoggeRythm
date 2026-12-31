import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';
import { useSearchResults } from './useSearchResults';

const harness = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  requests: [] as { name: string; args: unknown[] }[],
}));

// House style: no renderer. Memoized values are computed once, synchronously.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useMemo: <T,>(create: () => T): T => create(),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey: [string]; enabled: boolean }) => {
    const data = options.enabled ? harness.data.get(options.queryKey[0]) : undefined;
    return {
      data,
      error: null,
      isPending: data === undefined,
      isFetching: false,
      isStale: false,
      fetchStatus: 'idle',
      refetch: vi.fn(async () => undefined),
    };
  },
}));
vi.mock('../data', () => {
  const query = (name: string) => (...args: unknown[]) => {
    harness.requests.push({ name, args });
    return { queryKey: [name] };
  };
  return {
    musicQueries: {
      searchTracks: query('searchTracks'),
      searchLyrics: query('searchLyrics'),
      searchAlbums: query('searchAlbums'),
      searchArtists: query('searchArtists'),
      searchPlaylists: query('searchPlaylists'),
      trackPlayCounts: query('trackPlayCounts'),
      cachedTrackIds: query('cachedTrackIds'),
    },
  };
});

vi.mock('../social/sendToFriend/queries', () => ({
  usePeopleSearch: (scope: string, query: string, enabled: boolean) => {
    harness.requests.push({ name: 'peopleSearch', args: [scope, query, enabled] });
    const data = enabled ? harness.data.get('peopleSearch') : undefined;
    return {
      data,
      error: null,
      isPending: data === undefined,
      isFetching: false,
      isStale: false,
      fetchStatus: 'idle',
      refetch: vi.fn(async () => undefined),
    };
  },
}));

const profile = (id: number) => ({
  id,
  display_name: `Listener ${id}`,
  avatar_url: null,
  following: false,
  follows_you: id % 2 === 0,
});

const track = (id: string): Track => ({
  id,
  title: `Track ${id}`,
  artist: 'Artist',
  artist_id: '1',
  artists: [{ id: '1', name: 'Artist' }],
  album: 'Album',
  album_id: '9',
  cover: '',
  duration_sec: 180,
  preview_url: null,
  rank: 0,
  release_date: '',
});

const ids = (tracks: readonly Track[]) => tracks.map(({ id }) => id);
const found = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(track);

function useSearch(libraryTrackIds: ReadonlySet<string>, tab: 'all' | 'track' | 'profile' | 'lyrics' = 'all', query = 'track') {
  return useSearchResults({
    accountScope: 'https://music.test::user:7',
    query,
    ready: true,
    tab,
    sort: 'relevance',
    locale: 'de',
    libraryTrackIds,
  });
}

beforeEach(() => {
  harness.data.clear();
  harness.requests = [];
  harness.data.set('searchTracks', found);
  harness.data.set('searchAlbums', []);
  harness.data.set('searchArtists', []);
  harness.data.set('searchPlaylists', []);
  harness.data.set('peopleSearch', []);
});

describe('lyric results in the main search', () => {
  it('finds a phrase under all and searches the stored text alone on the lyrics tab', () => {
    const line = { track: found[0], excerpt: 'test track', highlights: [0, 1], times: [12], approximate: false };
    harness.data.set('searchLyrics', [line]);
    expect(useSearch(new Set(), 'all', 'test track').shownLyrics).toEqual([line]);
    expect(useSearch(new Set(), 'all', 'track').shownLyrics).toEqual([line]);
    expect(useSearch(new Set(), 'all', 'tra').shownLyrics).toEqual([]);
    const text = useSearch(new Set(), 'lyrics', 'track');
    expect(text.shownLyrics).toEqual([line]);
    expect(text.foundTracks).toEqual([]);
    expect(text.owners.map(o => o.key)).toEqual(['lyrics']);
  });
});

describe('useSearchResults library dedupe', () => {
  it('leaves the remote track list untouched without library matches', () => {
    const results = useSearch(new Set());

    expect(ids(results.foundTracks)).toEqual(ids(found));
    expect(ids(results.tracks)).toEqual(ids(found));
    expect(ids(results.shownTracks)).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('removes tracks the library section shows and keeps the remaining order', () => {
    const results = useSearch(new Set(['1', '4']));

    // `tracks` is the queue: play(index) and occurrence indices address it.
    expect(ids(results.tracks)).toEqual(['2', '3', '5', '6', '7', '8', '9']);
    // The all-tab preview is filled from the remaining tracks, not shortened.
    expect(ids(results.shownTracks)).toEqual(['2', '3', '5', '6', '7', '8']);
    expect(results.shownTracks.every((item, index) => results.tracks[index] === item)).toBe(true);
    // The backend order stays available for the top-result decision.
    expect(ids(results.foundTracks)).toEqual(ids(found));
  });

  it('requests play counts only for the remote rows that are shown', () => {
    useSearch(new Set(['1']));

    const request = harness.requests.find(({ name }) => name === 'trackPlayCounts');
    expect((request?.args[0] as { id: string }[]).map(({ id }) => id))
      .toEqual(['2', '3', '4', '5', '6', '7']);
  });

  it('does not report an empty search when every found track is in the library section', () => {
    harness.data.set('searchTracks', [track('1'), track('2')]);

    const results = useSearch(new Set(['1', '2']), 'track');

    expect(results.tracks).toEqual([]);
    expect(results.state.body).toBe('content');
    expect(results.state.resultCount).toBe(2);
  });

  it('still reports an empty search when nothing was found at all', () => {
    harness.data.set('searchTracks', []);

    expect(useSearch(new Set(['1']), 'track').state.body).toBe('empty');
  });
});

describe('useSearchResults profiles', () => {
  it('shows three profiles under "all" and every profile in the profile tab', () => {
    harness.data.set('peopleSearch', [1, 2, 3, 4, 5].map(profile));

    expect(useSearch(new Set()).shownProfiles.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(harness.requests.find(({ name }) => name === 'peopleSearch')?.args)
      .toEqual(['https://music.test::user:7', 'track', true]);

    const onlyProfiles = useSearch(new Set(), 'profile');
    expect(onlyProfiles.shownProfiles.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5]);
    expect(onlyProfiles.wanted).toEqual({
      track: false, album: false, artist: false, playlist: false, profile: true, lyrics: false,
    });
    expect(onlyProfiles.state.body).toBe('content');
  });

  it('reports an empty profile tab and never asks for profiles in a catalog tab', () => {
    expect(useSearch(new Set(), 'profile').state.body).toBe('empty');

    harness.requests = [];
    useSearch(new Set(), 'track');
    expect(harness.requests.find(({ name }) => name === 'peopleSearch')?.args[2]).toBe(false);
  });
});
