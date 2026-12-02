import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import type { DiagnosticEventUpload, PlaybackSettings } from '../api/types';
import { allowsDiagnosticKind, type DiagnosticsConsent } from './diagnosticsConsent';
import {
  createDiagnosticsUploader,
  decodeNativeDiagnosticEvent,
  DIAGNOSTICS_UPLOAD_BATCH_SIZE,
  type DiagnosticsUploaderDeps,
} from './diagnosticsUploader';

const ALL_ON: DiagnosticsConsent = { transitions: true, audioPerformance: true, includeTracks: true };

function event(n: number, overrides: Partial<DiagnosticEventUpload> = {}): DiagnosticEventUpload {
  return {
    event_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    created_at_ms: 1_790_000_000_000 + n,
    kind: 'mixer',
    code: 'mixer-underrun-burst',
    detail: { underrun_events: n, mixer_sample_rate: 48_000, stage: 'mix', clipped: false },
    from_track_id: null,
    to_track_id: null,
    app_version: '1.0.36 (136)',
    device_model: 'Test Phone',
    android_sdk: 35,
    ...overrides,
  };
}

function settings(privacy: PlaybackSettings['privacy']): PlaybackSettings {
  return { crossfade_enabled: false, crossfade_duration_sec: 0, ...(privacy ? { privacy } : {}) };
}

/** A fake native outbox: read hands out the oldest events with a fresh token, ack removes them. */
function harness(initial: DiagnosticEventUpload[], consent: DiagnosticsConsent = ALL_ON) {
  let outbox = [...initial];
  let tokenSeq = 0;
  let pending: { token: string; count: number } | null = null;
  let currentConsent = { ...consent };
  let clock = 1_000_000;
  /** Whether the session captured by the pass is still the signed-in one. */
  let sessionCurrent = true;
  const deps = {
    getConsent: vi.fn(async () => ({ ...currentConsent })),
    setConsent: vi.fn(async (next: DiagnosticsConsent) => {
      currentConsent = { ...next };
      outbox = outbox.filter((item) => allowsDiagnosticKind(next, item.kind));
      return { ...next };
    }),
    readBatch: vi.fn(async (max: number) => {
      const events = outbox.slice(0, max);
      if (events.length === 0) {
        pending = null;
        return { token: null, events: [] };
      }
      tokenSeq += 1;
      pending = { token: `token-${tokenSeq}`, count: events.length };
      return { token: pending.token, events: events as unknown[] };
    }),
    acknowledge: vi.fn(async (token: string) => {
      if (pending === null || pending.token !== token) throw new Error(`stale token ${token}`);
      const count = pending.count;
      outbox = outbox.slice(count);
      pending = null;
      return count;
    }),
    upload: vi.fn(async (events: DiagnosticEventUpload[]) => ({ accepted: events.length, duplicates: 0 })),
    fetchSettings: vi.fn(async () => settings(undefined)),
    onServerSettings: vi.fn(),
    captureSession: vi.fn(async (): Promise<(() => boolean) | null> => () => sessionCurrent),
    now: vi.fn(() => clock),
    error: vi.fn(),
  } satisfies DiagnosticsUploaderDeps;
  return {
    deps,
    uploader: createDiagnosticsUploader(deps),
    outbox: () => outbox,
    endSession: () => {
      sessionCurrent = false;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function apiError(status: number, body = '', retryAfterSeconds: number | null = null): ApiError {
  return new ApiError(status, body, `POST /api/diagnostics/events returned ${status}`, { retryAfterSeconds });
}

describe('diagnostics uploader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uploads in batches of 200, acknowledges each and loops until the outbox is empty', async () => {
    const events = Array.from({ length: 450 }, (_, n) => event(n + 1));
    const { deps, uploader, outbox } = harness(events);
    deps.upload.mockImplementationOnce(async (batch) => ({ accepted: batch.length - 3, duplicates: 3 }));

    await expect(uploader.upload()).resolves.toEqual({
      kind: 'done',
      batches: 3,
      accepted: 447,
      duplicates: 3,
    });
    expect(deps.readBatch).toHaveBeenCalledTimes(4);
    expect(deps.readBatch).toHaveBeenCalledWith(DIAGNOSTICS_UPLOAD_BATCH_SIZE);
    expect(deps.upload.mock.calls.map(([batch]) => batch.length)).toEqual([200, 200, 50]);
    expect(deps.acknowledge.mock.calls.map(([token]) => token)).toEqual(['token-1', 'token-2', 'token-3']);
    expect(deps.upload.mock.calls[0]?.[0][0]).toEqual(events[0]);
    expect(outbox()).toEqual([]);
    expect(deps.error).not.toHaveBeenCalled();
  });

  it('reads nothing and sends nothing without any consent', async () => {
    const { deps, uploader } = harness([event(1)], { transitions: false, audioPerformance: false, includeTracks: true });
    await expect(uploader.upload()).resolves.toEqual({ kind: 'no-consent' });
    expect(deps.readBatch).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it('keeps the events and stops without a session', async () => {
    const { deps, uploader, outbox } = harness([event(1)]);
    deps.captureSession.mockResolvedValueOnce(null);
    await expect(uploader.upload()).resolves.toEqual({ kind: 'no-session' });
    expect(deps.readBatch).not.toHaveBeenCalled();
    expect(outbox()).toHaveLength(1);
    expect(deps.error).toHaveBeenCalledOnce();
  });

  it('stops on 401 and keeps the batch', async () => {
    const { deps, uploader, outbox } = harness([event(1), event(2)]);
    deps.upload.mockRejectedValueOnce(apiError(401, '{"detail":"Not authenticated"}'));
    await expect(uploader.upload()).resolves.toEqual({ kind: 'no-session' });
    expect(deps.acknowledge).not.toHaveBeenCalled();
    expect(outbox()).toHaveLength(2);
    expect(String(deps.error.mock.calls[0]?.[0])).toContain('401');
  });

  it('on 403 refetches the settings, pushes the server consent (which purges) and does not acknowledge', async () => {
    const smart = event(1, { kind: 'smart', code: 'smart-align-no-match' });
    const mixer = event(2);
    const { deps, uploader, outbox } = harness([smart, mixer]);
    const serverSettings = settings({
      share_listening_activity: false,
      diagnostics_transitions: true,
      diagnostics_audio_performance: false,
      diagnostics_include_tracks: false,
    });
    deps.fetchSettings.mockResolvedValueOnce(serverSettings);
    deps.upload.mockRejectedValueOnce(
      apiError(403, '{"detail":"events[1]: privacy.diagnostics_audio_performance is off"}'),
    );

    await expect(uploader.upload()).resolves.toEqual({ kind: 'done', batches: 1, accepted: 1, duplicates: 0 });
    expect(deps.onServerSettings).toHaveBeenCalledWith(serverSettings);
    expect(deps.setConsent).toHaveBeenCalledWith({ transitions: true, audioPerformance: false, includeTracks: false });
    // the refused batch was never acknowledged; the purge removed the mixer event
    expect(deps.acknowledge.mock.calls.map(([token]) => token)).toEqual(['token-2']);
    expect(deps.upload.mock.calls[1]?.[0]).toEqual([smart]);
    expect(outbox()).toEqual([]);
    expect(deps.error.mock.calls[0]?.[1]).toContain('privacy.diagnostics_audio_performance');
  });

  it('after a 403 never pushes the consent of an account that signed out meanwhile', async () => {
    const { deps, uploader, outbox, endSession } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(403, 'consent'));
    deps.fetchSettings.mockImplementationOnce(async () => {
      endSession();
      return settings({
        share_listening_activity: false,
        diagnostics_transitions: true,
        diagnostics_audio_performance: true,
        diagnostics_include_tracks: true,
      });
    });
    await expect(uploader.upload()).resolves.toEqual({ kind: 'no-session' });
    expect(deps.setConsent).not.toHaveBeenCalled();
    expect(deps.onServerSettings).not.toHaveBeenCalled();
    expect(deps.acknowledge).not.toHaveBeenCalled();
    expect(outbox()).toHaveLength(1);
    expect(String(deps.error.mock.calls.at(-1)?.[0])).toContain('signed out or changed');
  });

  it('stops reading once the account changed during the pass', async () => {
    const many = Array.from({ length: DIAGNOSTICS_UPLOAD_BATCH_SIZE + 1 }, (_, i) => event(i + 1));
    const { deps, uploader, outbox, endSession } = harness(many);
    deps.acknowledge.mockImplementationOnce(async () => {
      endSession();
      return DIAGNOSTICS_UPLOAD_BATCH_SIZE;
    });
    await expect(uploader.upload()).resolves.toEqual({ kind: 'no-session' });
    expect(deps.readBatch).toHaveBeenCalledOnce();
    expect(deps.upload).toHaveBeenCalledOnce();
    expect(outbox()).toHaveLength(DIAGNOSTICS_UPLOAD_BATCH_SIZE + 1);
  });

  it('stops after a 403 when the server consent is all off (or the server has no privacy)', async () => {
    const { deps, uploader, outbox } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(403, 'consent'));
    await expect(uploader.upload()).resolves.toEqual({ kind: 'no-consent' });
    expect(deps.setConsent).toHaveBeenCalledWith({ transitions: false, audioPerformance: false, includeTracks: false });
    expect(outbox()).toEqual([]);
  });

  it('throws when the server refuses consent again after the refresh', async () => {
    const { deps, uploader } = harness([event(1)]);
    deps.fetchSettings.mockResolvedValue(
      settings({
        share_listening_activity: false,
        diagnostics_transitions: true,
        diagnostics_audio_performance: true,
        diagnostics_include_tracks: true,
      }),
    );
    deps.upload.mockRejectedValue(apiError(403, 'still refused'));
    await expect(uploader.upload()).rejects.toThrow(/403.*still refused/);
    expect(deps.acknowledge).not.toHaveBeenCalled();
  });

  it('honours Retry-After on 429: keeps the events and sends nothing before it passed', async () => {
    const { deps, uploader, outbox, advance } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(429, '{"detail":"rate limit"}', 120));

    await expect(uploader.upload()).resolves.toEqual({
      kind: 'retry',
      reason: 'rate-limited',
      retryAfterMs: 120_000,
    });
    expect(outbox()).toHaveLength(1);

    advance(60_000);
    await expect(uploader.upload()).resolves.toEqual({ kind: 'retry', reason: 'deferred', retryAfterMs: 60_000 });
    expect(deps.upload).toHaveBeenCalledOnce();

    advance(60_000);
    await expect(uploader.upload()).resolves.toMatchObject({ kind: 'done', batches: 1 });
    expect(outbox()).toEqual([]);
  });

  it('logs a 429 without Retry-After and leaves the backoff to WorkManager', async () => {
    const { deps, uploader } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(429, 'busy', null));
    await expect(uploader.upload()).resolves.toEqual({ kind: 'retry', reason: 'rate-limited', retryAfterMs: null });
    expect(String(deps.error.mock.calls[0]?.[0])).toContain('without Retry-After');
    await expect(uploader.upload()).resolves.toMatchObject({ kind: 'done' });
  });

  it('keeps the events on 422 and logs the full server detail as a client bug', async () => {
    const detail = '{"detail":[{"loc":["body","events",0,"detail"],"msg":"detail keys [\'sampleRate\'] do not match"}]}';
    const { deps, uploader, outbox } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(422, detail));
    await expect(uploader.upload()).resolves.toEqual({ kind: 'retry', reason: 'rejected', retryAfterMs: null });
    expect(deps.acknowledge).not.toHaveBeenCalled();
    expect(outbox()).toHaveLength(1);
    expect(deps.error).toHaveBeenCalledWith(expect.stringContaining('422'), detail);
  });

  it('keeps the events on network errors', async () => {
    const { deps, uploader, outbox } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(0, ''));
    await expect(uploader.upload()).resolves.toEqual({ kind: 'retry', reason: 'network', retryAfterMs: null });
    expect(outbox()).toHaveLength(1);
  });

  it('rethrows server errors and anything that is not an API error', async () => {
    const { deps, uploader, outbox } = harness([event(1)]);
    deps.upload.mockRejectedValueOnce(apiError(503, 'down'));
    await expect(uploader.upload()).rejects.toThrow(/503/);
    deps.upload.mockRejectedValueOnce(new TypeError('boom'));
    await expect(uploader.upload()).rejects.toThrow('boom');
    expect(outbox()).toHaveLength(1);
  });

  it('never sends a kind whose consent is off: native returning one throws', async () => {
    const { deps, uploader } = harness([event(1, { kind: 'dj', code: 'dj-join-in-too-late' })], {
      transitions: false,
      audioPerformance: true,
      includeTracks: false,
    });
    await expect(uploader.upload()).rejects.toThrow(/dj\/dj-join-in-too-late.*consent is off/);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it('never sends track ids without the track opt-in', async () => {
    const { deps, uploader } = harness([event(1, { from_track_id: '3135556' })], {
      transitions: true,
      audioPerformance: true,
      includeTracks: false,
    });
    await expect(uploader.upload()).rejects.toThrow(/track ids/);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it('rejects native events that do not match the server schema', async () => {
    const { deps, uploader } = harness([{ ...event(1), detail: { sampleRate: 48_000 } }]);
    await expect(uploader.upload()).rejects.toThrow(/events\[0\]\.detail\.sampleRate/);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it('shares a running pass and runs exactly one follow-up for calls during it', async () => {
    const { deps, uploader } = harness([event(1)]);
    let release!: () => void;
    deps.upload.mockImplementationOnce(
      (events) =>
        new Promise((resolve) => {
          release = () => resolve({ accepted: events.length, duplicates: 0 });
        }),
    );
    const first = uploader.upload();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledOnce());
    const second = uploader.upload();
    const third = uploader.upload();
    expect(second).toBe(third);
    release();
    await expect(first).resolves.toMatchObject({ kind: 'done', batches: 1 });
    await expect(second).resolves.toMatchObject({ kind: 'done', batches: 0 });
    expect(deps.getConsent).toHaveBeenCalledTimes(2);
  });

  it('an exclusive operation waits for the in-flight POST and holds off new passes', async () => {
    const { deps, uploader } = harness([event(1)]);
    const order: string[] = [];
    let release!: () => void;
    deps.upload.mockImplementationOnce(
      (events) =>
        new Promise((resolve) => {
          release = () => {
            order.push('post resolved');
            resolve({ accepted: events.length, duplicates: 0 });
          };
        }),
    );
    const running = uploader.upload();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledOnce());

    const operation = vi.fn(async () => {
      order.push('exclusive operation');
      return 'deleted';
    });
    const exclusive = uploader.runExclusive(operation);
    // a pass requested while the operation is pending runs only after it
    const later = uploader.upload();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(operation).not.toHaveBeenCalled();

    release();
    await expect(exclusive).resolves.toBe('deleted');
    await expect(running).resolves.toMatchObject({ kind: 'done', batches: 1 });
    await expect(later).resolves.toMatchObject({ kind: 'done', batches: 0 });
    expect(order).toEqual(['post resolved', 'exclusive operation']);
    // the later pass read only after the operation had finished
    expect(deps.readBatch.mock.invocationCallOrder.at(-1)).toBeGreaterThan(operation.mock.invocationCallOrder[0]!);
  });

  it('a follow-up queued before an exclusive operation does not run inside it', async () => {
    const { deps, uploader } = harness([event(1)]);
    let release!: () => void;
    deps.upload.mockImplementationOnce(
      (events) =>
        new Promise((resolve) => {
          release = () => resolve({ accepted: events.length, duplicates: 0 });
        }),
    );
    const first = uploader.upload();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledOnce());
    const followUp = uploader.upload();
    let operationDone!: () => void;
    const operation = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          operationDone = resolve;
        }),
    );
    const exclusive = uploader.runExclusive(operation);
    release();
    await first;
    await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
    const readsDuringOperation = deps.readBatch.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.readBatch.mock.calls.length).toBe(readsDuringOperation);
    operationDone();
    await exclusive;
    await expect(followUp).resolves.toMatchObject({ kind: 'done', batches: 0 });
  });

  it('an exclusive operation still runs when the pass it waited for failed, and the failure is logged', async () => {
    const { deps, uploader } = harness([event(1)]);
    let fail!: () => void;
    deps.upload.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error('socket reset'));
        }),
    );
    const running = uploader.upload();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledOnce());
    const exclusive = uploader.runExclusive(async () => 'ok');
    fail();
    await expect(running).rejects.toThrow('socket reset');
    await expect(exclusive).resolves.toBe('ok');
    expect(deps.error).toHaveBeenCalledWith(expect.stringContaining('exclusive operation failed'), expect.any(Error));
  });

  it('a failing exclusive operation rejects and releases the uploader', async () => {
    const { uploader } = harness([event(1)]);
    await expect(uploader.runExclusive(async () => {
      throw new Error('clear failed');
    })).rejects.toThrow('clear failed');
    await expect(uploader.upload()).resolves.toMatchObject({ kind: 'done', batches: 1 });
  });
});

describe('decodeNativeDiagnosticEvent', () => {
  it('accepts the server wire shape and rejects anything else with the field path', () => {
    expect(decodeNativeDiagnosticEvent(event(1), 'e')).toEqual(event(1));
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), extra: 1 }, 'e')).toThrow(/unknown fields extra/);
    const missing: Record<string, unknown> = { ...event(1) };
    delete missing.to_track_id;
    expect(() => decodeNativeDiagnosticEvent(missing, 'e')).toThrow(/e\.to_track_id is missing/);
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), event_id: 'e-1' }, 'e')).toThrow(/event_id/);
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), created_at_ms: 1_000 }, 'e')).toThrow(/created_at_ms/);
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), code: 'Bad Code' }, 'e')).toThrow(/code/);
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), android_sdk: '35' }, 'e')).toThrow(/android_sdk/);
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), detail: { note: null } }, 'e')).toThrow(/detail\.note/);
    expect(() =>
      decodeNativeDiagnosticEvent(
        { ...event(1), detail: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i])) },
        'e',
      ),
    ).toThrow(/33 keys/);
    expect(() => decodeNativeDiagnosticEvent({ ...event(1), kind: 'party' }, 'e')).toThrow(
      /e\.kind must be one of smart, dj, mixer, background, alarm/,
    );
  });

  it('decodes background and alarm events and gates both by the audio-performance opt-in', () => {
    for (const kind of ['background', 'alarm'] as const) {
      const wire = event(1, { kind, code: `${kind}-test-failure`, detail: { stage: 'test' } });
      expect(decodeNativeDiagnosticEvent(wire, 'e')).toEqual(wire);
      expect(allowsDiagnosticKind({ transitions: false, audioPerformance: true, includeTracks: false }, kind)).toBe(true);
      expect(allowsDiagnosticKind({ transitions: true, audioPerformance: false, includeTracks: true }, kind)).toBe(false);
    }
  });
});
