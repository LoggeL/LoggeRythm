import { ApiError } from '../api/error';
import type { GoogleMobileStartResponse, User } from '../api/types';
import { normalizeSignInApiBase } from '../config';
import { strings } from '../localization';
import type { AuthBrowserOutcome } from './authBrowser';
import {
  clearPendingGoogleOAuth,
  consumePendingGoogleOAuth,
  googleLinkErrorMessage,
  markGoogleCallbackHandled,
  parseGoogleCallbackUrl,
  savePendingGoogleOAuth,
  validateGoogleAuthUrl,
} from './googleOAuth';
import { presentError } from './presentationError';

/**
 * Linking Google to the signed-in account from the profile.
 *
 * The flow leaves the app for the browser and comes back on the same
 * `loggerythm://auth/google/callback` link as a Google sign-in, possibly into a
 * freshly started process. The stored pending state (purpose `link`) says the
 * callback is ours; its status lives here, outside any screen, so the callback
 * host and the account settings panel share it.
 */
export type GoogleLinkStatus =
  | { kind: 'idle' }
  /** Asking the server for the Google URL and opening the browser. */
  | { kind: 'starting' }
  /** The browser is open; waiting for the callback link. */
  | { kind: 'browser' }
  /** The callback arrived; the code is being exchanged. */
  | { kind: 'completing' }
  | { kind: 'linked' }
  | { kind: 'error'; message: string };

const IDLE: GoogleLinkStatus = Object.freeze({ kind: 'idle' });

let status: GoogleLinkStatus = IDLE;
/** Bumped by every reset, so a late result of an abandoned flow is dropped. */
let generation = 0;
const listeners = new Set<() => void>();

export function getGoogleLinkStatus(): GoogleLinkStatus {
  return status;
}

export function subscribeGoogleLinkStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(next: GoogleLinkStatus, expectedGeneration: number): void {
  if (expectedGeneration !== generation) return;
  status = next;
  listeners.forEach((listener) => listener());
}

/** Forget the shown result, e.g. when the signed-in account goes away. */
export function resetGoogleLinkStatus(): void {
  generation += 1;
  status = IDLE;
  listeners.forEach((listener) => listener());
}

/** Server copy of the two link conflicts (api/app/routers/auth.py `_LINK_ERROR_DETAIL`). */
const SERVER_CONFLICT_DETAILS: Readonly<Record<string, () => string>> = {
  'Dieses Google-Konto ist schon mit einem anderen Konto verknüpft.': () =>
    strings.auth.googleAccountInUse,
  'Dein Konto ist schon mit einem anderen Google-Konto verknüpft.': () =>
    strings.auth.googleAlreadyLinked,
};

function conflictMessage(error: ApiError): string {
  let detail: unknown;
  try {
    detail = (JSON.parse(error.body) as { detail?: unknown }).detail;
  } catch (cause) {
    console.error('[LoggeRythm] Google link conflict without a JSON body', cause, error.body);
    return strings.auth.googleLinkFailed;
  }
  if (typeof detail !== 'string' || detail.trim().length === 0) {
    console.error('[LoggeRythm] Google link conflict without a detail', error.body);
    return strings.auth.googleLinkFailed;
  }
  const known = SERVER_CONFLICT_DETAILS[detail.trim()];
  // An unknown conflict still names its cause: it is the server's own copy.
  return known === undefined ? detail.trim() : known();
}

function failureMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.status === 409) return conflictMessage(cause);
    if (cause.status === 400) return strings.auth.googleLinkExpired;
    if (cause.status === 503) return strings.auth.googleNotConfigured;
  }
  const presented = presentError(cause, strings.auth.googleLinkFailed);
  if (presented.kind === 'generic') console.error('[LoggeRythm] Google link failed', cause);
  return presented.message;
}

export interface GoogleLinkStartDeps {
  startGoogleLink: () => Promise<GoogleMobileStartResponse>;
  /** Origin of the signed-in session; the callback must come back to it. */
  sessionApiBase: () => string;
  openAuthSession: (url: string) => Promise<AuthBrowserOutcome>;
  /** Exchanges the callback code immediately when an in-app Auth Tab returns it directly. */
  completeGoogleLink: (code: string, handoffSecret: string) => Promise<User>;
  now?: () => number;
}

/** Start the link: store pending `link` state, then open Google in the auth browser. */
export async function startGoogleLinkFlow(deps: GoogleLinkStartDeps): Promise<void> {
  if (status.kind === 'starting' || status.kind === 'completing') return;
  const flow = generation;
  publish({ kind: 'starting' }, flow);
  try {
    const started = await deps.startGoogleLink();
    const authUrl = validateGoogleAuthUrl(started.auth_url);
    const now = deps.now ?? Date.now;
    await savePendingGoogleOAuth({
      version: 2,
      purpose: 'link',
      serverUrl: deps.sessionApiBase(),
      handoffSecret: started.handoff_secret,
      expiresAt: now() + started.expires_in_sec * 1000,
    });
    const outcome = await deps.openAuthSession(authUrl);
    if (outcome.type === 'cancel') {
      try {
        await clearPendingGoogleOAuth();
      } catch (cleanupCause) {
        console.error('[LoggeRythm] could not clear pending Google link state', cleanupCause);
      }
      publish({ kind: 'error', message: strings.auth.googleLinkCancelled }, flow);
      return;
    }
    if (outcome.type === 'success') {
      const handled = await handleGoogleLinkCallback(outcome.url, {
        completeGoogleLink: deps.completeGoogleLink,
        sessionApiBase: deps.sessionApiBase,
        now: deps.now,
      });
      if (handled === 'not-a-callback') {
        try {
          await clearPendingGoogleOAuth();
        } catch (cleanupCause) {
          console.error('[LoggeRythm] could not clear pending Google link state', cleanupCause);
        }
        console.error('[LoggeRythm] Auth browser returned an unexpected Google link callback URI');
        publish({ kind: 'error', message: strings.auth.googleLinkFailed }, flow);
      }
      return;
    }
    publish({ kind: 'browser' }, flow);
  } catch (cause) {
    const message = failureMessage(cause);
    try {
      await clearPendingGoogleOAuth();
    } catch (cleanupCause) {
      // The flow already failed visibly; the leftover state is single use and
      // expires, but the storage failure itself must not go unnoticed.
      console.error('[LoggeRythm] could not clear pending Google link state', cleanupCause);
    }
    publish({ kind: 'error', message }, flow);
  }
}

export interface GoogleLinkCallbackDeps {
  completeGoogleLink: (code: string, handoffSecret: string) => Promise<User>;
  sessionApiBase: () => string;
  now?: () => number;
}

/**
 * - `not-a-callback`: the URL is not the Google callback link.
 * - `not-linking`: no link is pending (a sign-in callback, or one already
 *   handled, e.g. the launch URL read again); left for its owner.
 * - `handled`: the callback belonged to a link; the status shows the result.
 */
export type GoogleLinkCallbackOutcome = 'not-a-callback' | 'not-linking' | 'handled';

let callbackQueue: Promise<unknown> = Promise.resolve();

async function applyLinkCallback(
  url: string,
  deps: GoogleLinkCallbackDeps,
): Promise<GoogleLinkCallbackOutcome> {
  const callback = parseGoogleCallbackUrl(url);
  if (callback === null) return 'not-a-callback';
  const flow = generation;
  let claim: Awaited<ReturnType<typeof consumePendingGoogleOAuth>>;
  try {
    claim = await consumePendingGoogleOAuth('link', (deps.now ?? Date.now)());
  } catch (cause) {
    console.error('[LoggeRythm] pending Google state is unreadable', cause);
    publish({ kind: 'error', message: strings.auth.googleLinkFailed }, flow);
    return 'handled';
  }
  if (claim.kind === 'none' || claim.kind === 'other-purpose') return 'not-linking';
  markGoogleCallbackHandled(url);
  if (claim.kind === 'expired') {
    publish({ kind: 'error', message: strings.auth.googleLinkExpired }, flow);
    return 'handled';
  }
  const sessionApiBase = normalizeSignInApiBase(deps.sessionApiBase());
  if (claim.pending.serverUrl !== sessionApiBase) {
    console.error(
      `[LoggeRythm] Google link was started on ${claim.pending.serverUrl}, `
        + `but the session belongs to ${sessionApiBase}`,
    );
    publish({ kind: 'error', message: strings.auth.googleLinkFailed }, flow);
    return 'handled';
  }
  if (callback.kind === 'error') {
    publish({ kind: 'error', message: googleLinkErrorMessage(callback.error) }, flow);
    return 'handled';
  }
  publish({ kind: 'completing' }, flow);
  try {
    await deps.completeGoogleLink(callback.code, claim.pending.handoffSecret);
    publish({ kind: 'linked' }, flow);
  } catch (cause) {
    publish({ kind: 'error', message: failureMessage(cause) }, flow);
  }
  return 'handled';
}

/**
 * Handle one incoming URL for the link flow. Calls run one after another, so
 * the launch URL and a `url` event for the same callback cannot both claim
 * the pending state. Never rejects: every failure ends in an error status.
 */
export function handleGoogleLinkCallback(
  url: string,
  deps: GoogleLinkCallbackDeps,
): Promise<GoogleLinkCallbackOutcome> {
  const run = callbackQueue.then(() => applyLinkCallback(url, deps));
  callbackQueue = run.catch(() => undefined);
  return run.catch((cause: unknown) => {
    console.error('[LoggeRythm] Google link callback failed', cause);
    publish({ kind: 'error', message: strings.auth.googleLinkFailed }, generation);
    return 'handled' as const;
  });
}
