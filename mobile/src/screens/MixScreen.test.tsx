import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MixScreen, { MixCollectionTvShell } from './MixScreen';

const mocks = vi.hoisted(() => ({
  refetch: vi.fn(),
  useAuth: vi.fn(),
  useQuery: vi.fn(),
  useState: vi.fn(),
  isFocused: true,
  useTvFocusReturn: vi.fn(),
  findHomeMix: vi.fn(),
  playbackSelection: vi.fn(),
  playTracks: vi.fn(),
  toggleShuffle: vi.fn(),
  tvEnv: {
    isTv: false,
    contentWidth: 360,
    splitPrimaryRatio: 0.44,
    gridGap: 14,
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useState: mocks.useState };
});
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => mocks.isFocused,
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  useTvEnvironment: () => mocks.tvEnv,
  useTvFocusReturn: mocks.useTvFocusReturn,
}));
vi.mock('react-native', () => ({
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.useQuery }));
vi.mock('../auth/AuthContext', () => ({ useAuth: mocks.useAuth }));
vi.mock('../components/catalog/CatalogCards', () => ({
  CatalogHeroArtwork: 'CatalogHeroArtwork',
  CatalogTrackRow: 'CatalogTrackRow',
}));
vi.mock('../components/catalog/CatalogStates', () => ({
  CatalogContentStatus: 'CatalogContentStatus',
  CatalogPageGate: 'CatalogPageGate',
  CatalogRuntimeError: 'CatalogRuntimeError',
}));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../config', () => ({
  getCurrentApiBase: () => 'https://music.example.test',
}));
vi.mock('../data', () => ({
  musicCacheScope: () => 'https://music.example.test::user:7',
  musicQueries: {
    shelfItems: () => ({ queryKey: ['home', 'mixes'] }),
    personalMixes: () => ({ queryKey: ['home', 'personal-mixes'] }),
    daypartMix: (_scope: string, timeZone: string, daypartId: string) => ({
      queryKey: ['home', 'daypart-mix', timeZone, daypartId],
    }),
  },
}));
vi.mock('../localization', () => ({
  activeLocale: 'en',
  createRuntimeCatalog: <T extends object>(catalogs: { en: T }) => catalogs.en,
  strings: {
    common: { retry: 'Retry', play: 'Play', shuffleAll: 'Shuffle play', trackCount: (n: number) => `${n} tracks` },
    navigation: { playlists: 'Playlists' },
    home: {
      mixNotFound: 'Mix not found',
      mixes: 'Mixes',
      sectionLoading: (title: string) => `Loading ${title}`,
      sectionRefreshing: 'Refreshing',
      sectionEmpty: (title: string) => `${title} is empty`,
    },
  },
}));
vi.mock('../player/controller', () => ({
  playTracks: mocks.playTracks,
  playTrackRow: vi.fn(),
  toggleShuffle: mocks.toggleShuffle,
}));
// The screen is built from the shared scaffold and primitives now. They are
// only instantiated here, never called, so they stay opaque host elements.
vi.mock('../components/catalog/CatalogCollectionPage', () => ({
  CatalogCollectionPage: 'CatalogCollectionPage',
}));
vi.mock('../components/catalog/CatalogDetailHero', () => ({
  CatalogDetailHero: 'CatalogDetailHero',
}));
vi.mock('../components/ui', () => ({
  AppText: 'AppText',
  EmptyState: 'EmptyState',
  ErrorState: 'ErrorState',
  RetryButton: 'RetryButton',
}));
vi.mock('./catalogModel', () => ({
  assertTrackCatalogRouteCallbacks: vi.fn(),
  playbackSelection: mocks.playbackSelection,
  trackContextKey: vi.fn(),
}));
vi.mock('./homeModel', () => ({
  findHomeMix: mocks.findHomeMix,
}));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function elements(node: React.ReactNode): React.ReactElement<ElementProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as React.ReactElement<ElementProps>;
  return [element, ...elements(element.props.children)];
}

describe('MixScreen missing-route query state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isFocused = true;
    mocks.tvEnv = {
      isTv: false,
      contentWidth: 360,
      splitPrimaryRatio: 0.44,
      gridGap: 14,
    };
    mocks.useAuth.mockReturnValue({ user: { id: 7 } });
    mocks.useState.mockReturnValue([null, vi.fn()]);
    mocks.findHomeMix.mockReturnValue(null);
  });

  it('keeps collection refresh/offline/error state attached when the requested key is absent', () => {
    const transportError = { status: 0, message: 'private transport detail' };
    mocks.useQuery.mockReturnValue({
      data: [{ key: 'another-mix', title: 'Another mix', subtitle: '', cover: '', tracks: [] }],
      error: transportError,
      isPending: false,
      isFetching: false,
      isStale: true,
      fetchStatus: 'idle',
      refetch: mocks.refetch,
    });

    const tree = MixScreen({
      mixKey: 'missing-mix',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const status = elements(tree).find((element) => element.type === 'CatalogContentStatus');

    expect(elements(tree).some((element) => element.props.testID === 'mix-not-found')).toBe(true);
    expect(status?.props).toMatchObject({
      id: 'mix',
      hasData: true,
      error: transportError,
      isStale: true,
      fetchStatus: 'idle',
    });
    (status?.props.onRetry as () => void)();
    expect(mocks.refetch).toHaveBeenCalledOnce();

    // The missing mix is an empty result with a next step, not a dead end.
    const empty = elements(tree).find((element) => element.type === 'EmptyState');
    expect(empty?.props.title).toBe('Mix not found');
    const retry = empty?.props.action as React.ReactElement<ElementProps>;
    expect(retry.type).toBe('RetryButton');
    expect(retry.props.testID).toBe('mix-not-found-retry');
    (retry.props.onRetry as () => void)();
    expect(mocks.refetch).toHaveBeenCalledTimes(2);
  });

  it('reports a malformed route as an alert without querying or offering a pointless retry', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      error: null,
      isPending: true,
      isFetching: false,
      isStale: true,
      fetchStatus: 'idle',
      refetch: mocks.refetch,
    });

    const tree = MixScreen({ mixKey: '   ', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });

    expect(tree.type).toBe('ErrorState');
    expect(tree.props).toMatchObject({
      testID: 'mix-invalid',
      layout: 'page',
      message: 'Mix not found',
    });
    expect(tree.props.onRetry).toBeUndefined();
    expect(mocks.useQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('wires MixCollectionTvShell focus return to isFocused and forwards bottomInset to CatalogCollectionPage', () => {
    mocks.tvEnv = { isTv: true, contentWidth: 700, splitPrimaryRatio: 0.44, gridGap: 16 };
    mocks.isFocused = false;
    const shell = MixCollectionTvShell({
      id: 'mix',
      tracks: [],
      hero: ({} as React.ReactElement),
      empty: null,
      refreshing: false,
      refreshAccessibilityLabel: 'Refreshing',
      onRefresh: vi.fn(),
      renderTrack: vi.fn(),
    });
    expect(mocks.useTvFocusReturn).toHaveBeenCalledWith({
      scope: 'mix',
      active: false,
      enabled: true,
    });
    const page = shell.props.children as React.ReactElement<ElementProps>;
    expect(page.type).toBe('CatalogCollectionPage');
    expect(page.props.bottomInset).toBe(96);
    expect(page.props.tv).toBe(mocks.tvEnv);
    expect(page.props.tvPlayFocus).toBe(false);
  });

  it.each(['on-repeat', 'forgotten-favorites', 'unheard-cuts'])(
    'queries personalMixes instead of homeMixes for personal mix key "%s"',
    (personalKey) => {
      mocks.useQuery.mockReturnValue({
        data: undefined,
        error: null,
        isPending: true,
        isFetching: true,
        isStale: false,
        fetchStatus: 'fetching',
        refetch: mocks.refetch,
      });

      MixScreen({
        mixKey: personalKey,
        onOpenAlbum: vi.fn(),
        onOpenArtist: vi.fn(),
      });

      expect(mocks.useQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: ['home', 'personal-mixes'],
          enabled: true,
        }),
      );
    },
  );

  it('resolves the "daypart" route through the Tagesmix query keyed by zone and daypart', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T18:00:00Z'));
    try {
      mocks.useQuery.mockReturnValue({
        data: undefined,
        error: null,
        isPending: true,
        isFetching: true,
        isStale: false,
        fetchStatus: 'fetching',
        refetch: mocks.refetch,
      });
      const tree = MixScreen({ mixKey: 'daypart', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });

      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const options = mocks.useQuery.mock.calls[0][0] as {
        queryKey: string[];
        enabled: boolean;
        select: (mix: unknown) => unknown;
      };
      expect(options.queryKey.slice(0, 3)).toEqual(['home', 'daypart-mix', timeZone]);
      expect(options.queryKey[3]).toMatch(/^2026-12-0[45]:(morning|afternoon|evening|night)$/);
      expect(options.enabled).toBe(true);
      expect(tree.props.loadingLabel).toBe('Loading your daypart mix…');

      // An unavailable mix opens as an empty page that says why, not as „not found“.
      const unavailable = {
        key: 'daypart',
        title: 'Dein Freitagabend',
        subtitle: '',
        cover: '',
        tracks: [],
        available: false,
        reason: 'Zu wenig Hörverlauf für diese Tageszeit',
        daypart: 'evening',
        weekday: 5,
        day_class: 'weekday',
        valid_until: '2026-12-04T22:00:00+01:00',
      };
      expect(options.select(unavailable)).toEqual([{
        key: 'daypart',
        title: 'Dein Freitagabend',
        subtitle: 'Play a few songs at this time of day and your daypart mix will show up here.',
        cover: '',
        tracks: [],
      }]);
      const tracks = [{ id: '1' }];
      expect(options.select({ ...unavailable, available: true, reason: null, subtitle: 'Mit A und mehr', tracks }))
        .toEqual([{ key: 'daypart', title: 'Dein Freitagabend', subtitle: 'Mit A und mehr', cover: '', tracks }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why an unavailable Tagesmix page is empty', () => {
    const mix = { key: 'daypart', title: 'Dein Freitagabend', subtitle: 'why', cover: '', tracks: [] };
    mocks.findHomeMix.mockReturnValue(mix);
    mocks.useQuery.mockReturnValue({
      data: [mix],
      error: null,
      isPending: false,
      isFetching: false,
      isStale: false,
      fetchStatus: 'idle',
      refetch: mocks.refetch,
    });
    const tree = MixScreen({ mixKey: 'daypart', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });
    const empty = tree.props.empty as React.ReactElement<ElementProps>;
    expect(empty.props.title).toBe('Not enough listening history for this time of day yet');
  });

  it('offers shuffle beside play on a history mix and starts the queue shuffled', async () => {
    const tracks = [
      { id: '10', title: 'A' },
      { id: '11', title: 'B' },
    ];
    const mix = { key: 'on-repeat', title: 'Auf Wiederholung', subtitle: '', cover: '', tracks };
    mocks.findHomeMix.mockReturnValue(mix);
    mocks.playbackSelection.mockImplementation((selected: unknown[], startIndex: number) => ({
      tracks: selected,
      startIndex,
    }));
    mocks.playTracks.mockResolvedValue(undefined);
    mocks.toggleShuffle.mockResolvedValue(undefined);
    mocks.useQuery.mockReturnValue({
      data: [mix],
      error: null,
      isPending: false,
      isFetching: false,
      isStale: false,
      fetchStatus: 'idle',
      refetch: mocks.refetch,
    });

    const tree = MixScreen({ mixKey: 'on-repeat', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });
    const hero = tree.props.hero as React.ReactElement<ElementProps>;
    const shuffle = hero.props.shuffle as { testID: string; disabled: boolean; onPress: () => void };

    expect(shuffle).toMatchObject({ testID: 'mix-shuffle', disabled: false });
    expect(hero.props.play).toMatchObject({ testID: 'mix-play-all' });
    shuffle.onPress();
    await vi.waitFor(() => expect(mocks.toggleShuffle).toHaveBeenCalledOnce());
    expect(mocks.playTracks).toHaveBeenCalledWith(tracks, expect.any(Number), {
      context: { type: 'home', id: 'mix:on-repeat', label: 'Auf Wiederholung' },
    });
  });
});
