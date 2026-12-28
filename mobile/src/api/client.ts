import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {
  activateApiBase,
  getApiBase,
  normalizeSignInApiBase,
  PRODUCTION_API_BASE,
  resetApiBase,
} from '../config';
import {
  ensureApiCompatibility,
  resetApiCompatibilityCheck,
} from './compatibility';
import { ApiError, extractRetryAfterSeconds } from './error';
import type { AudioQualityTier, DeezerId } from './types';
import {
  decodeStoredSession,
  parseSessionCookie,
  sessionCookieHeader,
  type StoredSession,
} from './session';

const SESSION_KEY = 'lr.session.v1';
const LEGACY_SESSION_KEY = 'lr.session';
const REQUEST_TIMEOUT_MS = 20_000;

let session: StoredSession | null = null;
let loaded = false;
let sessionLoad: Promise<void> | null = null;
let sessionRevision = 0;
let sessionMutation: Promise<void> = Promise.resolve();

declare const authenticatedRequestAuthorityBrand: unique symbol;
declare const sessionInvalidationAuthorityBrand: unique symbol;

/**
 * Process-local proof that a request is still using the exact authenticated
 * session captured by its caller. It deliberately has no enumerable state and
 * cannot be persisted or reconstructed outside this module.
 */
export interface AuthenticatedRequestAuthority {
  readonly [authenticatedRequestAuthorityBrand]: true;
}

/**
 * Process-local proof that one exact session generation was authoritatively
 * invalidated. UI and Headless JS receive the same object and therefore share
 * one cleanup boundary without exposing a token, cookie, or numeric revision.
 */
export interface SessionInvalidationAuthority {
  readonly [sessionInvalidationAuthorityBrand]: true;
}

/** One sign-in. The server can replace its credential (password change) without ending it. */
interface SessionAuthorityRecord {
  readonly revision: number;
  storedSession: StoredSession | null;
}

interface SessionInvalidationRecord {
  readonly authority: SessionInvalidationAuthority;
  readonly cleanupComplete: Promise<void>;
  resolveCleanup(): void;
  cleanupInFlight: Promise<void> | null;
}

let currentSessionAuthority: SessionAuthorityRecord | null = null;
let pendingSessionInvalidation: SessionInvalidationRecord | null = null;
const authenticatedRequestAuthorities =
  new WeakMap<object, Readonly<SessionAuthorityRecord>>();
const sessionInvalidationAuthorities =
  new WeakMap<object, SessionInvalidationRecord>();
const apiErrorInvalidationAuthorities =
  new WeakMap<ApiError, SessionInvalidationAuthority>();
/** Settles when no request that replaces the session credential is running. */
let credentialReplacement: Promise<void> = Promise.resolve();
const credentialListeners = new Set<(credential: SessionCredential) => void>();
const invalidationListeners =
  new Set<(authority: SessionInvalidationAuthority) => void>();

/** The change itself succeeded, but this device has no lasting session: the user has to sign in again. */
export class SessionReplacementError extends Error {
  override readonly name = 'SessionReplacementError';
}

/** The current session as the players' and sockets' HTTP stacks need it. Never log it. */
export interface SessionCredential {
  readonly origin: string;
  readonly headers: Readonly<{ Cookie: string }>;
}

export class AuthenticatedRequestAuthorityError extends Error {
  constructor() {
    super('Authenticated request authority is no longer current');
    this.name = 'AuthenticatedRequestAuthorityError';
  }
}

function rotateSessionAuthority(): Readonly<SessionAuthorityRecord> {
  sessionRevision += 1;
  const authority: SessionAuthorityRecord = {
    revision: sessionRevision,
    storedSession: session,
  };
  currentSessionAuthority = authority;
  return authority;
}

function requireCurrentSessionAuthority(): Readonly<SessionAuthorityRecord> {
  if (currentSessionAuthority === null) {
    throw new Error('Session authority is unavailable before initial load');
  }
  return currentSessionAuthority;
}

function createAuthenticatedRequestAuthority(
  authority: Readonly<SessionAuthorityRecord>,
): AuthenticatedRequestAuthority {
  const guard = Object.freeze({}) as AuthenticatedRequestAuthority;
  authenticatedRequestAuthorities.set(guard, authority);
  return guard;
}

function resolveAuthenticatedRequestAuthority(
  guard: AuthenticatedRequestAuthority,
): Readonly<SessionAuthorityRecord> {
  const authority = authenticatedRequestAuthorities.get(guard);
  if (
    authority === undefined
    || authority !== currentSessionAuthority
    || authority.storedSession === null
  ) {
    throw new AuthenticatedRequestAuthorityError();
  }
  return authority;
}

function newSessionInvalidationAuthority(): SessionInvalidationRecord {
  let resolveCleanup!: () => void;
  const cleanupComplete = new Promise<void>((resolve) => {
    resolveCleanup = resolve;
  });
  const authority = Object.freeze({}) as SessionInvalidationAuthority;
  const record: SessionInvalidationRecord = {
    authority,
    cleanupComplete,
    resolveCleanup,
    cleanupInFlight: null,
  };
  sessionInvalidationAuthorities.set(authority, record);
  pendingSessionInvalidation = record;
  return record;
}

async function waitForPendingSessionInvalidation(): Promise<void> {
  const pending = pendingSessionInvalidation;
  if (pending !== null) await pending.cleanupComplete;
}

function mutateSession<T>(operation: () => Promise<T>): Promise<T> {
  const result = sessionMutation.then(operation, operation);
  sessionMutation = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function loadSession(): Promise<void> {
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (raw !== null) {
    session = decodeStoredSession(raw);
    activateApiBase(session.origin);
    const legacyToken = await AsyncStorage.getItem(LEGACY_SESSION_KEY);
    if (legacyToken !== null) {
      await AsyncStorage.removeItem(LEGACY_SESSION_KEY);
    }
    loaded = true;
    rotateSessionAuthority();
    return;
  }

  // One-time migration from the original unencrypted AsyncStorage token.
  const legacyToken = await AsyncStorage.getItem(LEGACY_SESSION_KEY);
  if (legacyToken !== null) {
    if (legacyToken.length === 0) {
      throw new Error(`Legacy session ${LEGACY_SESSION_KEY} is empty`);
    }
    const migrated: StoredSession = {
      version: 1,
      token: legacyToken,
      // A legacy token has no trustworthy server identity. Bind it only to the
      // canonical production origin, never to a form-entered custom server.
      origin: PRODUCTION_API_BASE,
      secure: false,
    };
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(migrated));
    await AsyncStorage.removeItem(LEGACY_SESSION_KEY);
    session = migrated;
  }
  loaded = true;
  rotateSessionAuthority();
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  if (sessionLoad === null) sessionLoad = loadSession();
  try {
    await sessionLoad;
  } finally {
    sessionLoad = null;
  }
}

async function storeSession(
  next: StoredSession,
  expectedAuthority: Readonly<SessionAuthorityRecord>,
): Promise<boolean> {
  // An authoritative invalidation reserves the account boundary before its
  // listeners run. A replacement credential cannot commit until player,
  // offline identity, and on-disk session cleanup have all succeeded.
  await waitForPendingSessionInvalidation();
  return mutateSession(async () => {
    if (expectedAuthority !== currentSessionAuthority) return false;
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(next));
    session = next;
    activateApiBase(next.origin);
    loaded = true;
    rotateSessionAuthority();
    return true;
  });
}

function credentialOf(stored: StoredSession): SessionCredential {
  return { origin: stored.origin, headers: { Cookie: sessionCookieHeader(stored, stored.origin) } };
}

/** The signed-in session's cookie for native code, or null while signed out. */
export async function currentSessionCredential(): Promise<SessionCredential | null> {
  await credentialReplacement;
  await ensureLoaded();
  return session === null ? null : credentialOf(session);
}

/**
 * Called synchronously when the server replaced the credential of the running session: same
 * account, same data. Whoever holds the old cookie has to take over the new one; the old one is
 * already refused. Listeners handle and report their own failures.
 */
export function onSessionCredentialReplaced(
  listener: (credential: SessionCredential) => void,
): () => void {
  credentialListeners.add(listener);
  return () => credentialListeners.delete(listener);
}

async function replaceCredential(
  next: StoredSession,
  authority: Readonly<SessionAuthorityRecord>,
  previous: StoredSession,
): Promise<void> {
  const failures: unknown[] = [];
  await mutateSession(async () => {
    if (authority !== currentSessionAuthority || authority.storedSession !== previous) {
      throw new Error('The replacement session arrived after this account had signed out');
    }
    // The old credential is dead on the server, so the new one counts even if storing it fails.
    session = next;
    currentSessionAuthority.storedSession = next;
    const stored = SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(next));
    for (const listener of credentialListeners) {
      try {
        listener(credentialOf(next));
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await stored;
    } catch (error) {
      failures.push(new Error('The new session could not be stored on this device', { cause: error }));
    }
  });
  if (failures.length > 0) {
    throw new SessionReplacementError(
      failures.map((failure) => (failure instanceof Error ? failure.message : String(failure))).join('; '),
      { cause: failures[0] },
    );
  }
}

async function deleteStoredSession(): Promise<void> {
  const failures: string[] = [];
  try {
    await SecureStore.deleteItemAsync(SESSION_KEY);
  } catch (error) {
    failures.push(`SecureStore: ${(error as Error).message}`);
  }
  try {
    await AsyncStorage.removeItem(LEGACY_SESSION_KEY);
  } catch (error) {
    failures.push(`legacy AsyncStorage: ${(error as Error).message}`);
  }
  if (failures.length > 0) {
    throw new Error(`Failed to clear the local session (${failures.join('; ')})`);
  }
}

export async function hasSession(): Promise<boolean> {
  await ensureLoaded();
  return session !== null;
}

interface SessionRemovalResult {
  readonly removed: boolean;
  readonly deletionError?: unknown;
  readonly invalidationAuthority?: SessionInvalidationAuthority;
}

async function removeSession(
  expected?: Readonly<{ authority: Readonly<SessionAuthorityRecord>; refused: StoredSession }>,
  reserveInvalidationCleanup = false,
): Promise<SessionRemovalResult> {
  return mutateSession(async () => {
    if (
      expected !== undefined
      && (expected.authority !== currentSessionAuthority
        || expected.authority.storedSession !== expected.refused)
    ) {
      return { removed: false };
    }
    let deletionError: unknown;
    try {
      await deleteStoredSession();
    } catch (error) {
      deletionError = error;
    }
    session = null;
    resetApiBase();
    loaded = true;
    rotateSessionAuthority();
    const invalidationAuthority = reserveInvalidationCleanup
      ? newSessionInvalidationAuthority().authority
      : undefined;
    return {
      removed: true,
      ...(deletionError === undefined ? {} : { deletionError }),
      ...(invalidationAuthority === undefined ? {} : { invalidationAuthority }),
    };
  });
}

export async function clearSession(): Promise<void> {
  const result = await removeSession();
  if (result.deletionError !== undefined) throw result.deletionError;
}

/**
 * Retry a failed on-disk deletion after an authoritative 401 invalidated the
 * in-memory session. Never delete before initial load or after a newer login.
 */
export async function retryInvalidatedSessionCleanup(): Promise<void> {
  await mutateSession(async () => {
    if (!loaded || session !== null) return;
    await deleteStoredSession();
  });
}

export function onSessionInvalidated(
  listener: (authority: SessionInvalidationAuthority) => void,
): () => void {
  invalidationListeners.add(listener);
  return () => invalidationListeners.delete(listener);
}

async function invalidateSession(
  expectedAuthority: Readonly<SessionAuthorityRecord>,
  refused: StoredSession,
): Promise<SessionInvalidationAuthority | null> {
  const result = await removeSession({ authority: expectedAuthority, refused }, true);
  const authority = result.invalidationAuthority ?? null;
  if (result.removed && authority !== null) {
    for (const listener of invalidationListeners) {
      try {
        listener(authority);
      } catch {
        // One mounted consumer must not prevent Headless JS or another listener
        // from receiving the same opaque cleanup authority.
      }
    }
  }
  return authority;
}

export { ApiError } from './error';

export function authoritativeSessionInvalidationFor(
  error: unknown,
): SessionInvalidationAuthority | null {
  return error instanceof ApiError
    ? apiErrorInvalidationAuthorities.get(error) ?? null
    : null;
}

export function isAuthenticatedRequestAuthorityError(
  error: unknown,
): error is AuthenticatedRequestAuthorityError {
  return error instanceof AuthenticatedRequestAuthorityError;
}

export async function captureAuthenticatedRequestAuthority():
Promise<AuthenticatedRequestAuthority> {
  await ensureLoaded();
  const authority = requireCurrentSessionAuthority();
  if (authority.storedSession === null) {
    throw new AuthenticatedRequestAuthorityError();
  }
  return createAuthenticatedRequestAuthority(authority);
}

/**
 * Captures the signed-in session now and returns a check that stays true only while that exact
 * session is current: it turns false after sign-out, an account switch, a 401 invalidation or a
 * new login. For async work whose result must not be applied to the next account's device state
 * (diagnostics consent, playback settings). Throws without a signed-in session.
 */
export async function captureSessionGuard(): Promise<() => boolean> {
  const guard = await captureAuthenticatedRequestAuthority();
  return () => {
    const authority = authenticatedRequestAuthorities.get(guard);
    return authority !== undefined
      && authority === currentSessionAuthority
      && authority.storedSession !== null;
  };
}

export function pendingInvalidationAuthority(): SessionInvalidationAuthority | null {
  return pendingSessionInvalidation?.authority ?? null;
}

/**
 * Execute an authority cleanup only while its exact invalidation is pending.
 * Successful completion releases waiting session commits; failures retain the
 * opaque authority so the same boundary can be retried without admitting a new
 * credential over partially erased account state.
 */
export function runWithSessionInvalidationAuthority(
  authority: SessionInvalidationAuthority,
  operation: () => Promise<void>,
): Promise<void> {
  const record = sessionInvalidationAuthorities.get(authority);
  if (record === undefined || record !== pendingSessionInvalidation) {
    return Promise.resolve();
  }
  if (record.cleanupInFlight !== null) return record.cleanupInFlight;
  const attempt = operation();
  record.cleanupInFlight = attempt;
  const releaseAttempt = (): void => {
    if (record.cleanupInFlight === attempt) record.cleanupInFlight = null;
  };
  void attempt.then(
    () => {
      releaseAttempt();
      if (pendingSessionInvalidation === record) {
        pendingSessionInvalidation = null;
        record.resolveCleanup();
      }
    },
    releaseAttempt,
  );
  return attempt;
}

interface RequestOptions<T> {
  method?: 'DELETE' | 'GET' | 'HEAD' | 'OPTIONS' | 'PATCH' | 'POST' | 'PUT' | 'TRACE';
  body?: unknown;
  /** Capture and persist the Set-Cookie session after the response body parses successfully. */
  captureSession?: boolean;
  /**
   * The server ends the credential this request is sent with and answers with its replacement for
   * the same account. A success without one is an error.
   */
  replacesCredential?: boolean;
  /** Explicit signed-out authentication origin; forbidden for ordinary requests. */
  apiBase?: string;
  /** Do not attach the manually managed session cookie. */
  noAuth?: boolean;
  signal?: AbortSignal;
  /** Exact generated 2xx statuses accepted for this operation. */
  successStatuses?: readonly number[];
  /** Canonical UUID used by replay-safe mutation endpoints. */
  idempotencyKey?: string;
  /** Bind this request to one exact process-local authenticated session. */
  authenticatedRequestAuthority?: AuthenticatedRequestAuthority;
  timeoutMs?: number;
  /** Status requests for server-side lyric jobs share the usual session. */
  lyricAction?: 'open' | 'poll' | 'retry';
  decode?: (value: unknown) => T;
}

function errorDetail(text: string, statusText: string): string {
  if (!text) return statusText || 'Request failed without a response body';
  try {
    const parsed = JSON.parse(text) as { detail?: unknown };
    if (typeof parsed.detail === 'string') return parsed.detail;
  } catch (error) {
    const excerpt = text.length > 240 ? `${text.slice(0, 240)}…` : text;
    return `Non-JSON error response (${(error as Error).message}): ${excerpt}`;
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

const EXPLICIT_API_BASE_PUBLIC_PATHS = new Set([
  '/api/auth/logout',
  '/api/auth/providers',
  '/api/auth/google/mobile/start',
  '/api/auth/passkeys/login/options',
  '/api/auth/passkeys/signup/options',
]);

// Requests that begin an authentication attempt against a form-selected
// server re-run the compatibility preflight before any credential flows.
const AUTH_ATTEMPT_START_PATHS = new Set([
  '/api/auth/google/mobile/start',
  '/api/auth/passkeys/login/options',
  '/api/auth/passkeys/signup/options',
]);

export function apiRequest<T>(path: string, opts: RequestOptions<T> = {}): Promise<T> {
  if (opts.replacesCredential !== true) return sendRequest(path, opts);
  // One after the other: the next one has to be sent with the credential of the one before.
  const request = credentialReplacement.then(() => sendRequest(path, opts));
  credentialReplacement = request.then(() => undefined, () => undefined);
  return request;
}

async function sendRequest<T>(path: string, opts: RequestOptions<T>): Promise<T> {
  await ensureLoaded();
  if (
    opts.apiBase !== undefined
    && (
      !opts.noAuth
      || (!opts.captureSession && !EXPLICIT_API_BASE_PUBLIC_PATHS.has(path))
    )
  ) {
    throw new Error('An explicit API base is allowed only for authentication lifecycle requests');
  }
  const base = opts.apiBase === undefined
    ? await getApiBase()
    : normalizeSignInApiBase(opts.apiBase);
  if (
    opts.apiBase !== undefined
    && (opts.captureSession || AUTH_ATTEMPT_START_PATHS.has(path))
  ) {
    resetApiCompatibilityCheck(base);
  }
  await ensureApiCompatibility(base);
  const url = `${base}${path}`;
  const method = opts.method ?? 'GET';

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.lyricAction) {
    headers.Prefer = 'respond-async';
    if (opts.lyricAction !== 'open') headers['X-Lyrics-Action'] = opts.lyricAction;
  }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey !== undefined) {
    headers['Idempotency-Key'] = opts.idempotencyKey;
  }
  const requestAuthority = opts.authenticatedRequestAuthority === undefined
    ? requireCurrentSessionAuthority()
    : resolveAuthenticatedRequestAuthority(opts.authenticatedRequestAuthority);
  const requestSession = requestAuthority.storedSession;
  if (opts.replacesCredential && (opts.noAuth || requestSession === null)) {
    throw new Error(`${method} ${path} can replace a session only while signed in`);
  }
  if (!opts.noAuth && requestSession !== null) {
    headers.Cookie = sessionCookieHeader(requestSession, url);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let rejectPending!: (error: Error) => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectPending = reject;
  });
  const abortPending = () => rejectPending(new Error('Request aborted'));
  controller.signal.addEventListener('abort', abortPending, { once: true });
  const abortFromCaller = () => controller.abort();
  opts.signal?.addEventListener('abort', abortFromCaller, { once: true });
  // The caller's signal may have aborted while ensureLoaded/compatibility
  // preflights were awaited above — a listener added then never fires.
  if (opts.signal?.aborted) controller.abort();

  let res: Response;
  let text: string;
  try {
    try {
      res = await Promise.race([fetch(url, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
        // The JWT is managed explicitly so React Native's native cookie jar cannot
        // retain or resurrect a second, competing login.
        credentials: 'omit',
        // Never forward credentials or account identifiers through an HTTP
        // redirect chosen by a server.
        redirect: 'error',
      }), aborted]);
      text = await Promise.race([res.text(), aborted]);
    } catch (error) {
      if (timedOut) {
        throw new ApiError(0, '', `${method} ${url} timed out after ${timeoutMs} ms`);
      }
      if (opts.signal?.aborted) {
        throw new ApiError(0, '', `${method} ${url} was cancelled`);
      }
      throw new ApiError(0, '', `Network request ${method} ${url} failed: ${(error as Error).message}`);
    }

    return await decodeResponse();
  } finally {
    clearTimeout(timeout);
    controller.signal.removeEventListener('abort', abortPending);
    opts.signal?.removeEventListener('abort', abortFromCaller);
  }

  async function decodeResponse(): Promise<T> {
    if (!res.ok) {
      let invalidationAuthority: SessionInvalidationAuthority | null = null;
      if (res.status === 401 && !opts.noAuth && requestSession !== null) {
        if (!opts.replacesCredential) {
          // A password change ends the old credential before its answer brings the new one. The
          // server did not run a refused request, so it is simply sent again with the new one.
          await credentialReplacement;
          if (
            requestAuthority === currentSessionAuthority
            && requestAuthority.storedSession !== requestSession
          ) {
            return sendRequest(path, opts);
          }
        }
        invalidationAuthority = await invalidateSession(requestAuthority, requestSession);
      }
      const retryAfterSeconds = extractRetryAfterSeconds(res.headers.get('retry-after'), text);
      const error = new ApiError(
        res.status,
        text,
        `${method} ${path} returned ${res.status}: ${errorDetail(text, res.statusText)}`,
        { retryAfterSeconds },
      );
      if (invalidationAuthority !== null) {
        apiErrorInvalidationAuthorities.set(error, invalidationAuthority);
      }
      throw error;
    }

    // Before the body is judged: the old credential is gone whatever else the answer holds.
    if (opts.replacesCredential && requestSession !== null) {
      let next: StoredSession;
      try {
        next = parseSessionCookie(res.headers.get('set-cookie'), url);
      } catch (error) {
        throw new SessionReplacementError(
          `${method} ${path} succeeded and ended the current session, but brought no new one`,
          { cause: error },
        );
      }
      await replaceCredential(next, requestAuthority, requestSession);
    }

    if (opts.successStatuses !== undefined && !opts.successStatuses.includes(res.status)) {
      throw new ApiError(
        res.status,
        text,
        `${method} ${path} returned undocumented success status ${res.status}; expected ${
          opts.successStatuses.join(', ')
        }`,
      );
    }

    if (res.status === 204) {
      if (text.length > 0) {
        throw new ApiError(res.status, text, `${method} ${path} returned a body with HTTP 204`);
      }
      return undefined as T;
    }
    if (text.length === 0) {
      throw new ApiError(res.status, text, `${method} ${path} returned an empty success response`);
    }

    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch (error) {
      throw new ApiError(
        res.status,
        text,
        `${method} ${path} returned invalid JSON: ${(error as Error).message}`,
      );
    }

    let parsed: T;
    try {
      parsed = opts.decode ? opts.decode(json) : (json as T);
    } catch (error) {
      throw new ApiError(
        res.status,
        text,
        `${method} ${path} returned an invalid response shape: ${(error as Error).message}`,
      );
    }

    if (opts.captureSession) {
      let next: StoredSession;
      try {
        next = parseSessionCookie(res.headers.get('set-cookie'), url);
      } catch (error) {
        throw new ApiError(res.status, text, (error as Error).message);
      }
      if (!(await storeSession(next, requestAuthority))) {
        throw new Error('Authentication response was invalidated by a newer session transition');
      }
    }
    return parsed;
  }
}

/** An authenticated Range-capable stream source for the Media3 player. */
export async function streamSource(
  deezerId: DeezerId,
  quality?: AudioQualityTier,
): Promise<{
  uri: string;
  headers: Record<string, string>;
}> {
  await ensureLoaded();
  const base = await getApiBase();
  await ensureApiCompatibility(base);
  const qualityQuery = quality === undefined ? '' : `?quality=${encodeURIComponent(quality)}`;
  const uri = `${base}/api/tracks/${deezerId}/stream${qualityQuery}`;
  await credentialReplacement;
  if (session === null) throw new Error(`Cannot stream track ${deezerId}: no authenticated session`);
  return { uri, headers: { Cookie: sessionCookieHeader(session, uri) } };
}

export async function authenticatedHeadersFor(
  url: string,
  authority?: AuthenticatedRequestAuthority,
): Promise<Record<string, string>> {
  await ensureApiCompatibility(new URL(url).origin);
  await credentialReplacement;
  await ensureLoaded();
  const exactAuthority = authority === undefined
    ? requireCurrentSessionAuthority()
    : resolveAuthenticatedRequestAuthority(authority);
  if (exactAuthority.storedSession === null) {
    throw new Error(`Cannot authenticate ${url}: no local session`);
  }
  return { Cookie: sessionCookieHeader(exactAuthority.storedSession, url) };
}

/**
 * Resolve an authenticated WebSocket URL and Cookie header bound to the exact
 * stored session origin and TLS requirement.
 */
export async function authenticatedWebSocketConnection(
  path: string,
  authority?: AuthenticatedRequestAuthority,
): Promise<{ url: string; headers: Record<string, string> }> {
  if (!path.startsWith('/')) {
    throw new Error(`WebSocket path must start with '/': ${path}`);
  }
  await ensureLoaded();
  const base = await getApiBase();
  await ensureApiCompatibility(base);
  await credentialReplacement;
  const httpUrl = `${base}${path}`;
  const exactAuthority = authority === undefined
    ? requireCurrentSessionAuthority()
    : resolveAuthenticatedRequestAuthority(authority);
  if (exactAuthority.storedSession === null) {
    throw new Error(`Cannot open WebSocket ${path}: no local session`);
  }
  const cookie = sessionCookieHeader(exactAuthority.storedSession, httpUrl);
  const parsed = new URL(httpUrl);
  if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol === 'http:') {
    if (exactAuthority.storedSession.secure) {
      throw new Error(`Refusing to open insecure ws:// connection for Secure session to ${parsed.host}`);
    }
    parsed.protocol = 'ws:';
  } else {
    throw new Error(`Unsupported protocol for WebSocket connection: ${parsed.protocol}`);
  }
  return { url: parsed.toString(), headers: { Cookie: cookie } };
}

/**
 * Cold Headless JS must restore the session-bound origin before any controller
 * path reads the synchronous runtime base.
 */
export async function hydrateApiBaseFromStoredSession(): Promise<string> {
  await ensureLoaded();
  return getApiBase();
}
