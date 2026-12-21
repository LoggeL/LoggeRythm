import React from 'react';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/error';
import type { Track } from '../../api/types';
import { createMusicQueryOptions } from '../../data/queryOptions';
import { strings } from '../../localization';
import { libraryStrings } from '../../screens/libraryStrings';
import { mount, type MountedScreen } from '../../test/mount';
import { byTestId, byType, queryByTestId } from '../../test/render';
import {
  formatQuickAddSearchError,
  PlaylistQuickAddSheet,
  QUICK_ADD_SEARCH_DEBOUNCE_MS,
} from './PlaylistQuickAddSheet';

const harness = vi.hoisted(() => ({
  client: null as QueryClient | null,
  searchTracks: vi.fn(),
}));

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => harness.client,
}));
vi.mock('../../data/repositories', () => ({ musicRepository: {} }));
vi.mock('../../offline/registry', () => ({
  getOfflineSnapshot: () => ({ scope: null }),
  trackIsExplicitlyDownloaded: () => false,
}));
vi.mock('../../offline/lyricsCache', () => ({
  readOfflineLyrics: vi.fn(),
  saveOfflineLyrics: vi.fn(),
}));
vi.mock('../../data', async () => {
  const { isRemoteOffline } = await import('../../data/remoteState');
  const { createMusicQueryOptions: createOptions } = await import('../../data/queryOptions');
  return {
    invalidatePlaylistCaches: vi.fn(),
    isRemoteOffline,
    musicQueries: createOptions({
      searchTracks: (...args: unknown[]) => harness.searchTracks(...args),
    } as never),
    musicRepository: { addToPlaylist: vi.fn() },
    optimisticallyAddPlaylistTrack: vi.fn(),
    restorePlaylistCache: vi.fn(),
  };
});
vi.mock('../ui', () => ({
  AppText: 'AppText',
  Artwork: 'Artwork',
  BottomSheet: 'BottomSheet',
  EmptyState: 'EmptyState',
  IconButton: 'IconButton',
  SearchField: 'SearchField',
}));
vi.mock('./autoBrowse', () => ({ refreshAutoBrowse: vi.fn() }));
vi.mock('./InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('./useKeyboardInset', () => ({ useKeyboardInset: () => 0 }));

function sampleTrack(id: string): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    artist_id: '1',
    artists: [{ id: '1', name: 'Artist' }],
    album: 'Album',
    album_id: '2',
    cover: '',
    duration_sec: 180,
    preview_url: null,
    rank: 0,
    release_date: '',
  };
}

let screen: MountedScreen | null = null;

/** Opens the sheet, or shows the open one with new props, and returns what is on screen. */
function renderSheet(visible = true, scope = 'https://music.test::user:7') {
  const sheet = (
    <PlaylistQuickAddSheet visible={visible} playlistId={42} scope={scope} existingTrackIds={existing} onClose={onClose} />
  );
  if (screen === null) screen = mount(sheet);
  else screen.rerender(sheet);
  return screen.tree;
}
const existing = new Set<string>();
const onClose = vi.fn();

describe('PlaylistQuickAddSheet search error presentation & query behavior', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    harness.client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000 } },
    });
    harness.searchTracks.mockReset();
  });

  afterEach(() => {
    screen?.unmount();
    screen = null;
    harness.client?.clear();
    vi.useRealTimers();
  });

  it('formats offline, rate-limited (with full Retry-After), and generic errors without leaking raw URLs', () => {
    expect(
      formatQuickAddSearchError(new ApiError(0, '', 'Network request GET https://secret.test/api/search failed')),
    ).toBe(libraryStrings.common.offline);

    expect(
      formatQuickAddSearchError(new ApiError(429, '', 'GET /api/search?q=x returned 429', { retryAfterSeconds: 65 })),
    ).toBe(strings.search.rateLimitedWait(65));

    expect(
      formatQuickAddSearchError(new ApiError(429, '', 'GET /api/search?q=x returned 429')),
    ).toBe(strings.search.rateLimited);

    const generic = formatQuickAddSearchError(
      new ApiError(502, '', 'GET /api/search?q=daft returned 502: internal'),
    );
    expect(generic).toBe(libraryStrings.common.loadFailed);
    expect(generic).not.toContain('/api/search');
  });

  it('restores debounce and cache reuse after an explicit Retry and clears searching when closed', async () => {
    let attempts = 0;
    harness.searchTracks.mockImplementation(async (query: string) => {
      attempts += 1;
      if (query === 'daft' && attempts === 1) {
        throw new ApiError(429, '', '429', { retryAfterSeconds: 10 });
      }
      return [sampleTrack(`${query}-${attempts}`)];
    });

    // Seed cache for 'cached' so subsequent typing proves cache reuse after Retry.
    const scope = 'https://music.test::user:7';
    const queries = createMusicQueryOptions({
      searchTracks: (...args: unknown[]) => harness.searchTracks(...args),
    } as never);
    harness.client!.setQueryData(queries.searchTracks(scope, 'cached').queryKey, [sampleTrack('from-cache')]);

    let tree = renderSheet(true, scope);
    (byTestId(tree, 'playlist-quick-add-input').props.onChangeText as (v: string) => void)('daft');
    tree = renderSheet(true, scope);
    await vi.advanceTimersByTimeAsync(QUICK_ADD_SEARCH_DEBOUNCE_MS);
    tree = renderSheet(true, scope);

    const notice = byTestId(tree, 'playlist-quick-add-error');
    expect(notice.props.message).toBe(strings.search.rateLimitedWait(10));

    // Clicking Retry fires immediately (0ms delay) and recovers.
    const retry = notice.props.retry as { onRetry: () => void };
    retry.onRetry();
    tree = renderSheet(true, scope);
    await Promise.resolve();
    await Promise.resolve();
    tree = renderSheet(true, scope);
    expect(harness.searchTracks).toHaveBeenCalledTimes(2);
    expect(queryByTestId(tree, 'playlist-quick-add-error')).toBeNull();
    expect(byTestId(tree, 'playlist-quick-add-row-daft-2')).toBeDefined();

    // After Retry, typing a NEW query MUST still debounce (NOT fire at 0ms) and reuse cache!
    (byTestId(tree, 'playlist-quick-add-input').props.onChangeText as (v: string) => void)('cached');
    tree = renderSheet(true, scope);
    await vi.advanceTimersByTimeAsync(QUICK_ADD_SEARCH_DEBOUNCE_MS - 1);
    expect(harness.searchTracks).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    tree = renderSheet(true, scope);
    // Served from shared cache with zero extra upstream call!
    expect(harness.searchTracks).toHaveBeenCalledTimes(2);
    expect(byTestId(tree, 'playlist-quick-add-row-from-cache')).toBeDefined();

    // Closing the sheet while a search is in flight resets `searching` cleanly.
    harness.searchTracks.mockImplementationOnce(() => new Promise<Track[]>(() => undefined));
    (byTestId(tree, 'playlist-quick-add-input').props.onChangeText as (v: string) => void)('slow');
    tree = renderSheet(true, scope);
    await vi.advanceTimersByTimeAsync(QUICK_ADD_SEARCH_DEBOUNCE_MS);
    tree = renderSheet(true, scope);
    expect(byType(tree, 'ActivityIndicator')).toHaveLength(1);

    tree = renderSheet(false, scope);
    expect(byType(tree, 'ActivityIndicator')).toHaveLength(0);
  });

  it('says that a finished search found nothing, but not while typing, searching or after a failure', async () => {
    const type = (tree: React.ReactNode, value: string) =>
      (byTestId(tree, 'playlist-quick-add-input').props.onChangeText as (v: string) => void)(value);
    const finishSearch = async () => {
      renderSheet();
      await vi.advanceTimersByTimeAsync(QUICK_ADD_SEARCH_DEBOUNCE_MS);
      return renderSheet();
    };
    harness.searchTracks.mockResolvedValue([]);

    let tree = renderSheet();
    expect(queryByTestId(tree, 'playlist-quick-add-empty')).toBeNull();
    type(tree, 'xqzz');
    expect(queryByTestId(renderSheet(), 'playlist-quick-add-empty')).toBeNull();
    tree = await finishSearch();
    expect(byTestId(tree, 'playlist-quick-add-empty').props.title)
      .toBe(libraryStrings.playlist.quickAddNoResults('xqzz'));

    // The answer belongs to that query only.
    type(tree, 'xqzz2');
    expect(queryByTestId(renderSheet(), 'playlist-quick-add-empty')).toBeNull();

    harness.searchTracks.mockRejectedValue(new ApiError(502, '', '502'));
    tree = await finishSearch();
    expect(byTestId(tree, 'playlist-quick-add-error').props.message).toBe(libraryStrings.common.loadFailed);
    expect(queryByTestId(tree, 'playlist-quick-add-empty')).toBeNull();

    harness.searchTracks.mockResolvedValue([sampleTrack('hit')]);
    type(tree, 'daft');
    tree = await finishSearch();
    expect(byTestId(tree, 'playlist-quick-add-row-hit')).toBeDefined();
    expect(queryByTestId(tree, 'playlist-quick-add-empty')).toBeNull();
  });

  it('does not cancel a shared search query still observed by another mounted screen', async () => {
    const scope = 'https://music.test::user:7';
    let resolveShared!: (tracks: Track[]) => void;
    let sharedSignal: AbortSignal | undefined;
    harness.searchTracks.mockImplementation((query: string, signal?: AbortSignal) => {
      if (query === 'shared') {
        sharedSignal = signal;
        return new Promise<Track[]>((resolve) => { resolveShared = resolve; });
      }
      return Promise.resolve([sampleTrack('other')]);
    });

    const queries = createMusicQueryOptions({
      searchTracks: (...args: unknown[]) => harness.searchTracks(...args),
    } as never);
    const otherScreenObserver = new QueryObserver(
      harness.client!,
      queries.searchTracks(scope, 'shared'),
    );
    const otherResults: Track[][] = [];
    const unsubscribeOther = otherScreenObserver.subscribe((result) => {
      if (result.data !== undefined) otherResults.push(result.data);
    });

    let tree = renderSheet(true, scope);
    (byTestId(tree, 'playlist-quick-add-input').props.onChangeText as (v: string) => void)('shared');
    tree = renderSheet(true, scope);
    await vi.advanceTimersByTimeAsync(QUICK_ADD_SEARCH_DEBOUNCE_MS);
    expect(harness.searchTracks).toHaveBeenCalledTimes(1);

    // Quick-Add switches to 'other' (or closes); the other screen's observer MUST stay un-aborted.
    (byTestId(tree, 'playlist-quick-add-input').props.onChangeText as (v: string) => void)('other');
    tree = renderSheet(true, scope);
    expect(sharedSignal?.aborted).toBe(false);

    resolveShared([sampleTrack('shared-ok')]);
    await Promise.resolve();
    await Promise.resolve();
    expect(otherResults.at(-1)?.map((t) => t.id)).toEqual(['shared-ok']);

    unsubscribeOther();
  });
});
