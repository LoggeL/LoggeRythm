import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';
import { ApiError } from '../api/error';
import { strings } from '../localization';
import { pressBack, resetServer, server } from '../test/app';
import { mount, type MountedScreen } from '../test/mount';
import { byTestId, queryByTestId, textContent } from '../test/render';
import { setTvModeOverride, tvFocusRegistry } from '../tv';
import SearchScreen from './SearchScreen';

const player = vi.hoisted(() => ({
  /** Seed of the track radio that is playing. */
  seed: null as string | null,
  playTrackWithRadio: vi.fn(),
  playTracks: vi.fn(),
}));

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => ({ isReady: () => false }),
  useIsFocused: () => true,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
    getAllKeys: async () => [],
  },
}));
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
vi.mock('../social/sendToFriend/api', async (original) =>
  (await import('../test/app')).endpoints(await original()));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../localization/LocaleProvider', () => ({ useLocaleRevision: () => 'de' }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, display_name: 'Ada' } }) }));
vi.mock('../navigation/headerChrome', () => ({ TabRootProfileAction: 'ProfileAction' }));
vi.mock('../components/search/SpotifyImportPanel', () => ({
  default: ({ header }: { header: React.ReactNode }) => header,
}));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/TrackLikeButton', () => ({ default: 'TrackLikeButton' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../components/player/TrackPresentationProvider', () => ({
  useTrackPresentation: (row: { trackId: string; queueContext?: { type: string; id: string } }) => {
    const active = row.queueContext?.type === 'radio' && row.queueContext.id === player.seed
      && row.trackId === player.seed;
    return {
      active,
      playback: active ? 'playing' : 'idle',
      serverCache: 'unknown',
      explicitDownload: { kind: 'none' },
    };
  },
}));
vi.mock('../player/controller', () => ({
  playTrackWithRadio: player.playTrackWithRadio,
  playTracks: player.playTracks,
  TrackRadioError: class TrackRadioError extends Error {},
}));

function song(id: string, title: string): Track {
  return {
    id, title, artist: `Band ${id}`, artist_id: id, artists: [{ id, name: `Band ${id}` }],
    album: `Album ${id}`, album_id: id, cover: '', duration_sec: 180, preview_url: null, rank: 0, release_date: '',
  };
}
const saved = song('1', 'Moonlight at Home');
const found = [song('21', 'Moonlight One'), song('22', 'Moonlight Two')];

let screen: MountedScreen;
let client: QueryClient;
const open = {
  onOpenAlbum: vi.fn(),
  onOpenArtist: vi.fn(),
  onOpenGenre: vi.fn(),
  onOpenProfile: vi.fn(),
  onOpenPromptMix: vi.fn(),
};

function openScreen() {
  screen = mount(
    <QueryClientProvider client={client}>
      <SearchScreen {...open} />
    </QueryClientProvider>,
  );
}
const shows = (testID: string) => queryByTestId(screen.tree, testID) !== null;
const press = (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)();
const type = (text: string) =>
  (byTestId(screen.tree, 'search-input').props.onChangeText as (value: string) => void)(text);
/** Types and presses the search key, so the test does not wait for the typing pause. */
async function search(text: string) {
  type(text);
  (byTestId(screen.tree, 'search-input').props.onSubmitEditing as () => void)();
  await screen.settle();
}
/** The failure on screen, with its technical cause opened. */
function actionError(): string[] {
  press('search-action-error-detail-toggle');
  return textContent(byTestId(screen.tree, 'search-action-error'));
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  resetServer();
  Object.assign(server, {
    getGenres: () => [{ id: '132', name: 'Pop', picture: '' }],
    getLikes: () => [saved],
    searchLyrics: () => [],
    searchTracks: () => found,
    searchAlbums: () => [],
    searchArtists: () => [],
    searchPlaylists: () => [],
    searchUsers: () => [],
    getTrackPlayCounts: () => ({}),
    getCachedTrackIds: () => ({ ids: [] }),
  });
  player.seed = null;
  player.playTrackWithRadio.mockReset().mockResolvedValue(undefined);
  player.playTracks.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  client.clear();
  setTvModeOverride(null);
  vi.restoreAllMocks();
});

describe('SearchScreen', () => {
  it('includes line matches in All, seeks to a repeat and removes old actions on edit', async () => {
    server.searchTracks = () => [];
    server.searchLyrics = () => [{
      track: found[0], excerpt: 'blue glass', highlights: [0, 1], times: [15, 70], approximate: false,
    }];
    openScreen();
    await search('blue glass');
    expect(shows('search-results-empty')).toBe(false);
    expect(shows('lyric-seek-21-15')).toBe(true);
    press('lyric-seek-21-70');
    expect(player.playTrackWithRadio).toHaveBeenCalledWith(found[0], 70);
    type('other title');
    expect(shows('lyric-hit-21')).toBe(false);
  });

  it('keeps the first and last occurrence handy and can reveal the rest for one search word', async () => {
    server.searchTracks = () => [];
    server.searchLyrics = () => [{
      track: found[0], excerpt: 'blue glass', highlights: [1], times: [0, 5, 15, 30, 70], approximate: false,
    }];
    openScreen();
    await search('glass');
    expect(shows('lyric-seek-21-0')).toBe(true);
    expect(shows('lyric-seek-21-70')).toBe(true);
    expect(shows('lyric-seek-21-15')).toBe(false);
    press('lyric-times-21');
    expect(shows('lyric-seek-21-15')).toBe(true);
    press('lyric-seek-21-15');
    expect(player.playTrackWithRadio).toHaveBeenCalledWith(found[0], 15);
  });

  it('allows a private single-word search before typing without contacting the catalog', async () => {
    const catalog = vi.fn(() => []);
    server.searchTracks = catalog;
    server.searchLyrics = () => [{
      track: found[0], excerpt: 'glass', highlights: [0], times: [], approximate: false,
    }];
    openScreen();
    press('search-tab-lyrics');
    await search('gl');
    expect(shows('search-lyrics-hint')).toBe(true);
    await search('glass');
    expect(shows('lyric-hit-21')).toBe(true);
    expect(catalog).not.toHaveBeenCalled();
    expect(textContent(byTestId(screen.tree, 'lyric-hit-21'))).toContain('Ohne Zeitmarke');
  });

  it('offers genres before anything is typed', async () => {
    openScreen();
    await screen.settle();
    expect(shows('search-genre-browse')).toBe(true);
    expect(textContent(screen.tree)).toContain('Pop');
  });

  it('offers a past search again', async () => {
    openScreen();
    await screen.settle();
    expect(shows('search-recent-item-0')).toBe(false);
    await search('moonlight');
    type('');
    expect(shows('search-recent-item-0')).toBe(true);
    press('search-recent-open-0');
    expect(byTestId(screen.tree, 'search-input').props.value).toBe('moonlight');
    await screen.settle();
    expect(shows('search-track-21-0')).toBe(true);
  });

  it('plays the tapped result with its own radio and marks its row', async () => {
    openScreen();
    await search('moonlight');
    press('search-track-22-1');
    expect(player.playTrackWithRadio.mock.calls).toEqual([[found[1]]]);

    player.seed = '22';
    type('moonlight ');
    expect(byTestId(screen.tree, 'search-track-22-1').props.accessibilityState).toMatchObject({ selected: true });
    expect(byTestId(screen.tree, 'search-track-21-0').props.accessibilityState).toMatchObject({ selected: false });
  });

  it('shows and plays saved songs while the text is still being typed', async () => {
    openScreen();
    await screen.settle();
    type('moonli');
    expect(shows('search-debounce-status')).toBe(true);
    expect(shows('search-section-library')).toBe(true);
    press('search-library-track-1');
    expect(player.playTrackWithRadio.mock.calls).toEqual([[saved]]);
  });

  it('plays the song the top result shows', async () => {
    server.searchTracks = () => [found[1], saved, found[0]];
    openScreen();
    await search('moonlight');
    expect(byTestId(screen.tree, 'search-top-result').props.accessibilityLabel).toContain('Moonlight Two');
    press('search-top-result');
    expect(player.playTrackWithRadio.mock.calls).toEqual([[found[1]]]);
  });

  it('tells a failed radio from a song that did not start', async () => {
    const { TrackRadioError } = await import('../player/controller');
    openScreen();
    await search('moonlight');
    for (const [error, message] of [
      [new TrackRadioError('radio 503'), strings.search.radioFailed],
      [new Error('no route'), strings.search.playFailed],
    ] as const) {
      player.playTrackWithRadio.mockRejectedValueOnce(error);
      press('search-track-21-0');
      await screen.settle();
      expect(actionError()).toEqual(expect.arrayContaining([message, error.message]));
    }
  });

  it('says why a playlist did not start', async () => {
    server.searchPlaylists = () => [
      { id: '9', title: 'Moonlight Mix', cover: '', track_count: 2, creator: 'Eve' },
    ];
    server.getDeezerPlaylist = () => { throw new ApiError(404, '', 'Playlist is gone'); };
    openScreen();
    await search('moonlight');
    press('search-playlist-9');
    await screen.settle();
    expect(actionError()).toEqual(
      expect.arrayContaining([strings.search.playlistLoadFailed, 'Playlist is gone']),
    );
  });

  it('reports missing liked songs and loads them again on request', async () => {
    server.getLikes = () => { throw new ApiError(500, '', 'likes down'); };
    openScreen();
    await search('moonlight');
    expect(shows('search-library-track-1')).toBe(false);
    expect(shows('search-library-likes-hard-error')).toBe(true);
    server.getLikes = () => [saved];
    press('search-library-likes-hard-error-action');
    await screen.settle();
    expect(shows('search-library-likes-hard-error')).toBe(false);
    expect(shows('search-library-track-1')).toBe(true);
  });

  it('says when nothing was found and clears the text', async () => {
    server.searchTracks = () => [];
    openScreen();
    await search('zzzz');
    expect(shows('search-results-empty')).toBe(true);
    press('search-results-empty-clear');
    expect(byTestId(screen.tree, 'search-input').props.value).toBe('');
    expect(shows('search-genre-browse')).toBe(true);
  });

  it('uses Back to close the import, then to clear the text, then to leave', async () => {
    openScreen();
    await screen.settle();
    expect(pressBack()).toBe(false);
    press('spotify-import-toggle');
    expect(shows('search-input')).toBe(false);
    expect(pressBack()).toBe(true);
    expect(shows('search-input')).toBe(true);
    await search('moonlight');
    expect(pressBack()).toBe(true);
    expect(byTestId(screen.tree, 'search-input').props.value).toBe('');
    expect(pressBack()).toBe(false);
  });

  it('gives the TV remote the search field first', async () => {
    setTvModeOverride(true);
    openScreen();
    await screen.settle();
    expect(tvFocusRegistry.requestFocus('search-input')).toBe(true);
    expect(byTestId(screen.tree, 'search-input').props.hasTVPreferredFocus).toBe(true);
  });
});
