import { ApiError } from '../api/error';
import type {
  DiagnosticEventUpload,
  DiagnosticEventsUploadResult,
  DiagnosticKind,
  PlaybackSettings,
} from '../api/types';
import {
  allowsAnyDiagnostics,
  allowsDiagnosticKind,
  diagnosticsConsentFromSettings,
  type DiagnosticsConsent,
} from './diagnosticsConsent';

/*
 * Uploads the native diagnostics outbox (docs/CLIENT_DIAGNOSTICS.md, docs/CLIENT_DIAGNOSTICS_ANDROID.md).
 * Reads a batch, POSTs it with the cookie session, acknowledges it on 2xx and loops until the outbox
 * is empty. Nothing here is ever shown to listeners: every failure is console.error'd with its cause
 * and the events stay in the outbox for the next attempt.
 */

export const DIAGNOSTICS_UPLOAD_HEADLESS_TASK = 'LoggeRythmDiagnosticsUpload';
export const DIAGNOSTICS_UPLOAD_BATCH_SIZE = 200;

export type DiagnosticsUploadOutcome =
  | { kind: 'done'; batches: number; accepted: number; duplicates: number }
  /** No category is consented: nothing is read or sent. */
  | { kind: 'no-consent' }
  /** No session or 401: stop, keep the events until the next trigger. */
  | { kind: 'no-session' }
  /** Keep the events and try again later (WorkManager backs off). */
  | {
      kind: 'retry';
      reason: 'network' | 'rate-limited' | 'rejected' | 'deferred';
      retryAfterMs: number | null;
    };

export interface DiagnosticsUploaderDeps {
  getConsent(): Promise<DiagnosticsConsent>;
  setConsent(consent: DiagnosticsConsent): Promise<DiagnosticsConsent>;
  readBatch(maxEvents: number): Promise<{ token: string | null; events: unknown[] }>;
  acknowledge(token: string): Promise<number>;
  upload(events: DiagnosticEventUpload[]): Promise<DiagnosticEventsUploadResult>;
  fetchSettings(): Promise<PlaybackSettings>;
  /** The server's settings after a 403, so cached UI state can follow them. */
  onServerSettings(settings: PlaybackSettings): void;
  /**
   * The signed-in session as a check that stays true while it is current (false after sign-out or
   * an account switch), or null without a session.
   */
  captureSession(): Promise<(() => boolean) | null>;
  now(): number;
  error(message: string, ...details: unknown[]): void;
}

export interface DiagnosticsUploader {
  /** Runs one upload pass; concurrent calls share the running pass plus at most one follow-up. */
  upload(): Promise<DiagnosticsUploadOutcome>;
  /**
   * Runs [operation] with the uploader held: it waits for the running pass to settle, and no pass
   * starts until [operation] has settled (calls made meanwhile run afterwards). "Diagnosedaten
   * löschen" uses it so that no batch read before the local clear is POSTed after the DELETE.
   */
  runExclusive<T>(operation: () => Promise<T>): Promise<T>;
}

const KINDS: readonly DiagnosticKind[] = ['smart', 'dj', 'mixer', 'background', 'alarm'];
const EVENT_KEYS = [
  'event_id',
  'created_at_ms',
  'kind',
  'code',
  'detail',
  'from_track_id',
  'to_track_id',
  'app_version',
  'device_model',
  'android_sdk',
] as const;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const CODE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DETAIL_KEY = /^[a-z][a-z0-9_]{0,39}$/;

function fail(path: string, message: string): never {
  throw new Error(`Native diagnostics outbox returned an invalid event: ${path} ${message}`);
}

function boundedString(value: unknown, path: string, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    fail(path, `must be a string of ${min}..${max} characters`);
  }
  return value;
}

function nullableTrackId(value: unknown, path: string): string | null {
  if (value === null) return null;
  return boundedString(value, path, 1, 64);
}

function integerIn(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(path, `must be an integer in ${min}..${max}`);
  }
  return value;
}

/** Validates one native event against the server's strict upload schema (a third guard). */
export function decodeNativeDiagnosticEvent(value: unknown, path: string): DiagnosticEventUpload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'must be an object');
  const source = value as Record<string, unknown>;
  const extra = Object.keys(source).filter((key) => !(EVENT_KEYS as readonly string[]).includes(key));
  if (extra.length > 0) fail(path, `has unknown fields ${extra.join(', ')}`);
  for (const key of EVENT_KEYS) {
    if (!(key in source)) fail(`${path}.${key}`, 'is missing');
  }
  const eventId = boundedString(source.event_id, `${path}.event_id`, 36, 36);
  if (!UUID.test(eventId)) fail(`${path}.event_id`, 'must be a UUID');
  const kind = source.kind;
  if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) {
    fail(`${path}.kind`, `must be one of ${KINDS.join(', ')}`);
  }
  const code = boundedString(source.code, `${path}.code`, 1, 80);
  if (!CODE.test(code)) fail(`${path}.code`, 'must be kebab-case');
  const rawDetail = source.detail;
  if (typeof rawDetail !== 'object' || rawDetail === null || Array.isArray(rawDetail)) {
    fail(`${path}.detail`, 'must be an object');
  }
  const detailEntries = Object.entries(rawDetail as Record<string, unknown>);
  if (detailEntries.length > 32) fail(`${path}.detail`, `has ${detailEntries.length} keys; at most 32`);
  const detail: Record<string, boolean | number | string> = {};
  for (const [key, item] of detailEntries) {
    if (!DETAIL_KEY.test(key)) fail(`${path}.detail.${key}`, 'is not a snake_case key');
    if (typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) {
      detail[key] = item;
    } else if (typeof item === 'string' && item.length <= 200) {
      detail[key] = item;
    } else {
      fail(`${path}.detail.${key}`, 'must be a finite number, a boolean or a string of at most 200 characters');
    }
  }
  return {
    event_id: eventId,
    created_at_ms: integerIn(source.created_at_ms, `${path}.created_at_ms`, 1_000_000_000_000, 4_102_444_800_000),
    kind: kind as DiagnosticKind,
    code,
    detail,
    from_track_id: nullableTrackId(source.from_track_id, `${path}.from_track_id`),
    to_track_id: nullableTrackId(source.to_track_id, `${path}.to_track_id`),
    app_version: boundedString(source.app_version, `${path}.app_version`, 1, 64),
    device_model: boundedString(source.device_model, `${path}.device_model`, 1, 120),
    android_sdk: integerIn(source.android_sdk, `${path}.android_sdk`, 1, 1000),
  };
}

/**
 * Second guard behind the native consent filter: an event of a category the consent does not
 * allow, or with track ids without the track opt-in, is never sent; native returning one is a bug.
 */
export function assertConsented(events: DiagnosticEventUpload[], consent: DiagnosticsConsent): void {
  events.forEach((event, index) => {
    if (!allowsDiagnosticKind(consent, event.kind)) {
      throw new Error(
        `Native diagnostics outbox returned event ${index} (${event.kind}/${event.code}) although its consent is off`,
      );
    }
    if (!consent.includeTracks && (event.from_track_id !== null || event.to_track_id !== null)) {
      throw new Error(
        `Native diagnostics outbox returned track ids in event ${index} (${event.kind}/${event.code}) without the track opt-in`,
      );
    }
  });
}

export function createDiagnosticsUploader(deps: DiagnosticsUploaderDeps): DiagnosticsUploader {
  /** Retry-After of the last 429: no request before this time. */
  let notBeforeMs = 0;
  let running: Promise<DiagnosticsUploadOutcome> | null = null;
  let followUp: Promise<DiagnosticsUploadOutcome> | null = null;

  async function pass(): Promise<DiagnosticsUploadOutcome> {
    const now = deps.now();
    if (now < notBeforeMs) {
      return { kind: 'retry', reason: 'deferred', retryAfterMs: notBeforeMs - now };
    }
    let consent = await deps.getConsent();
    if (!allowsAnyDiagnostics(consent)) return { kind: 'no-consent' };
    const sessionIsCurrent = await deps.captureSession();
    if (sessionIsCurrent === null) {
      deps.error('[LoggeRythm] Diagnostics upload skipped: no signed-in session; events stay in the outbox');
      return { kind: 'no-session' };
    }
    const accountLeft = (): DiagnosticsUploadOutcome => {
      deps.error(
        '[LoggeRythm] Diagnostics upload stopped: the account signed out or changed during the pass; '
          + 'nothing of it is applied to the next account',
      );
      return { kind: 'no-session' };
    };
    let consentRefreshed = false;
    let batches = 0;
    let accepted = 0;
    let duplicates = 0;
    for (;;) {
      if (!sessionIsCurrent()) return accountLeft();
      const batch = await deps.readBatch(DIAGNOSTICS_UPLOAD_BATCH_SIZE);
      if (!Array.isArray(batch.events)) {
        throw new Error('Native diagnostics outbox returned a batch without an events array');
      }
      if (batch.events.length === 0) {
        if (batch.token !== null) throw new Error('Native diagnostics outbox returned a token for an empty batch');
        return { kind: 'done', batches, accepted, duplicates };
      }
      if (typeof batch.token !== 'string' || batch.token.length === 0) {
        throw new Error('Native diagnostics outbox returned events without an acknowledgement token');
      }
      const events = batch.events.map((event, index) => decodeNativeDiagnosticEvent(event, `events[${index}]`));
      assertConsented(events, consent);
      let result: DiagnosticEventsUploadResult;
      try {
        result = await deps.upload(events);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.status === 0) {
          deps.error('[LoggeRythm] Diagnostics upload failed on the network; events stay for the next attempt:', error.message);
          return { kind: 'retry', reason: 'network', retryAfterMs: null };
        }
        if (error.status === 401) {
          deps.error('[LoggeRythm] Diagnostics upload refused (401, no valid session); events stay in the outbox');
          return { kind: 'no-session' };
        }
        if (error.status === 403) {
          if (consentRefreshed) {
            throw new Error(
              `Diagnostics upload refused again (403) after the consent was refreshed from the server: ${error.body}`,
            );
          }
          deps.error(
            '[LoggeRythm] Diagnostics upload refused (403, consent mismatch); refreshing consent from the server:',
            error.body,
          );
          const settings = await deps.fetchSettings();
          // the answer may belong to an account that has signed out meanwhile: never push it
          if (!sessionIsCurrent()) return accountLeft();
          deps.onServerSettings(settings);
          // pushing the server's consent purges what it no longer allows; nothing is acknowledged
          consent = await deps.setConsent(diagnosticsConsentFromSettings(settings));
          consentRefreshed = true;
          if (!allowsAnyDiagnostics(consent)) return { kind: 'no-consent' };
          continue;
        }
        if (error.status === 429) {
          if (error.retryAfterSeconds === null) {
            deps.error('[LoggeRythm] Diagnostics upload rate-limited (429) without Retry-After; backing off:', error.body);
            return { kind: 'retry', reason: 'rate-limited', retryAfterMs: null };
          }
          const retryAfterMs = error.retryAfterSeconds * 1000;
          notBeforeMs = deps.now() + retryAfterMs;
          deps.error(
            `[LoggeRythm] Diagnostics upload rate-limited (429); next attempt in ${error.retryAfterSeconds} s`,
          );
          return { kind: 'retry', reason: 'rate-limited', retryAfterMs };
        }
        if (error.status === 422) {
          // the outbox is written against the server schema: a 422 is a client bug
          deps.error('[LoggeRythm] Diagnostics upload rejected as invalid (422, client bug); events stay:', error.body);
          return { kind: 'retry', reason: 'rejected', retryAfterMs: null };
        }
        throw error;
      }
      await deps.acknowledge(batch.token);
      batches += 1;
      accepted += result.accepted;
      duplicates += result.duplicates;
    }
  }

  /** Set while runExclusive holds the uploader; resolves (never rejects) when it lets go. */
  let exclusive: Promise<void> | null = null;

  function start(): Promise<DiagnosticsUploadOutcome> {
    const current = pass().finally(() => {
      if (running === current) running = null;
    });
    running = current;
    return current;
  }

  function upload(): Promise<DiagnosticsUploadOutcome> {
    if (exclusive !== null) return exclusive.then(upload);
    if (running === null) return start();
    // events recorded during the running pass may come after its last read: run once more
    if (followUp === null) {
      const next = running
        .catch(() => undefined)
        .then(() => {
          followUp = null;
          // upload(), not start(): a runExclusive that began meanwhile goes first
          return upload();
        });
      followUp = next;
    }
    return followUp;
  }

  async function runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    while (exclusive !== null) await exclusive;
    let release!: () => void;
    exclusive = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const current = running;
      if (current !== null) {
        await current.then(
          () => undefined,
          (cause: unknown) => {
            // its own caller reports it too; here it only must not cancel the exclusive operation
            deps.error('[LoggeRythm] The diagnostics upload pass that was running before an exclusive operation failed:', cause);
          },
        );
      }
      return await operation();
    } finally {
      exclusive = null;
      release();
    }
  }

  return { upload, runExclusive };
}
