import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../localization';
import RootNavigator, { TvShellHost } from '../navigation';
import { mount } from '../test/mount';
import { byType, flatStyle } from '../test/render';
import { computeTvEnvironment, type TvEnvironment } from '../tv/tvEnvironment';
import { buildSectionScreenOptions, tabRootOptions } from './headerChrome';
import { HomeRoute, ProfileRoute } from './routes';
import { renderHiddenTabBar } from './tabBar';

const mocks = vi.hoisted(() => ({
  tvEnv: null as unknown as TvEnvironment,
  navReady: true,
  navigate: vi.fn(),
  pushCheckpoint: vi.fn(),
  activeItem: null as Record<string, unknown> | null,
  isPlaying: false,
  updateAttention: 'none' as 'none' | 'update-available' | 'install-failed',
  hookCursor: 0,
  hookSlots: [] as { deps: readonly unknown[]; value: unknown }[],
  trackHooks: false,
}));

function depsEqual(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (prev === undefined || next === undefined || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return false;
  }
  return true;
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useCallback: <T,>(cb: T, deps?: readonly unknown[]): T => {
      if (!mocks.trackHooks) return cb;
      const index = mocks.hookCursor++;
      const slot = mocks.hookSlots[index];
      if (slot && depsEqual(slot.deps, deps)) return slot.value as T;
      mocks.hookSlots[index] = { deps: deps ?? [], value: cb };
      return cb;
    },
    useMemo: <T,>(factory: () => T, deps?: readonly unknown[]): T => {
      if (!mocks.trackHooks) return factory();
      const index = mocks.hookCursor++;
      const slot = mocks.hookSlots[index];
      if (slot && depsEqual(slot.deps, deps)) return slot.value as T;
      const value = factory();
      mocks.hookSlots[index] = { deps: deps ?? [], value };
      return value;
    },
  };
});

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Image: 'Image',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@react-navigation/native', () => ({
  DarkTheme: { colors: {} },
  NavigationContainer: 'NavigationContainer',
  useIsFocused: () => true,
  createNavigationContainerRef: () => ({
    isReady: () => mocks.navReady,
    navigate: mocks.navigate,
    dispatch: vi.fn(),
    getRootState: () => undefined,
  }),
  StackActions: { push: vi.fn() },
}));
vi.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({ Navigator: 'Navigator', Screen: 'Screen' }),
}));
vi.mock('@react-navigation/bottom-tabs', () => ({
  createBottomTabNavigator: () => ({ Navigator: 'TabNavigator', Screen: 'TabScreen' }),
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ user: null, logout: vi.fn() }),
}));
vi.mock('../auth/presentationError', () => ({ presentError: vi.fn() }));
vi.mock('../social/sendToFriend/queries', () => ({
  useSocialScope: () => 'scope',
  useInboxUnreadCount: () => ({ data: 0 }),
}));
vi.mock('../config', () => ({
  getCurrentApiBase: () => 'https://music.example.test',
  PRODUCTION_API_BASE: 'https://loggerythm.logge.top',
}));
vi.mock('../components/MiniPlayer', () => ({ default: 'MiniPlayer' }));
vi.mock('../components/connect/DevicePickerSheet', () => ({ default: 'DevicePickerHost' }));
vi.mock('../connect/connectRuntime', () => ({
  connectSession: () => ({ start: vi.fn(), stop: vi.fn() }),
}));
vi.mock('../connect/activeConnect', () => ({
  useActiveConnectSnapshot: () => ({
    phase: 'idle',
    enabled: true,
    selfDeviceId: null,
    selfDeviceName: '',
    selfDeviceType: 'mobile',
    state: null,
    activeDevice: null,
    isSelfActive: false,
    isControllingRemote: false,
    transferringToDeviceId: null,
    error: null,
  }),
  useActiveConnectSelector: <T,>(select: (snapshot: never) => T): T => select({
    phase: 'idle',
    enabled: true,
    selfDeviceId: null,
    selfDeviceName: '',
    selfDeviceType: 'mobile',
    state: null,
    activeDevice: null,
    isSelfActive: false,
    isControllingRemote: false,
    transferringToDeviceId: null,
    error: null,
  } as never),
  activeConnectRouter: () => null,
}));
vi.mock('../party/partyErrors', () => ({ partyErrorDetail: (e: unknown) => String(e) }));
vi.mock('../party/partyRuntime', () => ({
  partySession: () => ({ restoreActive: vi.fn(async () => null) }),
}));
vi.mock('../party/activeParty', () => ({
  useActivePartySelector: <T,>(select: (snapshot: never) => T): T => select({
    code: null,
    party: null,
    phase: 'idle',
    error: null,
    detached: false,
    controlOnly: false,
    playbackError: null,
    endedNotice: null,
  } as never),
  selectPartyFollowing: () => false,
  useActivePartySnapshot: () => ({
    code: null,
    party: null,
    phase: 'idle',
    error: null,
    detached: false,
    controlOnly: false,
    playbackError: null,
    endedNotice: null,
  }),
  activePartyRouter: () => null,
}));
vi.mock('../components/player/TrackPresentationProvider', () => ({
  TrackPresentationProvider: 'TrackPresentationProvider',
}));
vi.mock('../components/BrandLockup', () => ({ default: 'BrandLockup' }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../hooks/useReducedMotion', () => ({ useReducedMotion: () => false }));
vi.mock('../localization/LocaleProvider', () => ({ useLocaleRevision: () => 0 }));
vi.mock('../player/player', () => ({
  PlaybackState: { Buffering: 'buffering', Playing: 'playing', Paused: 'paused' },
  useActiveMediaItem: () => mocks.activeItem,
  useIsPlaying: () => mocks.isPlaying,
  usePlaybackState: () => (mocks.isPlaying ? 'playing' : 'paused'),
}));
vi.mock('../share/sharedTextRuntime', () => ({
  spotifySharedTextCoordinator: {
    attachNavigator: vi.fn(),
    attachSearchOwner: vi.fn(),
  },
}));
vi.mock('../voice/voicePlaybackRuntime', () => ({
  attachMediaPlayFromSearchIntake: vi.fn(() => () => undefined),
}));
vi.mock('../update/androidUpdateStore', () => ({
  useAndroidUpdateSnapshot: () => ({ supported: true }),
  androidUpdateAttention: () => mocks.updateAttention,
}));
vi.mock('../tv', () => ({
  TvShellLayout: 'TvShellLayout',
  tvFocusRegistry: { pushCheckpoint: mocks.pushCheckpoint },
  useTvEnvironment: () => mocks.tvEnv,
}));
vi.mock('./playerOverlays', () => ({
  PlayerErrorBanner: 'PlayerErrorBanner',
  PlayerNoticeWithoutMiniPlayer: 'PlayerNoticeWithoutMiniPlayer',
}));
vi.mock('./PlayerStartup', () => ({
  PlayerStartupError: 'PlayerStartupError',
  PlayerStartupStatus: 'PlayerStartupStatus',
}));
vi.mock('./useApprovedAccountScope', () => ({
  useApprovedAccountScope: () => 'account-1',
}));
vi.mock('./useNavigationRestoration', () => ({
  useNavigationRestoration: () => ({ ready: true, initialState: undefined, persist: vi.fn() }),
}));
vi.mock('../offline/useAutoLikedOfflineSync', () => ({ useAutoLikedOfflineSync: vi.fn() }));
vi.mock('../offline/useAutoMixOfflineSync', () => ({ useAutoMixOfflineSync: vi.fn() }));
vi.mock('./usePlayerBootstrap', () => ({
  usePlayerBootstrap: () => ({ ready: true, error: null, retry: vi.fn() }),
}));
vi.mock('../navigationLinking', () => ({ appLinking: {} }));
vi.mock('../screens/HomeScreen', () => ({ default: 'HomeScreen' }));
vi.mock('../screens/SearchScreen', () => ({ default: 'SearchScreen' }));
vi.mock('../screens/DiscoverScreen', () => ({ default: 'DiscoverScreen' }));
vi.mock('../screens/LibraryScreen', () => ({ default: 'LibraryScreen' }));
vi.mock('../screens/AlbumScreen', () => ({ default: 'AlbumScreen' }));
vi.mock('../screens/ArtistScreen', () => ({ default: 'ArtistScreen' }));
vi.mock('../screens/GenreScreen', () => ({ default: 'GenreScreen' }));
vi.mock('../screens/RadioStationScreen', () => ({ default: 'RadioStationScreen' }));
vi.mock('../screens/MixScreen', () => ({ default: 'MixScreen' }));
vi.mock('../screens/RadarScreen', () => ({ default: 'RadarScreen' }));
vi.mock('../screens/PlaylistScreen', () => ({ default: 'PlaylistScreen' }));
vi.mock('../screens/PlaylistFolderScreen', () => ({ default: 'PlaylistFolderScreen' }));
vi.mock('../screens/ProfileScreen', () => ({ default: 'ProfileScreen' }));
vi.mock('../screens/PlaybackSettingsScreen', () => ({ default: 'PlaybackSettingsScreen' }));
vi.mock('../screens/DevicesStorageSettingsScreen', () => ({ default: 'DevicesStorageSettingsScreen' }));
vi.mock('../screens/AccountAppSettingsScreen', () => ({ default: 'AccountAppSettingsScreen' }));
vi.mock('../screens/AdministrationScreen', () => ({ default: 'AdministrationScreen' }));
vi.mock('../screens/InsightsScreen', () => ({ default: 'InsightsScreen' }));
vi.mock('../screens/ListeningHistoryScreen', () => ({ default: 'ListeningHistoryScreen' }));
vi.mock('../screens/PromptMixScreen', () => ({ default: 'PromptMixScreen' }));
vi.mock('../screens/UserProfileScreen', () => ({ default: 'UserProfileScreen' }));
vi.mock('../screens/NowPlayingScreen', () => ({ default: 'NowPlayingScreen' }));
vi.mock('../screens/QueueScreen', () => ({ default: 'QueueScreen' }));
vi.mock('../screens/PartyScreen', () => ({
  default: 'PartyScreen',
  InvalidPartyLink: 'InvalidPartyLink',
}));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function expand(node: React.ReactNode): React.ReactElement<ElementProps> {
  const element = node as React.ReactElement<ElementProps>;
  if (typeof element.type === 'function') {
    return expand((element.type as (props: ElementProps) => React.ReactNode)(element.props));
  }
  return element;
}

describe('navigation shell & TV rail integration', () => {
  beforeEach(() => {
    mocks.tvEnv = computeTvEnvironment({ width: 390, height: 844 }, false);
    mocks.navReady = true;
    mocks.navigate.mockClear();
    mocks.pushCheckpoint.mockClear();
    mocks.activeItem = null;
    mocks.isPlaying = false;
    mocks.updateAttention = 'none';
    mocks.trackHooks = false;
    mocks.hookCursor = 0;
    mocks.hookSlots = [];
  });

  it('leaves phones untouched in TvShellHost and renders tab roots without a native header', () => {
    const child = React.createElement('RootStack', { testID: 'root-stack' });
    const phoneShell = TvShellHost({ activeRoute: 'HomeTab', children: child });

    expect(phoneShell.type).toBe(React.Fragment);
    expect(phoneShell.props.children).toBe(child);
    expect(tabRootOptions).toEqual({ headerShown: false });
    expect(renderHiddenTabBar()).toBeNull();
    expect(buildSectionScreenOptions(false).animation).toBe('slide_from_right');
    expect(buildSectionScreenOptions(true).animation).toBe('none');
  });

  it('shows the four tabs in order, with Search next to Entdecken', () => {
    const root = mount(React.createElement(RootNavigator));
    const home = byType(root.tree, 'Screen').find((screen) => screen.props.name === 'Tabs');
    const tabs = mount(React.createElement(home?.props.component as React.FC));
    const shown = byType(tabs.tree, 'TabScreen')
      .map(({ props }) => ({ name: props.name, options: props.options as Record<string, unknown> }))
      .filter(({ options }) =>
        options.tabBarButton === undefined && flatStyle(options.tabBarItemStyle).display !== 'none');

    expect(shown.map(({ name, options }) => [
      name, options.tabBarButtonTestID, options.title, options.tabBarAccessibilityLabel,
    ])).toEqual([
      ['HomeTab', 'tab-home', strings.navigation.home, strings.navigation.home],
      ['DiscoverTab', 'tab-discover', strings.navigation.discover, strings.navigation.discover],
      ['SearchTab', 'tab-search', strings.navigation.search, strings.navigation.search],
      ['LibraryTab', 'tab-library', strings.navigation.library, strings.navigation.library],
    ]);
    tabs.unmount();
    root.unmount();
  });

  it('wires TvShellLayout + rail navigation + focus checkpoints cleanly in Android TV mode', () => {
    mocks.tvEnv = computeTvEnvironment({ width: 960, height: 540 }, true);
    mocks.activeItem = {
      mediaId: 'track:1',
      title: 'Midnight Groove',
      artist: 'Neon Pulse',
      extras: {
        track: {
          id: '1',
          title: 'Midnight Groove',
          artist: 'Neon Pulse',
          artist_id: '7',
          artists: [{ id: '7', name: 'Neon Pulse' }],
          album: 'Parity',
          album_id: '9',
          cover: '',
          duration_sec: 180,
          preview_url: null,
          rank: 0,
          release_date: '',
        },
      },
    };
    mocks.isPlaying = true;
    mocks.updateAttention = 'update-available';

    const child = React.createElement('RootStack', { testID: 'root-stack' });
    const shell = expand(TvShellHost({ activeRoute: 'LibraryTab', children: child }));

    expect(shell.type).toBe('TvShellLayout');
    expect(shell.props.activeRoute).toBe('LibraryTab');
    expect(shell.props.preferredFocus).toBeUndefined();
    expect(shell.props.profileAttention).toBe(true);
    expect(shell.props.nowPlaying).toEqual({
      title: 'Midnight Groove',
      artist: 'Neon Pulse',
      isPlaying: true,
    });

    (shell.props.onSelectTab as (tab: string) => void)('SearchTab');
    expect(mocks.navigate).toHaveBeenCalledWith('Tabs', { screen: 'SearchTab' }, { pop: true });

    (shell.props.onOpenNowPlaying as () => void)();
    expect(mocks.pushCheckpoint).toHaveBeenCalledWith('tv-now-playing');
    expect(mocks.navigate).toHaveBeenCalledWith('NowPlaying');

    (shell.props.onOpenProfile as () => void)();
    expect(mocks.pushCheckpoint).toHaveBeenCalledWith('tv-profile');
    expect(mocks.navigate).toHaveBeenCalledWith('Profile');
  });

  it('memoizes route callbacks so screens do not receive fresh callback refs on re-render', () => {
    mocks.trackHooks = true;
    const navigation = { push: vi.fn(), goBack: vi.fn(), canGoBack: vi.fn() } as never;
    const route = { key: 'Home-1', name: 'Home' } as never;

    mocks.hookCursor = 0;
    const first = HomeRoute({ navigation, route });
    mocks.hookCursor = 0;
    const second = HomeRoute({ navigation, route });

    expect(second.props.onOpenAlbum).toBe(first.props.onOpenAlbum);
    expect(second.props.onOpenArtist).toBe(first.props.onOpenArtist);
    expect(second.props.onOpenMix).toBe(first.props.onOpenMix);
    expect(second.props.onOpenRadar).toBe(first.props.onOpenRadar);
    expect(second.props.onOpenPromptMix).toBe(first.props.onOpenPromptMix);
    (second.props.onOpenPromptMix as () => void)();
    expect((navigation as unknown as { push: ReturnType<typeof vi.fn> }).push).toHaveBeenCalledWith('PromptMix');
    // Home is the personal page: search lives in its tab, catalog shelves on Entdecken.
    expect(second.props).not.toHaveProperty('onOpenSearch');
    expect(second.props).not.toHaveProperty('onOpenGenre');
    expect(second.props).not.toHaveProperty('onOpenPlaylist');
  });

  it('memoizes ProfileRoute callbacks and routes cleanly to all thematic settings pages and Insights', () => {
    mocks.trackHooks = true;
    const navigate = vi.fn();
    const navigation = { navigate, goBack: vi.fn(), canGoBack: vi.fn() } as never;
    const route = { key: 'Profile-1', name: 'Profile' } as never;

    mocks.hookCursor = 0;
    const first = ProfileRoute({ navigation, route });
    const firstScreen = (first.props.children as React.ReactElement<ElementProps>[])[0];

    mocks.hookCursor = 0;
    const second = ProfileRoute({ navigation, route });
    const secondScreen = (second.props.children as React.ReactElement<ElementProps>[])[0];

    expect(secondScreen.props.onOpenPlaybackSettings).toBe(firstScreen.props.onOpenPlaybackSettings);
    expect(secondScreen.props.onOpenDevicesStorageSettings).toBe(firstScreen.props.onOpenDevicesStorageSettings);
    expect(secondScreen.props.onOpenAccountAppSettings).toBe(firstScreen.props.onOpenAccountAppSettings);
    expect(secondScreen.props.onOpenInsights).toBe(firstScreen.props.onOpenInsights);
    expect(secondScreen.props.onOpenAdministration).toBe(firstScreen.props.onOpenAdministration);

    (firstScreen.props.onOpenPlaybackSettings as () => void)();
    (firstScreen.props.onOpenDevicesStorageSettings as () => void)();
    (firstScreen.props.onOpenAccountAppSettings as () => void)();
    (firstScreen.props.onOpenInsights as () => void)();
    (firstScreen.props.onOpenAdministration as () => void)();

    expect(navigate.mock.calls).toEqual([
      ['PlaybackSettings'],
      ['DevicesStorageSettings'],
      ['AccountAppSettings'],
      ['Insights'],
      ['Administration'],
    ]);
  });
});
