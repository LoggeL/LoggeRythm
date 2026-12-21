import type React from 'react';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import type { HistoryEntry, HistoryPage } from '../history/api';
import { formatHistoryTime, groupHistoryByDay, type HistoryDayGroup } from '../history/historyModel';
import {
  createHistoryActions,
  historyPagesOptions,
  historyQueryKeys,
  type HistoryPages,
} from '../history/queries';
import { queryKeys } from '../data/queryKeys';
import { byTestId, elements, queryByTestId, textContent, type TestElement } from '../test/render';
import {
  historyEntryRemoval,
  ListeningHistoryScreenView,
  type ListeningHistoryScreenViewProps,
} from './ListeningHistoryScreen';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: vi.fn() },
  RefreshControl: 'RefreshControl',
  SectionList: 'SectionList',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../components/ui', () => ({
  BottomSheet: 'BottomSheet',
  EmptyState: 'EmptyState',
  ErrorState: 'ErrorState',
  IconButton: 'IconButton',
  SearchField: 'SearchField',
  SectionHeader: 'SectionHeader',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../components/library/SheetActionRow', () => ({ SheetActionRow: 'SheetActionRow' }));
vi.mock('../components/track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example' }));
vi.mock('../data/queryClient', () => ({ musicCacheScope: vi.fn() }));
vi.mock('../api/generatedOperationClient', () => ({ requestGeneratedOperation: vi.fn() }));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 24 }));
vi.mock('../player/controller', () => ({ playTrackRow: vi.fn() }));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  useTvEnvironment: () => ({ isTv: false }),
}));

const SCOPE = 'https://music.example::user:7';

function entry(playId: number, playedAt: string, title = `Song ${playId}`): HistoryEntry {
  return {
    play_id: playId,
    played_at: playedAt,
    id: String(1000 + playId),
    title,
    artist: 'Artist',
    artist_id: '9',
    artists: [{ id: '9', name: 'Artist' }],
    album: 'Album',
    album_id: '7',
    cover: '',
    duration_sec: 200,
  };
}

const NOW = new Date('2026-12-02T12:00:00Z');
const ENTRIES = [
  entry(4, '2026-12-02T11:00:00Z', 'Neueste'),
  entry(3, '2026-12-02T10:00:00Z'),
  entry(2, '2026-12-02T09:00:00Z', 'Älteste heute'),
  entry(1, '2026-11-30T20:43:00Z', 'Montagabend'),
];

function sections(): HistoryDayGroup[] {
  return groupHistoryByDay(ENTRIES, NOW, 'de', 'Europe/Berlin');
}

function viewProps(overrides: Partial<ListeningHistoryScreenViewProps> = {}): ListeningHistoryScreenViewProps {
  return {
    sections: sections(),
    locale: 'de',
    search: '',
    query: '',
    status: 'success',
    refreshing: false,
    hasNextPage: true,
    fetchingNextPage: false,
    nextPageFailed: false,
    notice: null,
    clearMenuOpen: false,
    clearBusy: false,
    bottomInset: 24,
    onChangeSearch: vi.fn(),
    onRetry: vi.fn(),
    onRefresh: vi.fn(),
    onLoadMore: vi.fn(),
    onPlay: vi.fn(),
    onActions: vi.fn(),
    onOpenClearMenu: vi.fn(),
    onCloseClearMenu: vi.fn(),
    onSelectClearRange: vi.fn(),
    onDismissNotice: vi.fn(),
    onOpenAlbum: vi.fn(),
    onOpenArtist: vi.fn(),
    ...overrides,
  };
}

function renderRow(tree: React.ReactNode, sectionIndex: number, index: number): TestElement {
  const list = byTestId(tree, 'history-list');
  const section = (list.props.sections as HistoryDayGroup[])[sectionIndex];
  const renderItem = list.props.renderItem as (info: {
    item: HistoryEntry;
    index: number;
    section: HistoryDayGroup;
  }) => React.ReactNode;
  return renderItem({ item: section.data[index], index, section }) as TestElement;
}

function trackRow(row: TestElement): TestElement {
  const found = elements(row).find((element) => element.type === 'StandardTrackRow');
  if (found === undefined) throw new Error('row has no StandardTrackRow');
  return found;
}

function pagesData(pages: HistoryPage[]): HistoryPages {
  return { pages, pageParams: pages.map((_, index) => (index === 0 ? null : `c${index}`)) };
}

function seedHistory(client: QueryClient, q = ''): void {
  client.setQueryData<HistoryPages>(
    historyQueryKeys.list(SCOPE, q),
    pagesData([
      { items: ENTRIES.slice(0, 2), next_cursor: 'c1' },
      { items: ENTRIES.slice(2), next_cursor: null },
    ]),
  );
}

function historyIds(client: QueryClient, q = ''): number[] {
  const data = client.getQueryData<HistoryPages>(historyQueryKeys.list(SCOPE, q));
  return (data?.pages ?? []).flatMap((page) => page.items.map((item) => item.play_id));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ListeningHistoryScreenView', () => {
  it('renders day headers, and a time per row', () => {
    const tree = ListeningHistoryScreenView(viewProps());
    const list = byTestId(tree, 'history-list');
    const header = (list.props.renderSectionHeader as (info: { section: HistoryDayGroup }) => React.ReactNode)({
      section: sections()[1],
    });
    expect(byTestId(header, 'history-day-2026-11-30')).toBeDefined();
    expect(elements(header).find((element) => element.type === 'SectionHeader')?.props.title).toBe(
      'Montag, 30. November',
    );

    const row = renderRow(tree, 1, 0);
    const track = trackRow(row);
    expect(track.props.testID).toBe('history-row-1');
    expect(track.props.caption).toBe(formatHistoryTime('2026-11-30T20:43:00Z', 'de'));
    expect(track.props.caption).toMatch(/^\d{2}:\d{2}$/);
    expect(track.props.track).toMatchObject({ id: '1001', title: 'Montagabend' });
    expect(track.props.track).not.toHaveProperty('play_id');
  });

  it('loads further pages at the end and shows the loading indicator', () => {
    const onLoadMore = vi.fn();
    const tree = ListeningHistoryScreenView(viewProps({ onLoadMore }));
    (byTestId(tree, 'history-list').props.onEndReached as () => void)();
    expect(onLoadMore).toHaveBeenCalledOnce();

    const fetching = ListeningHistoryScreenView(viewProps({ onLoadMore, fetchingNextPage: true }));
    (byTestId(fetching, 'history-list').props.onEndReached as () => void)();
    expect(onLoadMore).toHaveBeenCalledOnce();
    const footer = byTestId(fetching, 'history-list').props.ListFooterComponent as React.ReactNode;
    expect(byTestId(footer, 'history-loading-more')).toBeDefined();

    const done = ListeningHistoryScreenView(viewProps({ onLoadMore, hasNextPage: false }));
    (byTestId(done, 'history-list').props.onEndReached as () => void)();
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it('stops auto-paging after a failed page and offers an explicit retry', () => {
    const onLoadMore = vi.fn();
    const tree = ListeningHistoryScreenView(viewProps({ onLoadMore, nextPageFailed: true }));
    (byTestId(tree, 'history-list').props.onEndReached as () => void)();
    expect(onLoadMore).not.toHaveBeenCalled();
    const footer = byTestId(tree, 'history-list').props.ListFooterComponent as React.ReactNode;
    const notice = byTestId(footer, 'history-load-more-error');
    (notice.props.retry as { onRetry: () => void }).onRetry();
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it('routes play and the ⋯ actions of a row', () => {
    const onPlay = vi.fn();
    const onActions = vi.fn();
    const tree = ListeningHistoryScreenView(viewProps({ onPlay, onActions }));
    const row = renderRow(tree, 0, 1);
    const track = trackRow(row);
    (track.props.onPlay as () => void)();
    expect(onPlay).toHaveBeenCalledWith(sections()[0], 1);
    (track.props.onActions as () => void)();
    expect(onActions).toHaveBeenCalledWith(ENTRIES[1]);
  });

  it('offers removal in the ⋯ sheet with its own wording, and never reports a failed one as done', async () => {
    const removeEntry = vi.fn(async () => 'removed' as const);
    const removal = historyEntryRemoval(ENTRIES[3], SCOPE, removeEntry);
    expect(removal.accountScope).toBe(SCOPE);
    expect(removal.copy).toEqual({
      label: 'Aus dem Verlauf entfernen',
      succeeded: '„Montagabend“ aus dem Verlauf entfernt.',
      failed: '„Montagabend“ konnte nicht aus dem Verlauf entfernt werden.',
    });
    await expect(removal.onRemove()).resolves.toBeUndefined();
    expect(removeEntry).toHaveBeenCalledExactlyOnceWith(ENTRIES[3]);

    const failing = historyEntryRemoval(ENTRIES[3], SCOPE, async () => 'failed');
    await expect(failing.onRemove()).rejects.toThrow('konnte nicht aus dem Verlauf entfernt werden');
  });

  it('offers the clear menu with three ranges', () => {
    const onOpenClearMenu = vi.fn();
    const onSelectClearRange = vi.fn();
    const closed = ListeningHistoryScreenView(viewProps({ onOpenClearMenu }));
    const menuButton = byTestId(closed, 'history-clear-menu');
    expect(menuButton.props.accessibilityLabel).toBe('Verlauf löschen …');
    (menuButton.props.onPress as () => void)();
    expect(onOpenClearMenu).toHaveBeenCalledOnce();

    const open = ListeningHistoryScreenView(viewProps({ clearMenuOpen: true, onSelectClearRange }));
    expect(byTestId(open, 'history-clear-sheet').props.visible).toBe(true);
    expect(['hour', 'today', 'week'].map((range) => byTestId(open, `history-clear-${range}`).props.label)).toEqual([
      'Letzte Stunde',
      'Heute',
      'Letzte 7 Tage',
    ]);
    (byTestId(open, 'history-clear-today').props.onPress as () => void)();
    expect(onSelectClearRange).toHaveBeenCalledWith('today');
  });

  it('shows search, empty, no-match, error and notice states', () => {
    const onChangeSearch = vi.fn();
    const searching = ListeningHistoryScreenView(viewProps({ search: 'daft', onChangeSearch }));
    expect(byTestId(searching, 'history-search').props.value).toBe('daft');
    (byTestId(searching, 'history-search').props.onChangeText as (value: string) => void)('punk');
    expect(onChangeSearch).toHaveBeenCalledWith('punk');

    const empty = ListeningHistoryScreenView(viewProps({ sections: [], hasNextPage: false }));
    expect(
      (byTestId(empty, 'history-list').props.ListEmptyComponent as TestElement).props.testID,
    ).toBe('history-empty');
    const noMatch = ListeningHistoryScreenView(viewProps({ sections: [], query: 'xyz', hasNextPage: false }));
    expect(
      (byTestId(noMatch, 'history-list').props.ListEmptyComponent as TestElement).props.message,
    ).toBe('Nichts in deinem Verlauf passt zu „xyz“.');

    const onRetry = vi.fn();
    const failed = ListeningHistoryScreenView(viewProps({ status: 'error', onRetry }));
    expect(queryByTestId(failed, 'history-list')).toBeNull();
    (byTestId(failed, 'history-error').props.onRetry as () => void)();
    expect(onRetry).toHaveBeenCalledOnce();

    const onDismissNotice = vi.fn();
    const withNotice = ListeningHistoryScreenView(
      viewProps({ notice: { kind: 'error', message: 'Kaputt' }, onDismissNotice }),
    );
    expect(byTestId(withNotice, 'history-notice').props).toMatchObject({
      tone: 'danger',
      live: 'assertive',
      message: 'Kaputt',
    });
    (byTestId(withNotice, 'history-notice-dismiss').props.onPress as () => void)();
    expect(onDismissNotice).toHaveBeenCalledOnce();
    expect(textContent(withNotice)).toEqual([]);
  });
});

describe('ListeningHistoryScreenView on Android TV', () => {
  it('keeps replay only: no search, clearing or removing, and starts on the newest play', () => {
    const tree = ListeningHistoryScreenView(viewProps({ isTv: true }));

    expect(queryByTestId(tree, 'history-search')).toBeNull();
    expect(queryByTestId(tree, 'history-clear-menu')).toBeNull();
    expect(queryByTestId(tree, 'history-clear-sheet')).toBeNull();
    const first = renderRow(tree, 0, 0);
    const second = renderRow(tree, 0, 1);
    expect(trackRow(first).props.hasTVPreferredFocus).toBe(true);
    expect(trackRow(second).props.hasTVPreferredFocus).toBeUndefined();
    expect(elements(first).some((el) => el.props.icon === 'close')).toBe(false);
  });
});

describe('history paging', () => {
  it('passes each page cursor to the next request until the last page', async () => {
    const client = new QueryClient();
    const fetchPage = vi.fn(async ({ cursor }: { cursor: string | null }) =>
      cursor === null
        ? { items: [ENTRIES[0], ENTRIES[1]], next_cursor: 'c1' }
        : cursor === 'c1'
          ? { items: [ENTRIES[2]], next_cursor: 'c2' }
          : { items: [ENTRIES[3]], next_cursor: null },
    );
    const options = historyPagesOptions(SCOPE, 'song', fetchPage);
    const data = await client.fetchInfiniteQuery({ ...options, pages: 3 });
    expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
      { cursor: null, q: 'song' },
      { cursor: 'c1', q: 'song' },
      { cursor: 'c2', q: 'song' },
    ]);
    expect(data.pages.flatMap((page) => page.items.map((item) => item.play_id))).toEqual([4, 3, 2, 1]);
    expect(options.getNextPageParam(data.pages[2], data.pages, 'c2', data.pageParams)).toBeUndefined();
    expect(options.queryKey).toEqual(['music', 'history', SCOPE, 'list', 'song']);
    client.clear();
  });
});

describe('createHistoryActions', () => {
  let client: QueryClient;
  const notify = vi.fn();
  const playTracks = vi.fn(async () => undefined);
  const confirm = vi.fn(async () => true);

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    notify.mockReset();
    playTracks.mockClear();
    confirm.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    client.clear();
    vi.restoreAllMocks();
  });

  function actions(overrides: Partial<Parameters<typeof createHistoryActions>[0]> = {}) {
    return createHistoryActions({
      queryClient: client,
      scope: SCOPE,
      accountId: 7,
      playTracks,
      confirm,
      notify,
      deleteEntry: vi.fn(async () => undefined),
      deleteRange: vi.fn(async () => 0),
      now: () => NOW,
      ...overrides,
    });
  }

  it('removes an entry optimistically and refreshes stats and insights on success', async () => {
    seedHistory(client);
    seedHistory(client, 'song');
    client.setQueryData(queryKeys.profile.stats(SCOPE), { total_plays: 4 });
    client.setQueryData(queryKeys.profile.insights(SCOPE, '30d'), { play_count: 4 });
    client.setQueryData(queryKeys.profile.artistStats(SCOPE, '9'), { playCount: 4 });
    client.setQueryData(queryKeys.profile.trackStats(SCOPE, '1'), { playCount: 4 });
    const pending = deferred<void>();
    const deleteEntry = vi.fn(() => pending.promise);
    const removal = actions({ deleteEntry }).removeEntry(ENTRIES[1]);

    await vi.waitFor(() => expect(deleteEntry).toHaveBeenCalledWith(3));
    expect(historyIds(client)).toEqual([4, 2, 1]);
    expect(historyIds(client, 'song')).toEqual([4, 2, 1]);
    pending.resolve();
    await expect(removal).resolves.toBe('removed');
    expect(client.getQueryState(queryKeys.profile.stats(SCOPE))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.profile.insights(SCOPE, '30d'))?.isInvalidated).toBe(true);
    // „Du & {Künstler}" and the track sheet's „{n}× gehört" drop the play too.
    expect(client.getQueryState(queryKeys.profile.artistStats(SCOPE, '9'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.profile.trackStats(SCOPE, '1'))?.isInvalidated).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('rolls the entry back and shows an error when the server refuses', async () => {
    seedHistory(client);
    const pending = deferred<void>();
    const deleteEntry = vi.fn(() => pending.promise);
    const removal = actions({ deleteEntry }).removeEntry(ENTRIES[1]);
    await vi.waitFor(() => expect(historyIds(client)).toEqual([4, 2, 1]));

    pending.reject(new ApiError(500, '{"detail":"boom"}', 'DELETE failed'));
    await expect(removal).resolves.toBe('failed');
    expect(historyIds(client)).toEqual([4, 3, 2, 1]);
    expect(notify).toHaveBeenCalledWith({
      kind: 'error',
      message: '„Song 3“ konnte nicht aus dem Verlauf entfernt werden.',
    });
  });

  it('keeps an entry removed that the server no longer has', async () => {
    seedHistory(client);
    const deleteEntry = vi.fn(async () => {
      throw new ApiError(404, '{"detail":"x"}', 'gone');
    });
    await expect(actions({ deleteEntry }).removeEntry(ENTRIES[0])).resolves.toBe('already-gone');
    expect(historyIds(client)).toEqual([3, 2, 1]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('asks before clearing a range and does nothing when cancelled', async () => {
    seedHistory(client);
    confirm.mockResolvedValueOnce(false);
    const deleteRange = vi.fn(async () => 3);
    await expect(actions({ deleteRange }).clearRange('hour')).resolves.toBe('cancelled');
    expect(confirm).toHaveBeenCalledWith({
      title: 'Verlauf löschen: Letzte Stunde?',
      message:
        'Die Einträge werden endgültig entfernt. Statistiken, Wrapped und deine Mixe passen sich daran an.',
      confirmLabel: 'Löschen',
      cancelLabel: 'Abbrechen',
    });
    expect(deleteRange).not.toHaveBeenCalled();
    expect(historyIds(client)).toEqual([4, 3, 2, 1]);
  });

  it('clears a confirmed range, resets the history and refreshes derived data', async () => {
    seedHistory(client);
    client.setQueryData(queryKeys.profile.stats(SCOPE), { total_plays: 4 });
    client.setQueryData(queryKeys.home.personalMixes(SCOPE), []);
    const daypartKey = queryKeys.home.daypartMix(SCOPE, 'Europe/Berlin', '2026-12-02:midday');
    client.setQueryData(daypartKey, { available: true });
    client.setQueryData(queryKeys.home.mixes(SCOPE), []);
    client.setQueryData(queryKeys.home.becauseYouListened(SCOPE), []);
    client.setQueryData(queryKeys.home.releaseRadar(SCOPE), []);
    confirm.mockResolvedValueOnce(true);
    const deleteRange = vi.fn(async () => 3);
    await expect(actions({ deleteRange }).clearRange('week')).resolves.toBe('cleared');
    expect(deleteRange).toHaveBeenCalledWith(
      new Date('2026-11-25T12:00:00Z'),
      new Date('2026-12-02T12:05:00Z'),
    );
    // resetQueries drops the loaded pages so the list starts over from page one.
    expect(client.getQueryData(historyQueryKeys.list(SCOPE, ''))).toBeUndefined();
    expect(client.getQueryState(queryKeys.profile.stats(SCOPE))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.home.personalMixes(SCOPE))?.isInvalidated).toBe(true);
    // The Tagesmix is a sibling of the personal mixes, not below it.
    expect(client.getQueryState(daypartKey)?.isInvalidated).toBe(true);
    // „Für dich" and "Weil du … gehört hast" are seeded from the deleted plays.
    expect(client.getQueryState(queryKeys.home.mixes(SCOPE))?.isInvalidated).toBe(true);
    expect(
      client.getQueryState(queryKeys.home.becauseYouListened(SCOPE))?.isInvalidated,
    ).toBe(true);
    // Not play-seeded: left alone.
    expect(client.getQueryState(queryKeys.home.releaseRadar(SCOPE))?.isInvalidated).toBe(false);
    expect(notify).toHaveBeenCalledWith({ kind: 'info', message: '3 Einträge gelöscht.' });
  });

  it('reports a failed range deletion visibly and keeps the list', async () => {
    seedHistory(client);
    confirm.mockResolvedValueOnce(true);
    const deleteRange = vi.fn(async () => {
      throw new ApiError(503, '', 'down');
    });
    await expect(actions({ deleteRange }).clearRange('today')).resolves.toBe('failed');
    expect(historyIds(client)).toEqual([4, 3, 2, 1]);
    expect(notify).toHaveBeenCalledWith({
      kind: 'error',
      message: 'Der Verlauf konnte nicht gelöscht werden. Versuche es erneut.',
    });
  });

  it('plays the tapped row and the older entries of its day as a "Hörverlauf" queue', async () => {
    const [today] = sections();
    await actions().play(today, 1);
    expect(playTracks).toHaveBeenCalledOnce();
    const [tracks, startIndex, options] = playTracks.mock.calls[0] as unknown as [
      { id: string }[],
      number,
      { context: { type: string; id: string; label: string } },
    ];
    expect(tracks.map((track) => track.id)).toEqual(['1003', '1002']);
    expect(startIndex).toBe(0);
    expect(options.context).toEqual({
      type: 'recent',
      id: 'history:7:2026-12-02',
      label: 'Hörverlauf',
    });
  });

  it('surfaces a playback failure instead of swallowing it', async () => {
    playTracks.mockRejectedValueOnce(new Error('native down'));
    const [today] = sections();
    await actions().play(today, 0);
    expect(notify).toHaveBeenCalledWith({ kind: 'error', message: 'Wiedergabe fehlgeschlagen' });
  });
});
