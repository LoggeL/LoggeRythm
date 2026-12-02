import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  decodeRenderedFrames,
  decodeSharedPosters,
  renderExhibitFrames,
  reportImageFailures,
  resetReportedImageFailuresForTest,
  sharePosters,
} from './nativeExhibition';

const native = vi.hoisted(() => ({
  recordBackgroundDiagnostic: vi.fn(() => Promise.resolve(null)),
  loadWrappedExhibitionNative: vi.fn(),
  releaseWrappedNative: vi.fn(),
  renderWrappedFramesNative: vi.fn(),
  shareWrappedPostersNative: vi.fn(),
}));

vi.mock('../player/nativeAudioCraft', () => native);

const options = { wall: 'pigment', werkschild: true, zahlen: true, name: true, abstrakt: false, locale: 'de', mode: 'story_live', format: 'story' } as const;

function frames(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    frames: ['file:///cache/wrapped/a/fries-x-1080x1920-h-2-0.jpg', 'file:///cache/wrapped/a/fries-x-1080x1920-h-2-1.jpg'],
    imageFailures: [],
    alt: 'Exponat 7: Fries',
    finalArt: 'file:///cache/wrapped/a/fries-art.png',
    finalText: 'file:///cache/wrapped/a/fries-text.png',
    ...overrides,
  });
}

beforeEach(() => {
  resetReportedImageFailuresForTest();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('decodeRenderedFrames', () => {
  it('accepts a well-formed answer', () => {
    const decoded = decodeRenderedFrames(frames());
    expect(decoded.frames).toHaveLength(2);
    expect(decoded.finalArt).toMatch(/art\.png$/);
  });

  it('fails loudly on every malformed shape', () => {
    expect(() => decodeRenderedFrames({})).toThrow(/JSON string/);
    expect(() => decodeRenderedFrames('nope')).toThrow(/not JSON/);
    expect(() => decodeRenderedFrames(frames({ frames: [] }))).toThrow(/frames/);
    expect(() => decodeRenderedFrames(frames({ frames: ['https://x/y.jpg'] }))).toThrow(/file:\/\//);
    expect(() => decodeRenderedFrames(frames({ finalText: null }))).toThrow(/together/);
    expect(() => decodeRenderedFrames(frames({ extra: 1 }))).toThrow(/unexpected keys/);
    expect(() => decodeRenderedFrames(frames({ imageFailures: [{ url: '', error: 'x' }] }))).toThrow(/url/);
  });
});

describe('decodeSharedPosters', () => {
  it('requires a positive count', () => {
    expect(decodeSharedPosters(JSON.stringify({ shared: 3, imageFailures: [] }))).toEqual({ shared: 3, imageFailures: [] });
    expect(() => decodeSharedPosters(JSON.stringify({ shared: 0, imageFailures: [] }))).toThrow(/shared/);
  });
});

describe('image failures', () => {
  it('records each failed URL once in the diagnostics outbox', async () => {
    const failure = { url: 'https://cdn.example/cover.jpg', error: 'HTTP 404' };
    reportImageFailures([failure, failure]);
    reportImageFailures([failure]);
    await Promise.resolve();
    await Promise.resolve();
    expect(native.recordBackgroundDiagnostic).toHaveBeenCalledTimes(1);
    expect(native.recordBackgroundDiagnostic).toHaveBeenCalledWith('wrapped-image-failed', {
      message: expect.stringContaining('HTTP 404 https://cdn.example/cover.jpg'),
    });
  });

  it('reports failures that come back with rendered frames', async () => {
    native.renderWrappedFramesNative.mockResolvedValue(frames({ imageFailures: [{ url: 'https://cdn.example/p.jpg', error: 'timeout' }] }));
    const result = await renderExhibitFrames({ snapshotId: 's', itemId: 'fries', width: 1080.4, height: 1920, frameCount: 2, options });
    expect(native.renderWrappedFramesNative).toHaveBeenCalledWith('s', 'fries', 1080, 1920, 2, JSON.stringify(options));
    expect(result.imageFailures).toHaveLength(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(native.recordBackgroundDiagnostic).toHaveBeenCalledOnce();
  });
});

describe('sharePosters', () => {
  it('refuses an empty selection before reaching native', async () => {
    await expect(sharePosters({ snapshotId: 's', posters: [], options, shareText: 't', chooserTitle: 'c' })).rejects.toThrow(/kein Exponat/);
    expect(native.shareWrappedPostersNative).not.toHaveBeenCalled();
  });

  it('passes poster requests as JSON and returns the shared count', async () => {
    native.shareWrappedPostersNative.mockResolvedValue(JSON.stringify({ shared: 2, imageFailures: [] }));
    const posters = [{ id: 'vernissage' }, { id: 'die_fuenf', step: 3 }];
    await expect(sharePosters({ snapshotId: 's', posters, options, shareText: 't', chooserTitle: 'c' })).resolves.toBe(2);
    expect(native.shareWrappedPostersNative).toHaveBeenCalledWith('s', JSON.stringify(posters), JSON.stringify(options), 't', 'c');
  });
});
