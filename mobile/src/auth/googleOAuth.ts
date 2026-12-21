import * as SecureStore from 'expo-secure-store';
import { normalizeSignInApiBase } from '../config';
import { strings } from '../localization';

/**
 * One SecureStore slot for the one Google flow that can be in the browser at a
 * time: a sign-in (signed out, LoginScreen) or a profile link (signed in).
 * The key keeps its historic name so version-1 entries are still found.
 */
export const PENDING_GOOGLE_OAUTH_KEY = 'lr.google.oauth.pending.v1';

/**
 * Both flows come back on the same `loggerythm://auth/google/callback` link,
 * so the stored purpose is the only thing that says who owns a callback.
 */
export type GoogleOAuthPurpose = 'signin' | 'link';

export interface PendingGoogleOAuth {
  version: 2;
  purpose: GoogleOAuthPurpose;
  serverUrl: string;
  handoffSecret: string;
  expiresAt: number;
}

/** Outcome of claiming the stored state for one flow. */
export type PendingGoogleOAuthClaim =
  /** The state belonged to this flow, was still valid, and is now consumed. */
  | { kind: 'claimed'; pending: PendingGoogleOAuth }
  /** Nothing is stored: no flow of either kind is waiting for a callback. */
  | { kind: 'none' }
  /** This flow's state had expired; it is deleted. */
  | { kind: 'expired' }
  /** The state belongs to the other flow and is left in place for it. */
  | { kind: 'other-purpose'; purpose: GoogleOAuthPurpose };

export type GoogleCallbackResult =
  | { kind: 'code'; code: string }
  | { kind: 'error'; error: string };

const GOOGLE_AUTH_HOST = 'accounts.google.com';

export function validateGoogleAuthUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Google authorization URL is malformed');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== GOOGLE_AUTH_HOST) {
    throw new Error('Google authorization URL must point to https://accounts.google.com');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Google authorization URL must not contain credentials');
  }
  return parsed.toString();
}

export function parseGoogleCallbackUrl(rawUrl: string): GoogleCallbackResult | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'loggerythm:') return null;
  const isCallbackRoute =
    (parsed.hostname === 'auth' && parsed.pathname === '/google/callback')
    || (parsed.hostname === '' && parsed.pathname === '/auth/google/callback');
  if (!isCallbackRoute) return null;

  const error = parsed.searchParams.get('error')?.trim() ?? '';
  if (error.length > 0) {
    return { kind: 'error', error };
  }
  const code = parsed.searchParams.get('code')?.trim() ?? '';
  if (code.length > 0) {
    return { kind: 'code', code };
  }
  return { kind: 'error', error: 'google_auth_failed' };
}

function parsePendingGoogleOAuth(raw: string): PendingGoogleOAuth {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Stored Google OAuth state is invalid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Stored Google OAuth state must be an object');
  }
  const candidate = parsed as Record<string, unknown>;
  let purpose: GoogleOAuthPurpose;
  if (candidate.version === 1) {
    // Version 1 predates the link flow: every such entry is a sign-in.
    if ('purpose' in candidate) {
      throw new Error('Stored Google OAuth state version 1 must not carry a purpose');
    }
    purpose = 'signin';
  } else if (candidate.version === 2) {
    if (candidate.purpose !== 'signin' && candidate.purpose !== 'link') {
      throw new Error(
        `Stored Google OAuth state has an unknown purpose ${JSON.stringify(candidate.purpose)}`,
      );
    }
    purpose = candidate.purpose;
  } else {
    throw new Error('Stored Google OAuth state has an unsupported version');
  }
  if (typeof candidate.serverUrl !== 'string') {
    throw new Error('Stored Google OAuth state is missing serverUrl');
  }
  const serverUrl = normalizeSignInApiBase(candidate.serverUrl);
  if (typeof candidate.handoffSecret !== 'string' || candidate.handoffSecret.trim().length === 0) {
    throw new Error('Stored Google OAuth state is missing handoffSecret');
  }
  if (
    typeof candidate.expiresAt !== 'number'
    || !Number.isFinite(candidate.expiresAt)
    || candidate.expiresAt <= 0
  ) {
    throw new Error('Stored Google OAuth state has an invalid expiration timestamp');
  }
  return {
    version: 2,
    purpose,
    serverUrl,
    handoffSecret: candidate.handoffSecret,
    expiresAt: candidate.expiresAt,
  };
}

export async function savePendingGoogleOAuth(pending: PendingGoogleOAuth): Promise<void> {
  if (pending.purpose !== 'signin' && pending.purpose !== 'link') {
    throw new Error(`Unknown Google OAuth purpose ${JSON.stringify(pending.purpose)}`);
  }
  const normalized: PendingGoogleOAuth = {
    version: 2,
    purpose: pending.purpose,
    serverUrl: normalizeSignInApiBase(pending.serverUrl),
    handoffSecret: pending.handoffSecret,
    expiresAt: pending.expiresAt,
  };
  await SecureStore.setItemAsync(PENDING_GOOGLE_OAUTH_KEY, JSON.stringify(normalized));
}

export async function clearPendingGoogleOAuth(): Promise<void> {
  await SecureStore.deleteItemAsync(PENDING_GOOGLE_OAUTH_KEY);
}

/**
 * Claim the stored state for `purpose`, single use. State that belongs to the
 * other flow is left untouched, so a sign-in never consumes a link and vice
 * versa. Unreadable state is deleted and fails loudly; it is never treated as
 * "nothing pending".
 */
export async function consumePendingGoogleOAuth(
  purpose: GoogleOAuthPurpose,
  nowMs: number = Date.now(),
): Promise<PendingGoogleOAuthClaim> {
  const raw = await SecureStore.getItemAsync(PENDING_GOOGLE_OAUTH_KEY);
  if (raw === null) return { kind: 'none' };
  let parsed: PendingGoogleOAuth;
  try {
    parsed = parsePendingGoogleOAuth(raw);
  } catch (cause) {
    await SecureStore.deleteItemAsync(PENDING_GOOGLE_OAUTH_KEY);
    throw cause;
  }
  if (parsed.purpose !== purpose) return { kind: 'other-purpose', purpose: parsed.purpose };
  await SecureStore.deleteItemAsync(PENDING_GOOGLE_OAUTH_KEY);
  if (parsed.expiresAt <= nowMs) return { kind: 'expired' };
  return { kind: 'claimed', pending: parsed };
}

export function googleOAuthErrorMessage(code: string): string {
  switch (code.trim()) {
    case 'access_denied':
      return strings.auth.googleSignInCancelled;
    case 'invalid_state':
      return strings.auth.googleSessionExpired;
    case 'invalid_invite':
      return strings.auth.googleInvalidInvite;
    case 'google_email_unverified':
      return strings.auth.googleEmailUnverified;
    case 'google_account_conflict':
      return strings.auth.googleAccountConflict;
    case 'google_link_required':
      return strings.auth.googleLinkRequired;
    case 'not_configured':
      return strings.auth.googleNotConfigured;
    default:
      return strings.auth.googleSignInFailed;
  }
}

/**
 * Copy for a link callback (`?error=` on the app link while linking from the
 * profile). The wording speaks of linking, not of signing in.
 */
export function googleLinkErrorMessage(code: string): string {
  switch (code.trim()) {
    case 'access_denied':
      return strings.auth.googleLinkCancelled;
    case 'invalid_state':
      return strings.auth.googleLinkExpired;
    case 'google_email_unverified':
      return strings.auth.googleEmailUnverified;
    case 'google_account_in_use':
      return strings.auth.googleAccountInUse;
    case 'google_already_linked':
      return strings.auth.googleAlreadyLinked;
    case 'not_configured':
      return strings.auth.googleNotConfigured;
    default:
      return strings.auth.googleLinkFailed;
  }
}

/**
 * Android keeps returning the launch link from Linking.getInitialURL() for
 * the whole process. Google callbacks a flow already took (claimed or found
 * expired) are remembered here, so a later mount - the sign-in screen after a
 * sign-out, or the link host after signing in again - does not report the
 * old callback as an expired sign-in or link.
 */
let googleSignInAttempt = 0;
const handledGoogleCallbacks = new Map<string, number>();
const activeGoogleCallbacks = new Set<string>();

/** A new handoff can legitimately receive the identical provider error URL. */
export function beginGoogleSignInAttempt(): void {
  googleSignInAttempt += 1;
}

export function markGoogleCallbackHandled(url: string): void {
  handledGoogleCallbacks.set(url, googleSignInAttempt);
}

export function isGoogleCallbackHandled(url: string): boolean {
  return handledGoogleCallbacks.has(url);
}

/**
 * Synchronously claim in-process ownership of a callback URL so two near-simultaneous
 * deliveries (e.g. Auth Tab result plus Linking event, or getInitialURL plus url event)
 * never race on single-use SecureStore consumption.
 */
export function tryBeginGoogleCallback(url: string): boolean {
  if (activeGoogleCallbacks.has(url)) return false;
  const previousAttempt = handledGoogleCallbacks.get(url);
  // An exchange code is single-use even across attempts. Error callbacks
  // are reusable for a new handoff only. The Android launch URL is always
  // filtered separately by isGoogleCallbackHandled, regardless of attempt.
  if (
    previousAttempt !== undefined
    && (previousAttempt === googleSignInAttempt || parseGoogleCallbackUrl(url)?.kind !== 'error')
  ) return false;
  activeGoogleCallbacks.add(url);
  return true;
}

export function endGoogleCallbackAttempt(url: string): void {
  activeGoogleCallbacks.delete(url);
}
