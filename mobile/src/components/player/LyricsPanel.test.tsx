import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LyricsLine, LyricsResponse } from '../../api/types';
import { strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import {
  flatStyle,
  queryByTestId as byTestId,
  textContent as renderedText,
} from '../../test/render';
import { metrics } from '../../theme';
import {
  createLyricsPositionSource,
  KaraokeWordsLine,
  LyricLineRow,
  type LyricLineRowProps,
  LyricsPanelView,
} from './LyricsPanel';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));

vi.mock('@tanstack/react-query', () => ({ useQuery: vi.fn() }));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../../connectivity/store', () => ({
  getConnectivitySnapshot: vi.fn(),
  subscribeConnectivity: vi.fn(),
}));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  Skeleton: 'Skeleton',
}));
vi.mock('../../data', () => ({ musicQueries: { lyrics: vi.fn(), lyricsTranslation: vi.fn() } }));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function textContent(node: React.ReactNode): string {
  return renderedText(node).join('');
}

const lines: LyricsLine[] = [
  { t: 12.5, text: 'Signal in the dark' },
  { t: 20, text: '' },
];

const response = (overrides: Partial<LyricsResponse> = {}): LyricsResponse => ({
  lines,
  synced: true,
  source: 'lrclib',
  ai_generated: false,
  ...overrides,
});

function view(
  overrides: Partial<Parameters<typeof LyricsPanelView>[0]> = {},
): React.ReactElement {
  return LyricsPanelView({
    response: undefined,
    error: null,
    isPending: true,
    isFetching: true,
    isStale: false,
    fetchStatus: 'idle',
    activeIndex: -1,
    positionSource: createLyricsPositionSource(0),
    onSeek: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  });
}

/** The source line at the end of the list. */
function sourceLine(rendered: React.ReactNode): string {
  const list = byTestId(rendered, 'lyrics-list');
  return textContent(byTestId(list?.props.ListFooterComponent as React.ReactNode, 'lyrics-source'));
}

/**
 * The list's renderItem returns a memoized `LyricLineRow`; expand it to the
 * row's own host tree (the row is hook-free, so it can be called directly).
 */
function rowRenderer(
  list: React.ReactElement<ElementProps> | null,
): (info: { item: LyricsLine; index: number }) => React.ReactElement<ElementProps> {
  if (list === null) throw new Error('lyrics-list is not rendered');
  const renderItem = list.props.renderItem as (info: {
    item: LyricsLine;
    index: number;
  }) => React.ReactElement<LyricLineRowProps>;
  return (info) => {
    const element = renderItem(info);
    return LyricLineRow(element.props) as React.ReactElement<ElementProps>;
  };
}

describe('LyricsPanelView', () => {
  it('shows recognition progress between polls without flashing an empty result', () => {
    const response: LyricsResponse = { source: null, lines: null, synced: false, ai_generated: false,
      transcription: { state: 'queued', position: 3 } };
    const queued = view({ response, recognition: 'Platz 3', isPending: false, isFetching: false });
    expect(textContent(byTestId(queued, 'lyrics-recognition'))).toContain('Platz 3');
    expect(byTestId(queued, 'lyrics-empty')).toBeNull();
    expect(byTestId(queued, 'lyrics-loading')).not.toBeNull();
    const failed = view({
      response: { ...response, transcription: { state: 'failed', message: 'Test' } },
      error: new Error('Test'), isPending: false, isFetching: false,
    });
    expect(byTestId(failed, 'lyrics-error')).not.toBeNull();
    expect(byTestId(failed, 'lyrics-retry')).not.toBeNull();
  });

  it('renders exclusive accessible loading, hard-error, and empty states', () => {
    const loading = view();
    expect(byTestId(loading, 'lyrics-loading')?.props.accessibilityRole).toBe('progressbar');
    expect(byTestId(loading, 'lyrics-error')).toBeNull();

    const retry = vi.fn();
    const error = view({
      error: new Error('private backend diagnostic'),
      isPending: false,
      isFetching: false,
      onRetry: retry,
    });
    expect(byTestId(error, 'lyrics-error')?.props.accessibilityRole).toBe('alert');
    expect(textContent(error)).toContain(strings.player.lyrics.loadFailed);
    expect(textContent(error)).not.toContain('private backend diagnostic');
    (byTestId(error, 'lyrics-retry')?.props.onPress as () => void)();
    expect(retry).toHaveBeenCalledOnce();

    const empty = view({
      response: response({ lines: null }),
      isPending: false,
      isFetching: false,
    });
    expect(byTestId(empty, 'lyrics-empty')).not.toBeNull();
    expect(byTestId(empty, 'lyrics-list')).toBeNull();
  });

  it('toggles translation from the header and shows it muted under each line', () => {
    const onToggleTranslation = vi.fn();
    const off = view({
      response: response(),
      isPending: false,
      isFetching: false,
      onToggleTranslation,
    });
    const toggle = byTestId(off, 'lyrics-translate-toggle');
    expect(toggle?.props.accessibilityState).toEqual({ checked: false });
    expect(textContent(toggle)).toBe(strings.player.lyrics.translate);
    (toggle?.props.onPress as () => void)();
    expect(onToggleTranslation).toHaveBeenCalledOnce();

    const on = view({
      response: response(),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
      onToggleTranslation,
      translation: { status: 'ready', translations: ['Signal im Dunkeln', ''] },
    });
    expect(byTestId(on, 'lyrics-translate-toggle')?.props.accessibilityState).toEqual({
      checked: true,
    });
    const renderItem = rowRenderer(byTestId(on, 'lyrics-list'));
    const first = renderItem({ item: lines[0], index: 0 });
    const translated = byTestId(first, 'lyrics-translation-0');
    expect(textContent(translated)).toBe('Signal im Dunkeln');
    expect(byTestId(renderItem({ item: lines[1], index: 1 }), 'lyrics-translation-1')).toBeNull();
  });

  it('explains translation progress, failures and already-translated lyrics', () => {
    const props = { response: response(), isPending: false, isFetching: false };
    expect(
      textContent(view({ ...props, translation: { status: 'loading', translations: null } })),
    ).toContain(strings.player.lyrics.translating);
    const retry = vi.fn();
    const failed = view({
      ...props,
      translation: { status: 'failed', translations: null },
      onRetryTranslation: retry,
    });
    expect(textContent(byTestId(failed, 'lyrics-translation-error'))).toContain(
      strings.player.lyrics.translationFailed,
    );
    expect(
      textContent(view({ ...props, translation: { status: 'already-in-language', translations: null } })),
    ).toContain(strings.player.lyrics.translationAlreadyInLanguage);
    expect(
      textContent(view({ ...props, translation: { status: 'unavailable', translations: null } })),
    ).toContain(strings.player.lyrics.translationUnavailable);
  });

  it('says how much text follows word by word, and reports the work and its failure', () => {
    const content = {
      isPending: false,
      isFetching: false,
      activeIndex: -1,
    };
    const timed: LyricsLine[] = [
      { t: 12.5, text: 'Signal', words: [{ t: 12.5, end: 13, text: 'Signal' }] },
      { t: 20, text: 'Noise' },
    ];
    const partly = view({
      ...content,
      response: response({ lines: timed, word_alignment: { aligned_lines: 1, text_lines: 2 } }),
    });
    expect(sourceLine(partly)).toContain(wave2Strings.lyrics.wordLines(1, 2));

    const none = view({
      ...content,
      response: response({ word_alignment: { aligned_lines: 0, text_lines: 1 } }),
    });
    expect(sourceLine(none)).toContain(wave2Strings.lyrics.lineByLine);

    const pending = view({ ...content, response: response(), wordsPending: true });
    expect(byTestId(pending, 'lyrics-words-pending')?.props.accessibilityRole).toBe('progressbar');
    expect(byTestId(pending, 'lyrics-words-error')).toBeNull();

    const retry = vi.fn();
    const failed = view({
      ...content,
      response: response(),
      wordsError: 'Groq is not configured',
      onRetryWords: retry,
    });
    expect(byTestId(failed, 'lyrics-words-error')?.props.accessibilityRole).toBe('alert');
    expect(textContent(byTestId(failed, 'lyrics-words-error'))).toContain(wave2Strings.lyrics.wordsFailed);
    expect(byTestId(failed, 'lyrics-words-error-detail')?.props.detail).toBe('Groq is not configured');
    (byTestId(failed, 'lyrics-retry')?.props.onPress as () => void)();
    expect(retry).toHaveBeenCalledOnce();
    expect(byTestId(failed, 'lyrics-list')).not.toBeNull();
  });

  it('marks AI text in the header and names the source below the lines, without raw provider text', () => {
    const rendered = view({
      response: response({
        source: 'untrusted provider stack trace',
        ai_generated: true,
        cached: true,
      }),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
    });

    expect(textContent(byTestId(rendered, 'lyrics-ai-generated'))).toBe(strings.player.lyrics.aiGenerated);
    // Lines that follow the song are the normal case and get no mark.
    expect(byTestId(rendered, 'lyrics-unsynced')).toBeNull();
    expect(sourceLine(rendered)).toBe(
      strings.player.lyrics.source(strings.player.lyrics.sources.external),
    );
    expect(textContent(rendered)).not.toContain('stack trace');
  });

  it('keeps standard lyrics usable and identifies the pending, failed or empty AI result', () => {
    const props = { response: response(), showingStandardForAi: true, variant: 'ai' as const };
    const pending = view({ ...props, isPending: true, fetchStatus: 'fetching' });
    expect(byTestId(pending, 'lyrics-list')).not.toBeNull();
    expect(textContent(pending)).toContain(strings.player.lyrics.aiPending);
    const failed = view({ ...props, isPending: false, isFetching: false, error: new Error('Unavailable') });
    expect(byTestId(failed, 'lyrics-list')).not.toBeNull();
    expect(textContent(failed)).toContain(strings.player.lyrics.aiFailed);
    const empty = view({ ...props, isFetching: false, isPending: false });
    expect(textContent(empty)).toContain(strings.player.lyrics.aiUnavailable);
  });

  it('marks the active line and seeks once to the exact server timestamp', () => {
    const onSeek = vi.fn();
    const rendered = view({
      response: response(),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
      onSeek,
    });
    const list = byTestId(rendered, 'lyrics-list');
    const renderItem = rowRenderer(list);
    const active = renderItem({ item: lines[0], index: 0 });
    const instrumental = renderItem({ item: lines[1], index: 1 });

    expect(active.props.accessibilityRole).toBe('button');
    expect(active.props.accessibilityState).toEqual({ selected: true });
    expect(active.props.accessibilityLabel).toBe(
      strings.player.lyrics.lineLabel('Signal in the dark', '0:12'),
    );
    (active.props.onPress as () => void)();
    expect(onSeek).toHaveBeenCalledOnce();
    expect(onSeek).toHaveBeenCalledWith(12.5);
    expect(instrumental.props.accessibilityState).toEqual({ selected: false });
    expect(instrumental.props.accessibilityLabel).toBe(
      strings.player.lyrics.lineLabel(strings.player.lyrics.instrumentalLine, '0:20'),
    );
  });

  it('seeks to an early first word and announces the same time to screen readers', () => {
    const onSeek = vi.fn();
    const line = { t: 12.5, text: 'Signal', words: [{ t: 11.6, end: 12, text: 'Signal' }] };
    const rendered = view({
      response: { ...response(), lines: [line] },
      isPending: false,
      isFetching: false,
      onSeek,
    });
    const row = rowRenderer(byTestId(rendered, 'lyrics-list'))({ item: line, index: 0 });
    (row.props.onPress as () => void)();
    expect(onSeek).toHaveBeenCalledWith(11.6);
    expect(row.props.accessibilityLabel).toBe(strings.player.lyrics.lineLabel('Signal', '0:11'));
  });

  it('keeps last-good lyrics visible during refresh and cached refresh failure', () => {
    const refreshing = view({
      response: response(),
      isPending: false,
      isFetching: true,
      isStale: true,
      fetchStatus: 'fetching',
    });
    expect(byTestId(refreshing, 'lyrics-list')).not.toBeNull();
    expect(byTestId(refreshing, 'lyrics-refreshing')).not.toBeNull();

    const retry = vi.fn();
    const failed = view({
      response: response(),
      error: new Error('refresh failed'),
      isPending: false,
      isFetching: false,
      onRetry: retry,
    });
    expect(byTestId(failed, 'lyrics-list')).not.toBeNull();
    expect(byTestId(failed, 'lyrics-cached-error')?.props.accessibilityRole).toBe('alert');
    (byTestId(failed, 'lyrics-retry')?.props.onPress as () => void)();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('renders retryable offline and cached-offline states without hiding lyrics', () => {
    const blockingRetry = vi.fn();
    const blocking = view({
      error: { status: 0 },
      isPending: false,
      isFetching: false,
      isStale: true,
      fetchStatus: 'idle',
      onRetry: blockingRetry,
    });
    expect(byTestId(blocking, 'lyrics-offline')?.props.accessibilityRole).toBe('alert');
    expect(byTestId(blocking, 'lyrics-list')).toBeNull();
    (byTestId(blocking, 'lyrics-retry')?.props.onPress as () => void)();
    expect(blockingRetry).toHaveBeenCalledOnce();

    const cachedRetry = vi.fn();
    const cached = view({
      response: response(),
      error: null,
      isPending: false,
      isFetching: false,
      isStale: true,
      fetchStatus: 'paused',
      onRetry: cachedRetry,
    });
    expect(byTestId(cached, 'lyrics-list')).not.toBeNull();
    expect(byTestId(cached, 'lyrics-cached-offline')?.props.accessibilityRole).toBe('alert');
    (byTestId(cached, 'lyrics-retry')?.props.onPress as () => void)();
    expect(cachedRetry).toHaveBeenCalledOnce();
  });

  it('announces saved stale lyrics without claiming a refresh is active', () => {
    const stale = view({
      response: response(),
      isPending: false,
      isFetching: false,
      isStale: true,
      fetchStatus: 'idle',
    });
    expect(byTestId(stale, 'lyrics-list')).not.toBeNull();
    expect(byTestId(stale, 'lyrics-stale')?.props.accessibilityLiveRegion).toBe('polite');
    expect(byTestId(stale, 'lyrics-refreshing')).toBeNull();
  });

  it('handles non-synced lyrics clearly without misleading seek buttons', () => {
    const onSeek = vi.fn();
    const rendered = view({
      response: response({ synced: false }),
      isPending: false,
      isFetching: false,
      activeIndex: -1,
      onSeek,
    });

    expect(byTestId(rendered, 'lyrics-unsynced')).not.toBeNull();
    expect(textContent(byTestId(rendered, 'lyrics-unsynced'))).toBe(
      strings.player.lyrics.notSynchronized,
    );
    const list = byTestId(rendered, 'lyrics-list');
    const renderItem = rowRenderer(list);
    const row = renderItem({ item: lines[0], index: 0 });
    expect(row.type).toBe('View');
    expect(row.props.onPress).toBeUndefined();
    expect(byTestId(rendered, 'lyrics-sync-button')).toBeNull();
  });

  it('exposes manual-scroll pause hook and Sync-to-current control when auto-scroll is paused', () => {
    const onUserScrollStart = vi.fn();
    const onSyncToCurrent = vi.fn();
    const rendered = view({
      response: response({ synced: true }),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
      autoScrollPaused: true,
      onUserScrollStart,
      onSyncToCurrent,
    });

    const list = byTestId(rendered, 'lyrics-list');
    expect(list?.props.onScrollBeginDrag).toBe(onUserScrollStart);
    const syncBtn = byTestId(rendered, 'lyrics-sync-button');
    expect(syncBtn).not.toBeNull();
    expect(syncBtn?.props.accessibilityLabel).toBe(strings.player.lyrics.followActiveLine);
    expect(syncBtn?.props.accessibilityHint).toBe(strings.player.lyrics.autoScrollPaused);
    (syncBtn?.props.onPress as () => void)();
    expect(onSyncToCurrent).toHaveBeenCalledOnce();
  });

  it('exposes AI lyrics variant toggle and long-press lyrics card selection', () => {
    const onToggleVariant = vi.fn();
    const onStartSelection = vi.fn();
    const rendered = view({
      response: response({ synced: true }),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
      variant: 'default',
      onToggleVariant,
      onStartSelection,
      shareError: null,
    });

    const toggle = byTestId(rendered, 'lyrics-variant-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.props.accessibilityState).toEqual({ checked: false });
    expect(textContent(toggle)).toBe(strings.player.lyrics.aiVariant);
    expect(flatStyle((toggle?.props.style as (state: { pressed: boolean }) => unknown)({ pressed: false })))
      .toMatchObject({ minHeight: metrics.minimumTouchTarget });
    (toggle?.props.onPress as () => void)();
    expect(onToggleVariant).toHaveBeenCalledOnce();

    const list = byTestId(rendered, 'lyrics-list');
    const renderItem = rowRenderer(list);
    const active = renderItem({ item: lines[0], index: 0 });
    const instrumental = renderItem({ item: lines[1], index: 1 });
    (active.props.onLongPress as () => void)();
    expect(onStartSelection).toHaveBeenCalledExactlyOnceWith(0);
    expect(instrumental.props.onLongPress).toBeUndefined();

    const withError = view({
      response: response({ synced: true }),
      isPending: false,
      isFetching: false,
      shareError: 'share-card-color-invalid',
    });
    expect(byTestId(withError, 'lyrics-share-error')?.props.accessibilityRole).toBe('alert');
    expect(textContent(byTestId(withError, 'lyrics-share-error'))).toContain(strings.player.lyrics.shareCardFailed);
    expect(byTestId(withError, 'lyrics-share-error-detail')?.props.detail).toBe('share-card-color-invalid');
  });

  it('turns rows into a capped selection with its own share bar instead of seeking', () => {
    const onSeek = vi.fn();
    const onSelectLine = vi.fn();
    const onCancel = vi.fn();
    const onShare = vi.fn();
    const rendered = view({
      response: response({ synced: true }),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
      autoScrollPaused: true,
      onSyncToCurrent: vi.fn(),
      onSeek,
      selectionMode: {
        selection: { anchor: 0, start: 0, end: 1 },
        limited: false,
        busy: false,
        onSelectLine,
        onCancel,
        onShare,
      },
    });

    expect(byTestId(rendered, 'lyrics-sync-button')).toBeNull();
    const list = byTestId(rendered, 'lyrics-list');
    const renderItem = rowRenderer(list);
    const row = renderItem({ item: lines[1], index: 1 });
    expect(row.props.accessibilityState).toEqual({ checked: true });
    expect(row.props.onLongPress).toBeUndefined();
    (row.props.onPress as () => void)();
    expect(onSelectLine).toHaveBeenCalledExactlyOnceWith(1);
    expect(onSeek).not.toHaveBeenCalled();

    expect(textContent(byTestId(rendered, 'lyrics-selection-count'))).toBe(
      strings.player.lyrics.selectionCount(2, 5),
    );
    (byTestId(rendered, 'lyrics-selection-share')?.props.onPress as () => void)();
    expect(onShare).toHaveBeenCalledOnce();
    (byTestId(rendered, 'lyrics-selection-cancel')?.props.onPress as () => void)();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('renders dedicated instrumental state and word-by-word karaoke spans', () => {
    const instrumental = view({
      response: response({ lines: [], synced: false, instrumental: true }),
      isPending: false,
      isFetching: false,
    });
    expect(byTestId(instrumental, 'lyrics-instrumental')).not.toBeNull();
    expect(byTestId(instrumental, 'lyrics-empty')).toBeNull();

    const karaokeLines: LyricsLine[] = [
      {
        t: 10,
        text: 'Signal in dark',
        words: [
          { t: 10.0, end: 10.6, text: 'Signal' },
          { t: 10.6, end: 11.1, text: 'in' },
          { t: 11.1, end: 11.8, text: 'dark' },
        ],
      },
    ];
    const karaoke = view({
      response: response({ lines: karaokeLines, synced: true }),
      isPending: false,
      isFetching: false,
      activeIndex: 0,
      positionSource: createLyricsPositionSource(10.8),
    });
    // Every line follows word by word, which the text itself shows.
    expect(sourceLine(karaoke)).toBe(strings.player.lyrics.source(strings.player.lyrics.sources.lrclib));
    const list = byTestId(karaoke, 'lyrics-list');
    const renderItem = rowRenderer(list);
    const activeRow = renderItem({ item: karaokeLines[0], index: 0 });
    // The active row hands the live position source to its karaoke line only.
    const [karaokeLine] = React.Children.toArray(activeRow.props.children) as React.ReactElement<{
      words: unknown;
      positionSource: unknown;
    }>[];
    expect(karaokeLine.props.words).toBe(karaokeLines[0].words);
    expect(karaokeLine.props.positionSource).toBeDefined();
    const words = KaraokeWordsLine({ words: karaokeLines[0].words ?? [], position: 10.8 });
    expect(textContent(words)).toContain('Signal');
    expect(textContent(words)).toContain('dark');
  });

  it('gives unchanged rows identical props when the active line moves, so their memo holds', () => {
    const base = {
      response: response(),
      isPending: false,
      isFetching: false,
      positionSource: createLyricsPositionSource(12),
      onSeek: vi.fn(),
      onStartSelection: vi.fn(),
    };
    const rowElement = (activeIndex: number, index: number) => {
      const list = byTestId(view({ ...base, activeIndex }), 'lyrics-list');
      if (list === null) throw new Error('lyrics-list is not rendered');
      const renderItem = list.props.renderItem as (info: {
        item: LyricsLine;
        index: number;
      }) => React.ReactElement<LyricLineRowProps>;
      return renderItem({ item: lines[index], index });
    };
    expect(rowElement(0, 0).props.active).toBe(true);
    expect(rowElement(1, 0).props.active).toBe(false);
    const unchanged = rowElement(0, 1).props;
    const moved = rowElement(-1, 1).props;
    for (const key of Object.keys(unchanged) as (keyof LyricLineRowProps)[]) {
      expect(moved[key]).toBe(unchanged[key]);
    }
    // The focus ring controller belongs to the line, not to one render.
    const first = LyricLineRow(rowElement(0, 0).props) as React.ReactElement<ElementProps>;
    const again = LyricLineRow(rowElement(1, 0).props) as React.ReactElement<ElementProps>;
    const ring = (row: React.ReactElement<ElementProps>) =>
      (React.Children.toArray(row.props.children) as React.ReactElement<{ controller?: unknown }>[])
        .find((child) => child.props.controller !== undefined)?.props.controller;
    expect(ring(first)).toBeDefined();
    expect(ring(again)).toBe(ring(first));
  });

  it('notifies position listeners only when the position changes', () => {
    const source = createLyricsPositionSource(1);
    const listener = vi.fn();
    const unsubscribe = source.subscribe(listener);
    source.set(1);
    source.set(2);
    expect(listener).toHaveBeenCalledOnce();
    expect(source.get()).toBe(2);
    unsubscribe();
    source.set(3);
    expect(listener).toHaveBeenCalledOnce();
  });
});
