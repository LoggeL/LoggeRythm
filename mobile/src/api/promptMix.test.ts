import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodePromptMixResponse } from './decoders';
import { createPromptMix } from './endpoints';
import { ApiError } from './error';
import {
  apiErrorDetail,
  promptMixMutationKey,
  promptMixMutationOptions,
} from './promptMix';

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn() }));

vi.mock('./client', () => ({ apiRequest: mocks.apiRequest }));

function wireTrack(id: string) {
  return {
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    artist_id: '9',
    artists: [{ id: '9', name: 'Artist' }],
    album: 'Album',
    album_id: '7',
    cover: '',
    duration_sec: 200,
    preview_url: null,
    rank: 0,
    release_date: '',
  };
}

function wireMix(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Regen & Folk',
    prompt: 'Regenabend mit Indie-Folk',
    tracks: [wireTrack('1'), wireTrack('2')],
    requested: 4,
    matched: 3,
    unmatched: [{ artist: 'Nobody', title: 'Lost Song' }],
    ...overrides,
  };
}

describe('decodePromptMixResponse', () => {
  it('decodes a mix with tracks and unmatched pairs', () => {
    const mix = decodePromptMixResponse(wireMix());
    expect(mix.title).toBe('Regen & Folk');
    expect(mix.tracks.map((track) => track.id)).toEqual(['1', '2']);
    expect(mix.unmatched).toEqual([{ artist: 'Nobody', title: 'Lost Song' }]);
    expect(mix.requested).toBe(4);
    expect(mix.matched).toBe(3);
  });

  it('rejects counts that do not add up', () => {
    expect(() => decodePromptMixResponse(wireMix({ matched: 2 }))).toThrow(/must equal requested/);
    expect(() =>
      decodePromptMixResponse(wireMix({ requested: 1, matched: 1, unmatched: [], tracks: [wireTrack('1'), wireTrack('2')] })),
    ).toThrow(/exceed the 1 matched/);
  });

  it('rejects malformed fields with their path', () => {
    expect(() => decodePromptMixResponse(wireMix({ title: '  ' }))).toThrow('PromptMixResponse.title');
    expect(() => decodePromptMixResponse(wireMix({ unmatched: [{ artist: 'x' }] }))).toThrow(
      'PromptMixResponse.unmatched[0].title',
    );
    expect(() => decodePromptMixResponse(wireMix({ tracks: [{ id: 'not-a-number' }] }))).toThrow(
      /PromptMixResponse\.tracks\[0\]/,
    );
    expect(() => decodePromptMixResponse(wireMix({ requested: -1 }))).toThrow('PromptMixResponse.requested');
    expect(() => decodePromptMixResponse([])).toThrow('PromptMixResponse must be an object');
  });
});

describe('createPromptMix', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it('posts prompt and reroll with a cold-provider deadline and the strict decoder', async () => {
    await createPromptMix('Regenabend', true);
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/me/prompt-mix', {
      method: 'POST',
      body: { prompt: 'Regenabend', reroll: true },
      timeoutMs: 90_000,
      decode: decodePromptMixResponse,
    });
  });

  it('the mutation trims the prompt and refuses out-of-range prompts before any request', async () => {
    const options = promptMixMutationOptions('scope-1');
    expect(options.mutationKey).toEqual(promptMixMutationKey('scope-1'));
    await options.mutationFn({ prompt: '  90er Eurodance  ', reroll: false });
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      '/api/me/prompt-mix',
      expect.objectContaining({ body: { prompt: '90er Eurodance', reroll: false } }),
    );
    expect(() => options.mutationFn({ prompt: ' ab ', reroll: false })).toThrow(/3–200 characters/);
    expect(() => options.mutationFn({ prompt: 'x'.repeat(201), reroll: false })).toThrow(/got 201/);
    expect(mocks.apiRequest).toHaveBeenCalledTimes(1);
  });
});

describe('apiErrorDetail', () => {
  it('reads the server detail string and nothing else', () => {
    expect(apiErrorDetail(new ApiError(422, '{"detail":"Zu wenige passende Titel gefunden (8 von 35)"}', 'x')))
      .toBe('Zu wenige passende Titel gefunden (8 von 35)');
    expect(apiErrorDetail(new ApiError(422, '{"detail":[{"msg":"too short"}]}', 'x'))).toBeNull();
    expect(apiErrorDetail(new ApiError(500, '<html>oops</html>', 'x'))).toBeNull();
    expect(apiErrorDetail(new ApiError(500, '', 'x'))).toBeNull();
  });
});
