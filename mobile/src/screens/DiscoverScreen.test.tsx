import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetServer, server } from '../test/app';
import { elements, flatStyle, textContent } from '../test/render';
import { history, openScreen, song, type OpenScreen } from '../test/screen';
import { resetTvFocusRegistryForTests, setTvModeOverride, tvFocusRegistry } from '../tv';
import { catalogFailureMessage } from './catalogFeedback';
import DiscoverScreen from './DiscoverScreen';

const nav = vi.hoisted(() => ({ focused: true, openRadio: vi.fn(() => 'opened') }));
const onAir = vi.hoisted(() => ({ station: null as { id: string; label: string; playing: boolean } | null }));
const player = vi.hoisted(() => ({
  playTrackRow: vi.fn(), playTracks: vi.fn(), togglePlay: vi.fn(),
}));

vi.mock('../navigation/rootNavigation', () => ({ openRadioInActiveTab: nav.openRadio }));
vi.mock('react-native', async () => (await import('../test/app')).reactNative());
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
vi.mock('../components/track/TrackShelfCard', () => ({ default: 'TrackShelfCard' }));
vi.mock('../components/radio/useOnAirStation', () => ({ useOnAirStation: () => onAir.station }));

const SHELVES = [
  'radio-section-personal',
  'radio-section-moods',
  'catalog-section-charts',
  'catalog-section-new-releases',
  'catalog-section-playlists',
  'radio-section-genres',
];

let screen: OpenScreen;
const discover = <DiscoverScreen onOpenAlbum={vi.fn()} onOpenArtist={vi.fn()} onOpenPlaylist={vi.fn()} />;
async function open() {
  screen = openScreen(discover);
  await screen.settle();
}
/** The named parts that are on screen, from top to bottom. */
const order = (...wanted: string[]) => [...new Set(elements(screen.tree).map(({ props }) => props.testID as string))]
  .filter((id) => wanted.includes(id));

beforeEach(() => {
  resetServer();
  vi.clearAllMocks();
  nav.focused = true;
  onAir.station = null;
  Object.assign(server, {
    getStats: () => history([]),
    getGenres: () => [{ id: '132', name: 'Pop', picture: '' }],
    getCharts: () => [song('1', 'First')],
    getReleasesState: () => ({
      state: 'ready', completed: 1, total: 1, updated_at: null, missing: [], error: null, items: [],
    }),
    getPlaylists: () => [],
    getPublicPlaylists: () => [],
  });
});
afterEach(() => {
  screen.unmount();
  setTvModeOverride(null);
  resetTvFocusRegistryForTests();
});

describe('DiscoverScreen', () => {
  it('leads with personal and mood radios, then the catalog, then genre radios', async () => {
    await open();
    expect(order(...SHELVES)).toEqual(SHELVES);
    expect(screen.shows('radio-section-personal-empty')).toBe(true);
    expect(screen.shows('radio-genre-132')).toBe(true);
    expect(screen.shows('radio-on-air')).toBe(false);
  });

  it('navigates to mood and genre stations without taking over playback', async () => {
    await open();
    await screen.press('radio-mood-chill');
    await screen.press('radio-genre-132');
    expect(nav.openRadio.mock.calls).toEqual([
      [{ kind: 'mood', stationId: 'chill' }],
      [{ kind: 'genre', stationId: '132' }],
    ]);
    for (const action of Object.values(player)) expect(action).not.toHaveBeenCalled();
  });

  it('names the radio on air under the title', async () => {
    onAir.station = { id: 'genre:132', label: 'Pop-Radio', playing: true };
    await open();
    const parts = ['discover-title', 'radio-on-air', 'radio-section-personal'];
    expect(order(...parts)).toEqual(parts);
    expect(textContent(screen.tree).join(' ')).toContain('Pop-Radio');
  });

  it('shows a failed chart start under the charts, where the listener tapped', async () => {
    const failure = new Error('no stream');
    player.playTrackRow.mockRejectedValue(failure);
    await open();
    expect(screen.shows('discover-runtime-error')).toBe(false);
    (screen.props('discover-chart-1-0').onPlay as () => void)();
    await screen.settle();
    const parts = ['catalog-section-charts', 'discover-runtime-error', 'catalog-section-new-releases'];
    expect(order(...parts)).toEqual(parts);
    expect(textContent(screen.tree)).toContain(catalogFailureMessage('playback', failure));
  });

  it('returns the TV focus when the tab opens and keeps clear of the mini player', async () => {
    setTvModeOverride(true);
    const requestFocus = vi.fn();
    tvFocusRegistry.register('last-card', { requestFocus }, 'discover');
    tvFocusRegistry.recordFocus('last-card');
    nav.focused = false;
    await open();
    expect(requestFocus).not.toHaveBeenCalled();
    nav.focused = true;
    screen.rerender(discover);
    expect(requestFocus).toHaveBeenCalledOnce();
    const style = flatStyle(screen.props('discover-scroll').contentContainerStyle);
    expect(style.paddingBottom).toBe(96);
    // The app shell already keeps the overscan free.
    expect(style.paddingTop).toBeLessThan(27);
  });
});
