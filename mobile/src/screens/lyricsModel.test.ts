import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/error';
import type { LyricsLine, LyricsResponse, LyricsTranslationResponse } from '../api/types';
import {
  activeLyricIndex,
  canSelectAi,
  lyricLineKey,
  lyricsFollowTarget,
  lyricsSourceKind,
  needsWordTimings,
  resolveLyricsTranslation,
  resolveLyricsVisualState,
} from './lyricsModel';

const lines: LyricsLine[] = [
  { t: 10, text: 'First' },
  { t: 20, text: 'Second' },
  { t: 30, text: 'Third' },
];

const response = (overrides: Partial<LyricsResponse> = {}): LyricsResponse => ({
  lines,
  synced: true,
  source: 'lrclib',
  ai_generated: false,
  ...overrides,
});

describe('lyrics timing model', () => {
  it('only offers a manual AI choice for instrumentals, never an automatic word lookup', () => {
    const flagged = response({ lines: [], instrumental: true, synced: false });
    expect(canSelectAi(flagged, '42')).toBe(true);
    expect(needsWordTimings(flagged)).toBe(false);
    expect(canSelectAi(flagged, 'local-voice')).toBe(false);
    expect(canSelectAi(response({ lines: [] }), '42')).toBe(false);
    expect(canSelectAi(response(), '42')).toBe(true);
    expect(canSelectAi(response({ ai_generated: true }), '42')).toBe(false);
    expect(canSelectAi(undefined, '42')).toBe(false);
  });

  it('matches the web 150 ms lead at every active-line boundary', () => {
    expect(activeLyricIndex(lines, 9.84)).toBe(-1);
    expect(activeLyricIndex(lines, 9.85)).toBe(0);
    expect(activeLyricIndex(lines, 10)).toBe(0);
    expect(activeLyricIndex(lines, 19.84)).toBe(0);
    expect(activeLyricIndex(lines, 19.85)).toBe(1);
    expect(activeLyricIndex(lines, 35)).toBe(2);
  });

  it('lets a line take over with its first heard word, at most one second early', () => {
    const word = (t: number) => [{ t, end: t + 0.4, text: 'Second' }];
    const early: LyricsLine[] = [lines[0], { ...lines[1], words: word(19.5) }];
    expect(activeLyricIndex(early, 19.3)).toBe(0);
    expect(activeLyricIndex(early, 19.35)).toBe(1);
    const farEarly: LyricsLine[] = [lines[0], { ...lines[1], words: word(15) }];
    expect(activeLyricIndex(farEarly, 18.8)).toBe(0);
    expect(activeLyricIndex(farEarly, 18.85)).toBe(1);
    const late: LyricsLine[] = [lines[0], { ...lines[1], words: word(21) }];
    expect(activeLyricIndex(late, 19.85)).toBe(1);
  });

  it('asks for word times only for timed provider text that was not checked yet', () => {
    expect(needsWordTimings(response())).toBe(true);
    expect(needsWordTimings(undefined)).toBe(false);
    expect(needsWordTimings(response({ synced: false }))).toBe(false);
    expect(needsWordTimings(response({ instrumental: true }))).toBe(false);
    expect(needsWordTimings(response({ ai_generated: true }))).toBe(false);
    expect(needsWordTimings(response({ lines: [] }))).toBe(false);
    expect(needsWordTimings(response({ lines: null }))).toBe(false);
    expect(
      needsWordTimings(response({ word_alignment: { aligned_lines: 0, text_lines: 3 } })),
    ).toBe(false);
  });

  it('fails closed for invalid player positions and handles empty lines', () => {
    expect(activeLyricIndex(lines, -1)).toBe(-1);
    expect(activeLyricIndex(lines, Number.NaN)).toBe(-1);
    expect(activeLyricIndex(lines, Number.POSITIVE_INFINITY)).toBe(-1);
    expect(activeLyricIndex([], 100)).toBe(-1);
  });

  it('positions a replacement track without animation, then follows smoothly', () => {
    expect(
      lyricsFollowTarget(
        { trackId: 'old-track', activeIndex: 2 },
        { trackId: 'new-track', activeIndex: 2 },
      ),
    ).toEqual({ index: 2, animated: false });
    expect(
      lyricsFollowTarget(
        { trackId: 'new-track', activeIndex: 2 },
        { trackId: 'new-track', activeIndex: 3 },
      ),
    ).toEqual({ index: 3, animated: true });
    expect(
      lyricsFollowTarget(
        { trackId: 'new-track', activeIndex: 3 },
        { trackId: 'new-track', activeIndex: 3 },
      ),
    ).toBeNull();
    expect(
      lyricsFollowTarget(
        { trackId: 'old-track', activeIndex: 3 },
        { trackId: 'new-track', activeIndex: -1 },
      ),
    ).toBeNull();
  });
});

describe('lyrics query presentation model', () => {
  it('separates initial loading, hard error, empty, and content', () => {
    expect(resolveLyricsVisualState({
      data: undefined, error: null, isPending: true, isFetching: true,
      isStale: true, fetchStatus: 'fetching',
    })).toEqual({ body: 'loading', notice: null });
    expect(resolveLyricsVisualState({
      data: undefined, error: new Error('server'), isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'idle',
    })).toEqual({ body: 'hard-error', notice: null });
    expect(resolveLyricsVisualState({
      data: response({ lines: null }), error: null, isPending: false, isFetching: false,
      isStale: false, fetchStatus: 'idle',
    })).toEqual({ body: 'empty', notice: null });
    expect(resolveLyricsVisualState({
      data: response(), error: null, isPending: false, isFetching: false,
      isStale: false, fetchStatus: 'idle',
    })).toEqual({ body: 'content', notice: null });
  });

  it('distinguishes offline from a server failure before and after cache hydration', () => {
    expect(resolveLyricsVisualState({
      data: undefined, error: { status: 0 }, isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'idle',
    })).toEqual({ body: 'offline', notice: null });
    expect(resolveLyricsVisualState({
      data: undefined, error: null, isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'paused',
    })).toEqual({ body: 'offline', notice: null });
    expect(resolveLyricsVisualState({
      data: response(), error: null, isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'paused',
    })).toEqual({ body: 'content', notice: 'cached-offline' });
  });

  it('keeps last-good content and known-empty results during refresh/error', () => {
    expect(resolveLyricsVisualState({
      data: response(), error: null, isPending: false, isFetching: true,
      isStale: true, fetchStatus: 'fetching',
    })).toEqual({ body: 'content', notice: 'refreshing' });
    expect(resolveLyricsVisualState({
      data: response(), error: new Error('refresh failed'), isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'idle',
    })).toEqual({ body: 'content', notice: 'cached-refresh-error' });
    expect(resolveLyricsVisualState({
      data: response({ lines: [] }), error: new Error('refresh failed'), isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'idle',
    })).toEqual({ body: 'empty', notice: 'cached-refresh-error' });
  });

  it('labels last-good non-refreshing lyrics as stale', () => {
    expect(resolveLyricsVisualState({
      data: response(), error: null, isPending: false, isFetching: false,
      isStale: true, fetchStatus: 'idle',
    })).toEqual({ body: 'content', notice: 'stale' });
  });

  it('maps provider identifiers without exposing arbitrary backend text', () => {
    expect(lyricsSourceKind(' lrclib ')).toBe('lrclib');
    expect(lyricsSourceKind('groq-word-v1')).toBe('loggerythm-ai');
    expect(lyricsSourceKind('groq-word-v2')).toBe('loggerythm-ai');
    expect(lyricsSourceKind('groq')).toBe('loggerythm-ai');
    expect(lyricsSourceKind('karaoke-cohere2-q8-v1-vocal')).toBe('loggerythm-ai');
    expect(lyricsSourceKind('karaoke-groq-vocal')).toBe('loggerythm-ai');
    expect(lyricsSourceKind('karaoke-ref-aligned')).toBe('lrclib');
    expect(lyricsSourceKind('lrclib-plain')).toBe('lrclib');
    expect(lyricsSourceKind('provider stack trace secret')).toBe('external');
    expect(lyricsSourceKind(null)).toBeNull();
    expect(lyricLineKey(lines[0], 4)).toBe('10:4');
  });
});

describe('lyrics translation model', () => {
  const translation = (
    overrides: Partial<LyricsTranslationResponse> = {},
  ): LyricsTranslationResponse => ({
    deezer_id: '12',
    language: 'de',
    variant: 'default',
    source_language: 'en',
    already_in_target: false,
    lines: lines.map((line) => ({ ...line, translation: `${line.text} (de)` })),
    model: 'openai/gpt-oss-120b',
    cached: true,
    ...overrides,
  });
  const base = { enabled: true, lines, data: undefined, error: null, isFetching: false };

  it('aligns translations to the displayed lines only when every line matches', () => {
    expect(resolveLyricsTranslation({ ...base, data: translation() })).toEqual({
      status: 'ready',
      translations: ['First (de)', 'Second (de)', 'Third (de)'],
    });
    const shifted = translation({
      lines: lines.map((line) => ({ ...line, t: line.t + 1, translation: 'x' })),
    });
    expect(resolveLyricsTranslation({ ...base, data: shifted }).status).toBe('mismatch');
    const shorter = translation({ lines: [{ t: 10, text: 'First', translation: 'Erste' }] });
    expect(resolveLyricsTranslation({ ...base, data: shorter }).status).toBe('mismatch');
  });

  it('reports off, loading, already-in-language, unavailable and failed states', () => {
    expect(resolveLyricsTranslation({ ...base, enabled: false }).status).toBe('off');
    expect(resolveLyricsTranslation({ ...base, isFetching: true }).status).toBe('loading');
    expect(
      resolveLyricsTranslation({
        ...base,
        data: translation({ already_in_target: true, lines: null, source_language: 'de' }),
      }).status,
    ).toBe('already-in-language');
    expect(
      resolveLyricsTranslation({ ...base, error: new ApiError(503, '', 'not configured') }).status,
    ).toBe('unavailable');
    expect(
      resolveLyricsTranslation({ ...base, error: new ApiError(500, '', 'groq failed') }).status,
    ).toBe('failed');
  });
});
