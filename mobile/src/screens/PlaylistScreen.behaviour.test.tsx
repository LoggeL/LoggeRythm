import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist, PlaylistSummary } from '../api/types';
import { showTrackActions } from '../components/trackActions';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, queryKeys } from '../data';
import { pressBack, resetServer, server } from '../test/app';
import { byTestId, flatStyle, queryByTestId } from '../test/render';
import { openScreen, queryClient, song, type OpenScreen } from '../test/screen';
import { resetTvFocusRegistryForTests, setTvModeOverride, tvFocusRegistry } from '../tv';
import PlaylistScreen from './PlaylistScreen';

const nav = vi.hoisted(() => ({ focused: true }));
const player = vi.hoisted(() => ({
  playTrackRow: vi.fn(), playTracks: vi.fn(), playSmartShuffle: vi.fn(), togglePlay: vi.fn(),
}));

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
const openRadio = vi.hoisted(() => vi.fn(() => 'opened'));
vi.mock('../navigation/rootNavigation', () => ({ openRadioInActiveTab: openRadio }));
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
vi.mock('../components/library/PlaylistRecommendations', () => ({ PlaylistRecommendations: 'PlaylistRecommendations' }));

const summary: PlaylistSummary = {
  id: 42, name: 'Late Night', description: 'Cached vibes', cover_url: null, is_public: false, track_count: 2,
  owner_id: 7, owner_name: 'Ada', owner_avatar_url: null, is_collaborative: false, is_owner: true,
  is_collaborator: false, can_edit_tracks: true, collaborator_count: 0, is_blend: false, blend_members: [],
};
const playlist = {
  ...summary, collaborators: [], revision: 0,
  tracks: [{ ...song('1', 'First'), playlist_entry_id: 9 }, { ...song('2', 'Second'), playlist_entry_id: 10 }],
} as unknown as Playlist;
const FIRST = 'playlist-track-1-0';

let screen: OpenScreen;
let client: ReturnType<typeof queryClient>;
const page = (
  <PlaylistScreen
    kind="playlist" playlistId={42} name="Late Night"
    onDeleted={vi.fn()} onOpenAlbum={vi.fn()} onOpenArtist={vi.fn()}
  />
);
/** The library list was already seen, so the playlist is known by its summary. */
const open = () => {
  client = queryClient();
  client.setQueryData(queryKeys.playlists.owned(musicCacheScope(getCurrentApiBase(), 7)), [summary]);
  screen = openScreen(page, client);
};

beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  nav.focused = true;
  server.getPlaylist = () => playlist;
  server.getPlaylistFolders = () => [];
  server['GET /api/me/library/pins'] = () => [];
  player.playTrackRow.mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
  resetTvFocusRegistryForTests();
});

describe('PlaylistScreen', () => {
  it('shows what the library already knows while the songs load', async () => {
    open();
    expect(screen.props('playlist-title').children).toBe('Late Night');
    expect(screen.shows('playlist-loading')).toBe(true);
    expect(screen.shows('playlist-empty')).toBe(false);
    await screen.settle();
    expect(screen.shows('playlist-loading')).toBe(false);
    expect(screen.shows(FIRST)).toBe(true);
  });

  it('says that loading failed even when the playlist is known', async () => {
    server.getPlaylist = () => { throw new Error('HTTP 500'); };
    open();
    await screen.settle();
    expect(screen.shows('playlist-error')).toBe(true);
  });

  it('plays the playlist from a tapped song', async () => {
    open();
    await screen.settle();
    (screen.props('playlist-track-2-1').onPlay as () => void)();
    expect(player.playTrackRow).toHaveBeenCalledExactlyOnceWith(playlist.tracks, 1, expect.anything());
  });

  it('spins only for a refresh the listener pulled', async () => {
    open();
    await screen.settle();
    const list = () => screen.props('playlist-list');
    let answer: (value: Playlist) => void = () => undefined;
    server.getPlaylist = () => new Promise((resolve) => { answer = resolve; });
    void client.invalidateQueries();
    await screen.settle();
    expect(client.isFetching()).toBeGreaterThan(0);
    expect(list().refreshing).toBe(false);
    (list().onRefresh as () => void)();
    await screen.settle();
    expect(list().refreshing).toBe(true);
    answer(playlist);
    await screen.settle();
    expect(list().refreshing).toBe(false);
  });

  it('closes the menu and opens the playlist radio without changing playback', async () => {
    open();
    await screen.settle();
    await screen.press('playlist-actions');
    await screen.press('playlist-open-radio');
    expect(openRadio).toHaveBeenCalledWith({ kind: 'playlist', stationId: '42' });
    expect(pressBack()).toBe(false);
    expect(player.playTracks).not.toHaveBeenCalled();
    expect(player.playTrackRow).not.toHaveBeenCalled();
  });

  it('opens the liked songs radio even without a playlist id', async () => {
    server.getLikes = () => playlist.tracks;
    screen = openScreen(<PlaylistScreen kind="liked" name="Liked" onDeleted={vi.fn()} onOpenAlbum={vi.fn()} onOpenArtist={vi.fn()} />);
    await screen.settle();
    await screen.press('playlist-open-radio');
    expect(openRadio).toHaveBeenCalledWith({ kind: 'liked' });
    expect(player.playTracks).not.toHaveBeenCalled();
  });

  it('opens the playlist radio directly on TV without showing the edit menu', async () => {
    setTvModeOverride(true);
    open();
    await screen.settle();
    expect(screen.shows('playlist-actions')).toBe(false);
    await screen.press('playlist-open-radio');
    expect(openRadio).toHaveBeenCalledWith({ kind: 'playlist', stationId: '42' });
    expect(player.playTracks).not.toHaveBeenCalled();
  });

  it('ends sorting with Back before it leaves the page', async () => {
    open();
    await screen.settle();
    expect(pressBack()).toBe(false);
    await screen.press('playlist-actions');
    await screen.press('playlist-reorder');
    expect(screen.shows('playlist-reorder-bar')).toBe(true);
    expect(pressBack()).toBe(true);
    expect(screen.shows('playlist-reorder-bar')).toBe(false);
    expect(pressBack()).toBe(false);
  });

  it('is only for playing on TV, side by side', async () => {
    setTvModeOverride(true);
    open();
    await screen.settle();
    // The app shell already keeps the overscan free.
    expect(flatStyle(screen.props('playlist-screen').style)).not.toHaveProperty('paddingTop');
    const hero = byTestId(screen.tree, 'playlist-tv-hero-pane');
    expect(hero.props.contentContainerStyle).toEqual({ paddingBottom: 96 });
    expect(byTestId(hero, 'playlist-play-all').props.hasTVPreferredFocus).toBe(true);
    const songs = byTestId(screen.tree, 'playlist-tv-tracks-pane');
    expect(queryByTestId(songs, FIRST)).not.toBeNull();
    for (const testID of ['playlist-download', 'playlist-actions', 'playlist-filter-sort-bar']) {
      expect(screen.shows(testID)).toBe(false);
    }
    // The song menu must not offer removing it either.
    (screen.props(FIRST).onActions as () => void)();
    expect(showTrackActions).toHaveBeenLastCalledWith(playlist.tracks[0], expect.any(Function), undefined);
  });

  it('takes the TV focus only while it is the screen on top', async () => {
    setTvModeOverride(true);
    const requestFocus = vi.fn();
    tvFocusRegistry.register('last-song', { requestFocus }, 'playlist');
    tvFocusRegistry.recordFocus('last-song');
    nav.focused = false;
    open();
    await screen.settle();
    expect(screen.props('playlist-play-all').hasTVPreferredFocus).toBeFalsy();
    expect(requestFocus).not.toHaveBeenCalled();
    nav.focused = true;
    screen.rerender(page);
    expect(requestFocus).toHaveBeenCalledOnce();
  });
});
