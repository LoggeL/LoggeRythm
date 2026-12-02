import { useCallback, useSyncExternalStore } from 'react';
import type { PlaybackSettings } from '../api/types';

/**
 * Client view of the account's private listening session (`private_session_until` in
 * GET/PATCH /api/me/settings). The server is the source of truth: it records no plays and hides
 * the account from friends activity while the session runs. This store only mirrors the expiry so
 * the device picker and the "Privat" markers can show it without their own fetch.
 */
export interface PrivateSessionSnapshot {
  /** False when the signed-in server predates private sessions (no field in its settings). */
  supported: boolean;
  /** Expiry as epoch milliseconds, `null` when off. May lie in the past until the next refresh. */
  untilMs: number | null;
}

const SIGNED_OUT: PrivateSessionSnapshot = { supported: false, untilMs: null };

let snapshot: PrivateSessionSnapshot = SIGNED_OUT;
const listeners = new Set<() => void>();

function publish(next: PrivateSessionSnapshot): void {
  if (next.supported === snapshot.supported && next.untilMs === snapshot.untilMs) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

export function getPrivateSessionSnapshot(): PrivateSessionSnapshot {
  return snapshot;
}

export function subscribePrivateSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Mirror the private session from freshly loaded or saved account settings. */
export function setPrivateSessionFromSettings(settings: PlaybackSettings): void {
  if (settings.private_session_until === undefined) {
    publish({ supported: false, untilMs: null });
    return;
  }
  if (settings.private_session_until === null) {
    publish({ supported: true, untilMs: null });
    return;
  }
  const untilMs = Date.parse(settings.private_session_until);
  if (Number.isNaN(untilMs)) {
    throw new Error(
      `private_session_until is not a date-time: ${settings.private_session_until}`,
    );
  }
  publish({ supported: true, untilMs });
}

/** Sign-out or account switch: the next account's state arrives with its settings. */
export function resetPrivateSession(): void {
  publish(SIGNED_OUT);
}

export function privateSessionRemainingMs(
  state: PrivateSessionSnapshot,
  nowMs: number,
): number | null {
  if (!state.supported || state.untilMs === null) return null;
  const remaining = state.untilMs - nowMs;
  return remaining > 0 ? remaining : null;
}

/** Whole hours and minutes left, rounded up to the minute so "0 min" never shows while on. */
export function splitRemaining(remainingMs: number): { hours: number; minutes: number } {
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  return { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 };
}

const TICK_MS = 15_000;

function readClock(): number {
  // Quantized so useSyncExternalStore sees a stable snapshot between ticks.
  return Math.floor(Date.now() / TICK_MS) * TICK_MS;
}

function subscribeClock(listener: () => void): () => void {
  const timer = setInterval(listener, TICK_MS);
  return () => clearInterval(timer);
}

function subscribeNothing(): () => void {
  return () => undefined;
}

/**
 * The live private session: remaining milliseconds while on (re-rendered every 15 s so the
 * remaining time and the automatic end after 6 hours show without a refetch), else `null`.
 */
export function usePrivateSession(): PrivateSessionSnapshot & { remainingMs: number | null } {
  const state = useSyncExternalStore(
    subscribePrivateSession,
    getPrivateSessionSnapshot,
    getPrivateSessionSnapshot,
  );
  const running = state.untilMs !== null;
  // The clock only ticks while a session runs; the mini player stays idle otherwise.
  const subscribe = useCallback(
    (listener: () => void) => (running ? subscribeClock(listener) : subscribeNothing()),
    [running],
  );
  const nowMs = useSyncExternalStore(subscribe, readClock, readClock);
  return { ...state, remainingMs: privateSessionRemainingMs(state, nowMs) };
}
