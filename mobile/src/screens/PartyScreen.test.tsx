import type React from 'react';
import { AccessibilityInfo, ToastAndroid } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartyState, PartyTrack } from '../api/types';
import { useBackHandler } from '../hooks/useBackHandler';
import { strings } from '../localization';
import { byTestId, elements, flatStyle, queryByTestId } from '../test/render';
import PartyScreen from './PartyScreen';

const mocks = vi.hoisted(() => ({
  isTv: false,
  isFocused: true,
  query: '',
  setQuery: vi.fn(),
  useTvFocusReturn: vi.fn(),
  party: null as unknown,
  partyReorder: vi.fn(),
  partyRemoveTrack: vi.fn(),
  partyAddTrack: vi.fn(),
  results: [] as unknown[],
}));
const runtime = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react', async (importOriginal) => {
  const { createHookRuntime } = await import('../test/hookRuntime');
  const created = createHookRuntime();
  runtime.current = created;
  return created.mockReact(await importOriginal<typeof import('react')>());
});
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: vi.fn() },
  Platform: { OS: 'android' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Share: { share: vi.fn() },
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  ToastAndroid: { SHORT: 0, show: vi.fn() },
  View: 'View',
}));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => mocks.isFocused }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/KeyboardSpacer', () => ({ KeyboardSpacer: 'KeyboardSpacer' }));
vi.mock('../components/ui', () => ({
  ActionButton: 'ActionButton',
  AppText: 'AppText',
  EmptyState: 'EmptyState',
  ErrorState: 'ErrorState',
  SearchField: 'SearchField',
  SectionHeader: 'SectionHeader',
}));
vi.mock('../components/party/ConnectedPartyParts', () => ({
  ConnectedPartyNowPlayingCard: 'NowPlayingCard',
  ConnectedPartyQueueRow: 'QueueRow',
  ConnectedPartySearchResultRow: 'SearchResultRow',
}));
vi.mock('../components/party/KaraokeRoom', () => ({ KaraokeRoom: 'KaraokeRoom' }));
vi.mock('../components/party/PartyHeader', () => ({ PartyHeader: 'PartyHeader' }));
vi.mock('../components/party/PartyMembers', () => ({ PartyMembers: 'PartyMembers' }));
vi.mock('../components/party/PartyNotices', () => ({
  PartyNotice: 'PartyNotice',
  PartyNoticeStack: 'PartyNoticeStack',
}));
vi.mock('../components/party/PartyTrackActionsSheet', () => ({
  PartyTrackActionsSheet: 'PartyTrackActionsSheet',
}));
vi.mock('../components/party/PartyJam2Controls', () => ({
  PartyInteractionBar: 'PartyInteractionBar',
  PartySavePlaylistSheet: 'PartySavePlaylistSheet',
}));
vi.mock('../components/party/PartyKioskModal', () => ({ PartyKioskModal: 'PartyKioskModal' }));
vi.mock('../config', () => ({
  getApiBase: async () => 'https://music.example.test',
  getCurrentApiBase: () => 'https://music.example.test',
}));
vi.mock('../data', () => ({ musicCacheScope: () => 'scope' }));
vi.mock('../data/repositories', () => ({
  musicRepository: { partyReorder: mocks.partyReorder, partyRemoveTrack: mocks.partyRemoveTrack, partyAddTrack: mocks.partyAddTrack },
}));
vi.mock('../hooks/useBackHandler', () => ({ useBackHandler: vi.fn() }));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../party/usePartySearch', () => ({
  isPartySearchableQuery: () => false,
  usePartySearch: () => [
    { query: mocks.query, results: mocks.results, loading: false, error: null }, mocks.setQuery, vi.fn(),
  ],
}));
vi.mock('../party/partyRuntime', () => ({
  partySession: () => ({ enter: vi.fn(), getSnapshot: () => ({ endedCode: null }) }),
  usePartySession: () => ({
    code: 'ABC123',
    phase: 'connected',
    party: mocks.party,
    detached: false,
    controlOnly: false,
    error: null,
    playbackError: null,
    endedCode: null,
    endedNotice: null,
  }),
}));
vi.mock('../player/player', () => ({
  PlaybackState: { Buffering: 'buffering' },
  usePlaybackState: () => 'playing',
}));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  useTvEnvironment: () => ({ isTv: mocks.isTv }),
  useTvFocusReturn: mocks.useTvFocusReturn,
}));

const track = (id: number) => ({ id, title: `Song ${id}`, artist: 'Artist' }) as PartyTrack;

function render(): React.ReactNode {
  const { render: run } = runtime.current as { render: <T>(create: () => T) => T };
  return run(() => PartyScreen({ code: 'ABC123', onClose: vi.fn() }));
}
/** The blocks of the screen from top to bottom. */
const BLOCKS = ['PartyHeader', 'NowPlayingCard', 'SearchField', 'QueueRow', 'PartyMembers'];
const blocks = (tree: React.ReactNode) =>
  elements(tree).map((element) => element.type).filter((type, index, all) =>
    BLOCKS.includes(type as string) && all.indexOf(type) === index);
const rows = (tree: React.ReactNode) =>
  elements(tree).filter((element) => element.type === 'QueueRow').map((element) => element.props.index);
const menu = (tree: React.ReactNode) =>
  elements(tree).find((element) => element.type === 'PartyTrackActionsSheet')!;

describe('PartyScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (runtime.current as { reset: () => void }).reset();
    mocks.isTv = false;
    mocks.isFocused = true;
    mocks.query = '';
    mocks.results = [];
    mocks.party = {
      code: 'ABC123',
      is_host: true,
      current_index: 2,
      tracks: [track(1), track(2), track(3), track(4), track(5)],
      members: [],
    } as unknown as PartyState;
  });

  it('offers adding songs right after playback, before the queue', () => {
    expect(blocks(render())).toEqual(BLOCKS);
  });

  it('moves the focused search to the top, so the keyboard leaves its results visible', () => {
    const tree = render();
    expect(elements(tree).some((element) => element.type === 'KeyboardSpacer')).toBe(true);
    const scrollTo = vi.fn();
    (byTestId(tree, 'party-screen').props.ref as { current: unknown }).current = { scrollTo };
    (byTestId(tree, 'party-search-section').props.onLayout as (event: unknown) => void)({
      nativeEvent: { layout: { y: 640 } },
    });
    (byTestId(tree, 'party-search-input').props.onFocus as () => void)();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 640, animated: true });
  });

  it('confirms an added song where the user is looking, and scrolls up to a failure', async () => {
    mocks.results = [track(9)];
    const add = () => {
      const row = elements(render()).find((element) => element.type === 'SearchResultRow')!;
      (row.props.onAdd as () => void)();
    };
    const scrollTo = vi.fn();
    (byTestId(render(), 'party-screen').props.ref as { current: unknown }).current = { scrollTo };

    mocks.partyAddTrack.mockResolvedValueOnce(undefined);
    add();
    await vi.waitFor(() =>
      expect(ToastAndroid.show).toHaveBeenCalledExactlyOnceWith(strings.party.added('Song 9'), ToastAndroid.SHORT));
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(strings.party.added('Song 9'));
    expect(scrollTo).not.toHaveBeenCalled();

    mocks.partyAddTrack.mockRejectedValueOnce(new Error('offline'));
    await vi.waitFor(() => expect(menu(render()).props.locked).toBe(false));
    add();
    await vi.waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: true }));
    expect(ToastAndroid.show).toHaveBeenCalledOnce();
  });

  it('folds the played songs away and shows them on request', () => {
    expect(rows(render())).toEqual([3, 4]);
    (byTestId(render(), 'party-history-toggle').props.onPress as () => void)();
    expect(rows(render())).toEqual([3, 4, 0, 1]);
  });

  it('moves a song from its menu, and closes the menu when that fails so the error is visible', async () => {
    const row = elements(render()).find((element) => element.type === 'QueueRow')!;
    (row.props.onActions as () => void)();
    expect(menu(render()).props.entryId).toBe(4);

    mocks.partyReorder.mockResolvedValueOnce(undefined);
    (menu(render()).props.onMove as (from: number, to: number) => void)(3, 4);
    expect(mocks.partyReorder).toHaveBeenCalledWith('ABC123', [1, 2, 3, 5, 4]);
    await vi.waitFor(() => expect(menu(render()).props.locked).toBe(false));
    expect(menu(render()).props.entryId).toBe(4);

    mocks.partyReorder.mockRejectedValueOnce(new Error('offline'));
    (menu(render()).props.onMove as (from: number, to: number) => void)(3, 4);
    await vi.waitFor(() => expect(menu(render()).props.entryId).toBeNull());
    const stack = elements(render()).find((element) => element.type === 'PartyNoticeStack')!;
    expect(stack.props.notices).toEqual([
      expect.objectContaining({
        testID: 'party-action-error',
        message: strings.party.moveFailed('Song 4', 'offline'),
      }),
    ]);
  });

  it('keeps the TV order: playback, the whole queue, members', () => {
    mocks.isTv = true;
    const tree = render();
    expect(blocks(tree)).toEqual(['PartyHeader', 'NowPlayingCard', 'QueueRow', 'PartyMembers']);
    expect(rows(tree)).toEqual([3, 4, 0, 1]);
    expect(queryByTestId(tree, 'party-history-toggle')).toBeNull();
  });

  it('clears the song search on Back, but only while the Jam is the screen on top', () => {
    mocks.query = 'daft';
    render();
    const [enabled, onBack] = vi.mocked(useBackHandler).mock.lastCall!;
    expect(enabled).toBe(true);
    expect(onBack()).toBe(true);
    expect(mocks.setQuery).toHaveBeenCalledWith('');
    mocks.isFocused = false;
    render();
    expect(vi.mocked(useBackHandler).mock.lastCall![0]).toBe(false);
  });

  it('returns the TV focus with the screen and keeps clear of the mini player', () => {
    mocks.isTv = true;
    const screen = byTestId(render(), 'party-screen');
    expect(mocks.useTvFocusReturn).toHaveBeenLastCalledWith({ scope: 'party', active: true, enabled: true });
    // The app shell already keeps the overscan free.
    expect(flatStyle(screen.props.style)).not.toHaveProperty('paddingTop');
    expect(screen.props.contentContainerStyle).toEqual({ paddingBottom: 96 });
  });
});
