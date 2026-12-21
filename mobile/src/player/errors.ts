import { useSyncExternalStore } from 'react';
import {
  BACKGROUND_FAILURE_CODES,
  boundedDiagnosticText,
  recordBackgroundNote,
} from '../diagnostics/backgroundFailure';
import { reasonCodeOf } from './reasonCode';
import type { PlaybackFailureCategory } from './recoveryPolicy';

/** Where a failure comes from, for errors that do not carry this on themselves. */
export interface PlayerErrorFacts {
  /** Native Media3 `PlaybackException.errorCode`. */
  errorCode?: number;
  errorName?: string;
  status?: number;
  nativeCode?: string;
  category?: PlaybackFailureCategory;
}

/** Explicitly marks already-localized recovery detail as safe for display. */
export class UserFacingPlayerError extends Error {
  override readonly name = 'UserFacingPlayerError';
  readonly facts: Readonly<PlayerErrorFacts>;

  constructor(message: string, { facts = {}, cause }: { facts?: PlayerErrorFacts; cause?: unknown } = {}) {
    super(message);
    this.facts = facts;
    if (cause !== undefined) this.cause = cause;
  }
}

export interface PlayerErrorReport {
  /** New per report, so an opened detail view never carries over to the next error. */
  readonly id: number;
  /** Short localized line naming what failed. */
  readonly headline: string;
  /**
   * Where it comes from: `P<errorCode>` (native playback), `HTTP <status>` or `NETWORK` (API),
   * a native reason code (rejected command), `REC-<CATEGORY>` (recovery) or the error class.
   */
  readonly code: string;
  /** The long localized text, or the rejected command. */
  readonly detail: string | null;
  readonly technical: string | null;
}

/** At most one diagnostics record per shown code and headline within this window. */
const SHOWN_ERROR_RECORD_INTERVAL_MS = 60_000;

let currentError: PlayerErrorReport | null = null;
let reportSequence = 0;
const listeners = new Set<() => void>();
const recordedAt = new Map<string, number>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function playerFailureMessage(context: string, error: unknown): string {
  return error instanceof UserFacingPlayerError && error.message.trim().length > 0
    ? `${context}: ${error.message}`
    : context;
}

type ErrorLink = Record<string, unknown>;

/** The error and whatever it wraps (`cause`, `TrackRadioError.reason`), outermost first. */
function errorChain(error: unknown): ErrorLink[] {
  const chain: ErrorLink[] = [];
  let current = error;
  while (typeof current === 'object' && current !== null && chain.length < 5) {
    const link = current as ErrorLink;
    chain.push(link);
    current = link.cause ?? link.reason;
  }
  return chain;
}

function describePlayerError(headline: string, error: unknown) {
  const chain = errorChain(error);
  const facts = chain.map((link): ErrorLink =>
    link instanceof UserFacingPlayerError ? { ...link.facts } : link);
  const first = <T>(pick: (fact: ErrorLink) => T | null): T | null => {
    for (const fact of facts) {
      const value = pick(fact);
      if (value !== null) return value;
    }
    return null;
  };

  const errorCode = first((fact) => (Number.isSafeInteger(fact.errorCode) ? (fact.errorCode as number) : null));
  const errorName = first((fact) =>
    typeof fact.errorName === 'string' && fact.errorName.length > 0 ? fact.errorName : null);
  const status = first((fact) =>
    Number.isInteger(fact.status) && (fact.status as number) >= 100 && (fact.status as number) <= 599
      ? (fact.status as number)
      : null);
  const nativeCode = first((fact) => reasonCodeOf(fact.nativeCode) ?? reasonCodeOf(fact.code));
  const category = first((fact) => (typeof fact.category === 'string' ? fact.category : null));
  const origin = error instanceof UserFacingPlayerError && error.cause !== undefined ? error.cause : error;
  const errorClass = origin instanceof Error ? origin.name : 'NonError';

  let code: string;
  if (errorCode !== null) code = `P${errorCode}`;
  else if (status !== null) code = `HTTP ${status}`;
  // ApiError status 0: the request never got an HTTP answer.
  else if (facts.some((fact) => fact.status === 0)) code = 'NETWORK';
  else if (nativeCode !== null) code = nativeCode;
  else if (category !== null) code = `REC-${category.toUpperCase()}`;
  else code = errorClass;

  const message = error instanceof UserFacingPlayerError ? error.message.trim() : '';
  const command = chain.find((link) => typeof link.operation === 'string' && reasonCodeOf(link.code) !== null);
  let detail: string | null = null;
  if (message.length > 0 && message !== headline) detail = message;
  else if (command !== undefined) detail = `${String(command.operation)}: ${String(command.code)}`;

  const technical = [errorName, status !== null && code !== `HTTP ${status}` ? `HTTP ${status}` : null]
    .filter((part): part is string => part !== null)
    .join(' · ');

  return { code, detail, technical: technical || null, errorClass, status, nativeCode };
}

/**
 * Durable record of what the listener saw. Only stable identifiers and the localized headline:
 * never `error.message`, URLs or tokens.
 */
function recordShownError(
  headline: string,
  { code, errorClass, status, nativeCode }: ReturnType<typeof describePlayerError>,
): void {
  const safeHeadline = headline.replace(/\S*:\/\/\S*/g, '').replace(/\s+/g, ' ').trim();
  const key = `${code}\n${safeHeadline}`;
  const now = Date.now();
  const last = recordedAt.get(key);
  // `now >= last`: a device clock set backwards must not mute the record.
  if (last !== undefined && now >= last && now - last < SHOWN_ERROR_RECORD_INTERVAL_MS) return;
  recordedAt.set(key, now);
  void recordBackgroundNote(BACKGROUND_FAILURE_CODES.playerErrorShown, {
    shown_code: boundedDiagnosticText(code),
    headline: boundedDiagnosticText(safeHeadline),
    error_class: boundedDiagnosticText(errorClass),
    ...(status !== null && { http_status: status }),
    ...(nativeCode !== null && { native_code: boundedDiagnosticText(nativeCode) }),
  });
}

export function reportPlayerError(headline: string, error: unknown): void {
  const described = describePlayerError(headline, error);
  reportSequence += 1;
  currentError = {
    id: reportSequence,
    headline,
    code: described.code,
    detail: described.detail,
    technical: described.technical,
  };
  // Do not place native/transport details in Logcat. Recovery detail reaches
  // this boundary only through the explicit localized marker above.
  console.error(`${playerFailureMessage(headline, error)} [${described.code}]`);
  emit();
  recordShownError(headline, described);
}

export function clearPlayerError(): void {
  if (currentError === null) return;
  currentError = null;
  emit();
}

export function usePlayerError(): PlayerErrorReport | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => currentError,
    () => currentError,
  );
}
