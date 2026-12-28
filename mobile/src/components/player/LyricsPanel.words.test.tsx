import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricsResponse, Track } from '../../api/types';
import { posterStrings } from '../../localization/posterStrings';
import { wave2Strings } from '../../localization/wave2Strings';
import { posterTheme } from '../../screens/posterModel';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import LyricsPanel from './LyricsPanel';
import { PosterStage } from './poster/PosterStage';

/**
 * Wiring of the word timing: when the panel asks for it, which lyrics it then
 * shows, and what it says about a failure. Hooks are stubbed (no renderer).
 */
const mocks = vi.hoisted(() => ({
  queries: new Map<string, Record<string, unknown>>(),
  enabled: new Map<string, boolean | ((q: { state: { status: string } }) => boolean) | undefined>(),
  connectivity: 'online' as 'online' | 'offline',
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useState: <T,>(initial: T | (() => T)) => [
      typeof initial === 'function' ? (initial as () => T)() : initial,
      vi.fn(),
    ],
    useRef: <T,>(initial: T) => ({ current: initial }),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useMemo: <T,>(factory: () => T) => factory(),
    useEffect: vi.fn(),
    useLayoutEffect: vi.fn(),
    useSyncExternalStore: <T,>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
  };
});
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./poster/PosterButton', () => ({ PosterButton: 'PosterButton' }));
vi.mock('./poster/PosterType', () => ({ PosterType: 'PosterType', POSTER_FONT: {} }));
vi.mock('./poster/posterHooks', () => ({ useSmoothPosition: () => 12.8 }));
vi.mock('../../connect/effectivePlaybackState', () => ({
  useEffectiveProgress: () => ({ position: 12.8 }),
}));
vi.mock('../../connectivity/store', () => ({
  getConnectivitySnapshot: () => ({ status: mocks.connectivity }),
  subscribeConnectivity: vi.fn(),
}));
vi.mock('../../hooks/useReducedMotion', () => ({ useReducedMotion: () => false }));
vi.mock('../../hooks/useBackHandler', () => ({ useBackHandler: vi.fn() }));
vi.mock('../../hooks/useHaptics', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../../data', () => ({
  musicQueries: {
    lyrics: (_artist: string, _title: string, _id: string, variant: string) => ({
      queryKey: [variant],
    }),
    lyricsTranslation: () => ({ queryKey: ['translation'] }),
  },
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey: string[]; enabled?: boolean | ((q: { state: { status: string } }) => boolean) }) => {
    const key = options.queryKey[0];
    mocks.enabled.set(key, options.enabled);
    return mocks.queries.get(key) ?? query(undefined);
  },
}));

function query(data: LyricsResponse | undefined, overrides: Record<string, unknown> = {}) {
  return {
    data,
    error: null,
    isPending: data === undefined,
    isFetching: false,
    isStale: false,
    fetchStatus: 'idle',
    refetch: vi.fn(),
    ...overrides,
  };
}

const provider: LyricsResponse = {
  lines: [{ t: 12.5, text: 'Signal' }],
  synced: true,
  source: 'lrclib',
  ai_generated: false,
};

const timed: LyricsResponse = {
  ...provider,
  lines: [{ t: 12.5, text: 'Signal', words: [{ t: 12.6, end: 13, text: 'Signal' }] }],
  word_alignment: { aligned_lines: 1, text_lines: 1 },
};

const track = { id: '3135556', title: 'Get Lucky', artist: 'Daft Punk', duration_sec: 248 } as Track;

/** Props the panel hands to its view: call the exported component, then its memoized core. */
function shown(shownTrack: Track = track): Record<string, unknown> {
  const outer = LyricsPanel({
    track: shownTrack,
    position: 0,
    onSeek: vi.fn(),
  }) as React.ReactElement<object>;
  const core = outer.type as unknown as {
    type: (props: object) => React.ReactElement<Record<string, unknown>>;
  };
  return core.type(outer.props).props;
}

describe('LyricsPanel word timing', () => {
  beforeEach(() => {
    mocks.queries.clear();
    mocks.enabled.clear();
    mocks.connectivity = 'online';
    mocks.queries.set('default', query(provider));
  });

  function poster() {
    const theme = posterTheme({ paper: [240, 160, 75], ink: [28, 18, 8] }, false);
    return PosterStage({ track, displayTrack: track, playing: true, theme });
  }

  it('shows the local job between polls on TV and retries a cold failure', () => {
    const cold = query({
      lines: null, synced: false, source: null, ai_generated: false,
      transcription: { state: 'queued', position: 3 },
    });
    mocks.queries.set('default', cold);
    expect(textContent(byTestId(poster(), 'poster-note'))).toContain(wave2Strings.lyrics.queued(3));
    const failed = query({
      ...cold.data!, transcription: { state: 'failed', message: 'Test' },
    });
    mocks.queries.set('default', failed);
    const view = poster();
    expect(textContent(byTestId(view, 'poster-note'))).toContain(posterStrings.lyricsFailed);
    (byTestId(view, 'poster-lyrics-retry').props.onPress as () => void)();
    expect(failed.refetch).toHaveBeenCalledOnce();
  });

  it('keeps the poster words and retries just their timing when the job failed', () => {
    const previous = query({
      ...timed, transcription: { state: 'processing', stage: 'transcribing' },
    });
    mocks.queries.set('words', previous);
    const waiting = poster();
    expect(byTestId(waiting, 'poster-line').props.words).toMatchObject([{ text: 'Signal' }]);
    expect(textContent(byTestId(waiting, 'poster-note'))).toContain(wave2Strings.lyrics.transcribing);
    mocks.queries.set('words', query({
      ...timed, transcription: { state: 'processing', stage: 'separating', stage_percent: 47 },
    }));
    expect(textContent(byTestId(poster(), 'poster-note'))).toContain(wave2Strings.lyrics.separated(47));
    const failed = query({ ...timed, transcription: { state: 'failed', message: 'Test' } });
    mocks.queries.set('words', failed);
    const view = poster();
    expect(textContent(byTestId(view, 'poster-note'))).toContain(posterStrings.wordsFailed);
    (byTestId(view, 'poster-lyrics-retry').props.onPress as () => void)();
    expect(failed.refetch).toHaveBeenCalledOnce();
    expect(mocks.queries.get('default')!.refetch).not.toHaveBeenCalled();
    mocks.connectivity = 'offline';
    const offline = poster();
    expect(queryByTestId(offline, 'poster-lyrics-retry')).toBeNull();
    expect(byTestId(offline, 'poster-line').props.words).toMatchObject([{ text: 'Signal' }]);
  });

  it('asks for word times and keeps the text on screen while they are computed', () => {
    mocks.queries.set('words', query(undefined, { isFetching: true }));
    const props = shown();
    expect(mocks.enabled.get('words')).toBe(true);
    expect(props.response).toBe(provider);
    expect(props.wordsPending).toBe(true);
    expect(props.wordsError).toBeNull();
  });

  it('keeps the existing words while a background replacement runs between polls', () => {
    const previous: LyricsResponse = {
      ...timed, source: 'groq-word-v4', ai_generated: true,
      transcription: { state: 'queued', position: 3 },
    };
    mocks.queries.set('default', query(previous));
    const props = shown();
    expect(props.response).toBe(previous);
    expect(props.recognition).toContain('3');
    expect(props.error).toBeNull();
    expect(props.onToggleVariant).toBeUndefined();
    mocks.queries.set('default', query({ ...previous, transcription: { state: 'failed', message: 'Test' } }));
    expect(shown().error).toMatchObject({ message: 'Test' });
  });

  it('pauses primary polls on phone and TV, keeps readable text, and resumes on reconnect', () => {
    const pending: LyricsResponse = {
      ...timed, source: 'groq-word-v4', ai_generated: true,
      transcription: { state: 'processing', stage: 'separating', stage_percent: 47 },
    };
    mocks.queries.set('default', query(pending));
    mocks.connectivity = 'offline';
    const phone = shown();
    expect(phone.response).toBe(pending);
    expect(phone.recognition).toBeNull();
    expect(mocks.enabled.get('ai')).toBe(false);
    expect(phone.onToggleTranslation).toBeUndefined();
    for (const render of [shown, poster]) {
      render();
      const enabled = mocks.enabled.get('default');
      if (typeof enabled !== 'function') throw new Error('Expected only the initial local lookup');
      expect(enabled({ state: { status: 'pending' } })).toBe(true);
      expect(enabled({ state: { status: 'success' } })).toBe(false);
      expect(enabled({ state: { status: 'error' } })).toBe(false);
    }
    mocks.queries.set('default', query({ ...pending, lines: null }));
    expect(shown().fetchStatus).toBe('paused');
    mocks.connectivity = 'online';
    expect(shown().recognition).toContain('47');
    expect(mocks.enabled.get('default')).toBe(true);
    poster();
    expect(mocks.enabled.get('default')).toBe(true);
  });

  it('shows the word-timed text once it has arrived', () => {
    mocks.queries.set('words', query(timed));
    const props = shown();
    expect(props.response).toBe(timed);
    expect(props.wordsPending).toBe(false);
  });

  it('reports a failure with its reason and retries only the word timing', () => {
    const words = query(undefined, { error: new Error('Groq is not configured') });
    mocks.queries.set('words', words);
    const props = shown();
    expect(props.response).toBe(provider);
    expect(props.wordsError).toBe('Groq is not configured');
    (props.onRetryWords as () => void)();
    expect(words.refetch).toHaveBeenCalledOnce();
  });

  it('does not ask while offline, for checked or untimed text, or for a non-Deezer track', () => {
    mocks.connectivity = 'offline';
    shown();
    expect(mocks.enabled.get('words')).toBe(false);

    mocks.connectivity = 'online';
    mocks.queries.set('default', query(timed));
    shown();
    expect(mocks.enabled.get('words')).toBe(false);

    mocks.queries.set('default', query({ ...provider, synced: false }));
    shown();
    expect(mocks.enabled.get('words')).toBe(false);

    mocks.queries.set('default', query(provider));
    shown({ ...track, id: 'local-file' });
    expect(mocks.enabled.get('words')).toBe(false);
  });
});
