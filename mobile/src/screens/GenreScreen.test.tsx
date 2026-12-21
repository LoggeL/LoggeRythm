import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../data';
import { resetServer, server } from '../test/app';
import { byTestId, flatStyle, queryByTestId } from '../test/render';
import { openScreen, queryClient, song, type OpenScreen } from '../test/screen';
import { setTvModeOverride } from '../tv';
import GenreScreen from './GenreScreen';

const player = vi.hoisted(() => ({ playTrackRow: vi.fn(), playTracks: vi.fn(), togglePlay: vi.fn() }));

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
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

const pop = { id: '132', name: 'Pop', picture: '' };

let screen: OpenScreen;
const open = (client = queryClient()) => {
  screen = openScreen(<GenreScreen genreId="132" onOpenAlbum={vi.fn()} onOpenArtist={vi.fn()} />, client);
};

beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  server.getGenreProfile = () => pop;
  server.getGenreChart = () => ({ tracks: [song('1', 'First'), song('2', 'Second')], albums: [], artists: [] });
  player.playTracks.mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
});

describe('GenreScreen', () => {
  it('shows a genre already known from the list while its songs load', async () => {
    const client = queryClient();
    client.setQueryData(queryKeys.catalog.genres(), [pop]);
    open(client);
    expect(screen.props('genre-title').children).toBe('Pop');
    expect(screen.shows('catalog-section-genre-tracks')).toBe(true);
    expect(screen.shows('genre-track-list')).toBe(false);
    await screen.settle();
    expect(screen.shows('genre-track-list')).toBe(true);
    await screen.press('genre-play-all');
    expect(player.playTracks.mock.calls[0][0]).toMatchObject([{ id: '1' }, { id: '2' }]);
  });

  it('puts hero and songs side by side on TV, with Play first', async () => {
    setTvModeOverride(true);
    open();
    await screen.settle();
    // The app shell already keeps the overscan free.
    expect(flatStyle(screen.props('genre-screen').style)).not.toHaveProperty('paddingTop');
    const hero = byTestId(screen.tree, 'genre-tv-hero-pane');
    expect(hero.props.contentContainerStyle).toEqual({ paddingBottom: 96 });
    expect(byTestId(hero, 'genre-title').props.accessibilityRole).toBe('header');
    const actions = byTestId(hero, 'catalog-hero-tv-action-row');
    expect(byTestId(actions, 'genre-play-all').props.hasTVPreferredFocus).toBe(true);
    expect(queryByTestId(byTestId(screen.tree, 'genre-tv-tracks-pane'), 'genre-track-1-0')).not.toBeNull();
  });
});
