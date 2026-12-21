import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtistSummary } from '../api/types';
import { pressBack, requests, resetServer, server } from '../test/app';
import { elements, queryByTestId } from '../test/render';
import { history, openScreen, queryClient, song, type OpenScreen } from '../test/screen';
import { resetTvFocusRegistryForTests, setTvModeOverride, tvFocusRegistry } from '../tv';
import LibraryScreen from './LibraryScreen';

const nav = vi.hoisted(() => ({ focused: true }));
const view = vi.hoisted(() => ({ window: { width: 412, height: 915, scale: 2, fontScale: 1 } }));
const player = vi.hoisted(() => ({ playTrackRow: vi.fn(), playTracks: vi.fn(), togglePlay: vi.fn() }));

vi.mock('react-native', async () => ({
  ...(await import('../test/app')).reactNative(),
  useWindowDimensions: () => view.window,
}));
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => nav.focused }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null } }));
vi.mock('@react-native-community/netinfo', () => ({ default: { addEventListener: () => () => undefined } }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../hooks/useHaptics', () => ({ triggerHaptic: vi.fn(), useHaptics: () => ({ trigger: vi.fn() }) }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../components/library/autoBrowse', () => ({ refreshAutoBrowse: vi.fn(), refreshOfflineAutoBrowse: vi.fn() }));
vi.mock('../offline/runtime', () => ({}));
vi.mock('../offline/wifiQueue', () => ({}));
vi.mock('../player/controller', () => player);
vi.mock('../player/player', () => ({ default: {} }));
vi.mock('../navigation/headerChrome', () => ({ TabRootProfileAction: 'ProfileAction' }));
vi.mock('../components/library/LibraryRecentRow', () => ({ LibraryRecentRow: 'LibraryRecentRow' }));
vi.mock('../offline/autoLikedDownloads', () => ({
  useAutoLikedOffline: () => ({ scope: null, settings: { enabled: false }, failures: [], excludedTrackIds: [] }),
}));

const horizon = {
  id: '55', title: 'Horizon', artist: 'Solstice', artist_id: '9', cover: '', release_date: '2026-01-01',
  track_count: 1, saved_at: '2026-12-01T10:00:00',
};
const heard = ['1', '2', '3', '4', '5', '6'].map((id) => song(id, `Song ${id}`));
const ALBUMS = 'GET /api/me/albums?sort=recent';
const artists = (...ids: string[]): ArtistSummary[] => ids.map((id) => ({ id, name: `Band ${id}`, picture: '' }));

let screen: OpenScreen;
let client: ReturnType<typeof queryClient>;
const callbacks = {
  onOpenPlaylist: vi.fn(), onOpenAlbum: vi.fn(), onOpenArtist: vi.fn(), onOpenFolder: vi.fn(), onOpenHistory: vi.fn(),
};
const library = <LibraryScreen {...callbacks} />;
async function open() {
  client = queryClient();
  screen = openScreen(library, client);
  await screen.settle();
}
const spinner = () => screen.props('library-list').refreshControl as React.ReactElement<{
  refreshing: boolean;
  onRefresh: () => void;
}>;

beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  nav.focused = true;
  view.window = { width: 412, height: 915, scale: 2, fontScale: 1 };
  Object.assign(server, {
    getPlaylists: () => [],
    getPlaylistFolders: () => [],
    getMyPlaylistInvitations: () => [],
    getLikes: () => [song('1', 'First')],
    getStats: () => history(heard),
    getFollowingArtists: () => artists('9'),
    [ALBUMS]: () => [horizon],
    'GET /api/me/library/pins': () => [],
  });
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
  resetTvFocusRegistryForTests();
});

describe('LibraryScreen', () => {
  it('opens a saved album', async () => {
    await open();
    await screen.press('library-filter-albums');
    expect(screen.shows('library-following-9')).toBe(false);
    await screen.press('library-album-55');
    expect(callbacks.onOpenAlbum).toHaveBeenCalledExactlyOnceWith({ albumId: '55', title: 'Horizon' });
  });

  it('asks for everything again on pull, invitations included', async () => {
    await open();
    requests.length = 0;
    spinner().props.onRefresh();
    expect(spinner().props.refreshing).toBe(true);
    await screen.settle();
    expect(spinner().props.refreshing).toBe(false);
    for (const request of [ALBUMS, 'getPlaylists', 'getLikes', 'getStats', 'getFollowingArtists', 'getMyPlaylistInvitations']) {
      expect(requests).toContain(request);
    }
  });

  it('does not spin while a like updates the list in the background', async () => {
    await open();
    server.getLikes = () => new Promise(() => undefined);
    void client.invalidateQueries();
    await screen.settle();
    expect(client.isFetching()).toBe(1);
    expect(spinner().props.refreshing).toBe(false);
  });

  it('opens the history for everything recently heard', async () => {
    await open();
    await screen.press('library-section-recent-show-all');
    expect(callbacks.onOpenHistory).toHaveBeenCalledOnce();
    expect(screen.shows('library-following-9')).toBe(true);
  });

  it('goes back to everything with Back, but only while the tab is in front', async () => {
    await open();
    expect(pressBack()).toBe(false);
    await screen.press('library-filter-liked');
    expect(screen.shows('library-following-9')).toBe(false);
    nav.focused = false;
    screen.rerender(library);
    expect(pressBack()).toBe(false);
    nav.focused = true;
    screen.rerender(library);
    expect(pressBack()).toBe(true);
    expect(screen.shows('library-following-9')).toBe(true);
  });

  describe('on TV', () => {
    beforeEach(() => {
      setTvModeOverride(true);
      view.window = { width: 1280, height: 720, scale: 1.5, fontScale: 1 };
      server.getLikes = () => [];
      server[ALBUMS] = () => [];
      server.getFollowingArtists = () => artists('1', '2', '3');
    });

    it('is only for browsing and playing, two cards a row', async () => {
      await open();
      for (const testID of ['library-create-playlist', 'library-invitations', 'library-filters']) {
        expect(screen.shows(testID)).toBe(false);
      }
      expect(requests).not.toContain('getMyPlaylistInvitations');
      const cards = elements(screen.tree)
        .map((element) => ['1', '2', '3'].filter((id) => queryByTestId(element, `library-following-${id}`) !== null))
        .filter((ids) => ids.length > 1 && ids.length < 3);
      expect(cards[0]).toEqual(['1', '2']);
    });

    it('gives the first card the focus until it had it once', async () => {
      await open();
      expect(screen.props('library-following-1').hasTVPreferredFocus).toBe(true);
      expect(screen.props('library-following-2').hasTVPreferredFocus).toBeFalsy();
      (screen.props('library-following-1').onFocus as () => void)();
      screen.rerender(<LibraryScreen {...callbacks} onOpenArtist={vi.fn()} />);
      expect(screen.props('library-following-1').hasTVPreferredFocus).toBeFalsy();
    });

    it('takes the focus back only while the tab is in front', async () => {
      const requestFocus = vi.fn();
      tvFocusRegistry.register('last-card', { requestFocus }, 'library');
      tvFocusRegistry.recordFocus('last-card');
      nav.focused = false;
      await open();
      expect(requestFocus).not.toHaveBeenCalled();
      nav.focused = true;
      screen.rerender(library);
      expect(requestFocus).toHaveBeenCalledOnce();
    });
  });
});
