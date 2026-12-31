import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeShelf } from '../api/types';
import { currentDaypart } from '../data/daypart';
import { strings } from '../localization';
import { rootNavigation } from '../navigation/rootNavigation';
import { requests, resetServer, server } from '../test/app';
import { mount, type MountedScreen } from '../test/mount';
import { byTestId, queryByTestId, textContent } from '../test/render';
import { history, song } from '../test/screen';
import { setTvModeOverride, tvFocusRegistry } from '../tv';
import HomeScreen from './HomeScreen';

const player = vi.hoisted(() => ({ playTrackRow: vi.fn(), playTracks: vi.fn() }));

vi.mock('react-native', async () => (await import('../test/app')).reactNative());
vi.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => ({ isReady: () => true, navigate: vi.fn() }),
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
vi.mock('@react-native-community/netinfo', () => ({ default: { addEventListener: () => () => undefined } }));
vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
vi.mock('../api/endpoints', async (original) => (await import('../test/app')).endpoints(await original()));
vi.mock('../social/socialActivityStream', () => ({
  openSocialActivityStream: async () => () => undefined,
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, display_name: 'Ada' } }) }));
vi.mock('../navigation/headerChrome', () => ({ TabRootProfileAction: 'ProfileAction' }));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../hooks/useHaptics', () => ({ triggerHaptic: vi.fn(), useHaptics: () => ({ trigger: vi.fn() }) }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/TrackLikeButton', () => ({ default: 'TrackLikeButton' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../components/player/TrackPresentationProvider', () => ({
  useTrackPresentation: () => ({
    active: false,
    playback: 'idle',
    serverCache: 'unknown',
    explicitDownload: { kind: 'none' },
  }),
}));
vi.mock('../player/player', () => ({ usePausedPosition: () => null, default: { getActiveMediaItem: () => null } }));
vi.mock('../player/controller', () => ({ ...player, togglePlay: vi.fn() }));

function shelf(key: string, title: string, tracks = [song('31', 'Shelf Song')]): HomeShelf {
  return { key, title, subtitle: '', cover: '', tracks };
}
const heard = song('11', 'Heard Song');

let screen: MountedScreen;
let client: QueryClient;
const open = {
  onOpenAlbum: vi.fn(),
  onOpenArtist: vi.fn(),
  onOpenMix: vi.fn(),
  onOpenRadar: vi.fn(),
  onOpenPromptMix: vi.fn(),
};

async function openScreen() {
  screen = mount(
    <QueryClientProvider client={client}>
      <HomeScreen {...open} />
    </QueryClientProvider>,
  );
  await screen.settle();
}
const shows = (testID: string) => queryByTestId(screen.tree, testID) !== null;
const press = (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)();
const layout = (testID: string, y: number, height: number) =>
  (byTestId(screen.tree, testID).props.onLayout as (event: unknown) => void)({
    nativeEvent: { layout: { x: 0, y, width: 412, height } },
  });

beforeEach(() => {
  // A fixed clock: the Tagesmix belongs to the part of the day.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 10, 10) });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  resetServer();
  Object.assign(server, {
    getStats: () => history([heard]),
    getSocialActivity: () => ({
      server_time: '2026-01-01T00:00:00Z',
      items: [{
        user_id: 5, display_name: 'Grace', avatar_url: null, is_playing: true, track: song('41', 'Friend Song'),
        device_name: null, device_type: null, party_code: 'JAM42', updated_at: null,
      }],
    }),
    getDaypartMix: (timeZone: string) => ({
      ...shelf('daypart', 'Morning Mix'), ...currentDaypart(new Date(), timeZone), available: true,
    }),
    getPersonalMixes: () => [shelf('personal-1', 'Your Mix')],
    getShelfKeys: (group: string) => [`${group}-1`],
    getShelfItems: (group: string, key: string) => [shelf(key, `Shelf of ${group}`)],
    getRadarState: () => ({
      state: 'ready', completed: 1, total: 1, updated_at: null, missing: [], error: null,
      items: [{ track: song('51', 'New Song'), radar_reason: { kind: 'followed', artist_id: '51', artist_name: 'Band 51' } }],
    }),
    getMood: () => [song('61', 'Calm Song'), song('62', 'Quiet Song')],
  });
  player.playTrackRow.mockReset().mockResolvedValue(undefined);
  player.playTracks.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  screen.unmount();
  client.clear();
  setTvModeOverride(null);
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('HomeScreen', () => {
  it('leads with what the listener heard, friends play and their own mixes', async () => {
    await openScreen();
    expect(byTestId(screen.tree, 'home-greeting').props.children).toContain('Ada');
    for (const title of ['Heard Song', 'Friend Song', 'Morning Mix', 'Your Mix', 'Shelf of mixes']) {
      expect(textContent(screen.tree)).toContain(title);
    }
    expect(shows('home-shelf-card-release-radar')).toBe(true);
  });

  it('plays a song again from the history', async () => {
    server.getTrack = () => heard;
    await openScreen();
    press('home-track-recent-11-0');
    await screen.settle();
    expect(player.playTrackRow.mock.calls[0][0]).toMatchObject([{ id: '11' }]);
  });

  it('plays what a friend hears and opens their Jam', async () => {
    await openScreen();
    expect(shows('friends-listening-section')).toBe(true);
    press('friend-play-5');
    expect(player.playTrackRow.mock.calls[0][0]).toMatchObject([{ id: '41' }]);
    press('friend-join-jam-JAM42');
    expect(rootNavigation.navigate).toHaveBeenCalledWith('Party', { code: 'JAM42' });
  });

  it('opens mixes and the release radar', async () => {
    await openScreen();
    press('home-shelf-card-mixes-personal-1');
    expect(open.onOpenMix).toHaveBeenCalledTimes(1);
    press('home-shelf-card-release-radar');
    expect(open.onOpenRadar).toHaveBeenCalledTimes(1);
  });

  it('loads "because you listened" only when the listener scrolls near it', async () => {
    await openScreen();
    expect(textContent(screen.tree)).not.toContain('Shelf of because');
    layout('home-scroll', 0, 800);
    layout('home-section-because-you-listened', 3000, 200);
    await screen.settle();
    expect(textContent(screen.tree)).not.toContain('Shelf of because');
    (byTestId(screen.tree, 'home-scroll').props.onScroll as (event: unknown) => void)({
      nativeEvent: { contentOffset: { x: 0, y: 2500 } },
    });
    await screen.settle();
    press('home-shelf-card-because-because-1');
    expect(player.playTracks.mock.calls[0][0]).toMatchObject([{ id: '31' }]);
  });

  it('switches to a mood and plays from it', async () => {
    await openScreen();
    press('home-mood-chill');
    await screen.settle();
    expect(shows('home-track-recent-11-0')).toBe(false);
    press('home-track-mood-62-1');
    expect(player.playTrackRow.mock.calls[0].slice(0, 2)).toMatchObject([[{ id: '61' }, { id: '62' }], 1]);
  });

  it('leaves the catalog shelves to Entdecken and searching to the Suche tab', async () => {
    await openScreen();
    for (const request of ['getCharts', 'getGenres', 'getPublicPlaylists', 'getReleasesState', 'getNewReleases']) {
      expect(requests).not.toContain(request);
    }
    expect(textContent(screen.tree)).not.toContain(strings.navigation.search);
  });

  it('gives the TV remote something playable first and drops the mood chips', async () => {
    setTvModeOverride(true);
    await openScreen();
    expect(shows('home-mood-chill')).toBe(false);
    expect(tvFocusRegistry.requestFocus('home-primary')).toBe(true);
    expect(byTestId(screen.tree, 'home-track-recent-11-0').props.hasTVPreferredFocus).toBe(true);
  });

  it('focuses the first mix on TV while there is no history', async () => {
    setTvModeOverride(true);
    server.getStats = () => history([]);
    await openScreen();
    expect(tvFocusRegistry.requestFocus('home-primary')).toBe(true);
    expect(byTestId(screen.tree, 'home-shelf-card-mixes-daypart').props.hasTVPreferredFocus).toBe(true);
  });
});
