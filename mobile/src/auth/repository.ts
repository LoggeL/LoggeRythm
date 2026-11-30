import * as endpoints from '../api/endpoints';
import type { PasskeySignupRequest, RegisterRequest } from '../api/endpoints';
import type { AuthProviders, GoogleMobileStartResponse, PasskeyCeremony, User } from '../api/types';

export type { PasskeySignupRequest, RegisterRequest } from '../api/endpoints';

/**
 * Transport seam for the native authentication lifecycle.
 *
 * Implementations expose endpoint operations only. They do not own a second
 * credential store, Query cache, or authenticated identity; those lifecycle
 * decisions remain at the existing API-client/AuthProvider boundary.
 */
export interface AuthRepository {
  me(): Promise<User>;
  login(email: string, password: string, apiBase?: string): Promise<User>;
  register(request: RegisterRequest, apiBase?: string): Promise<User>;
  getAuthProviders(apiBase?: string, signal?: AbortSignal): Promise<AuthProviders>;
  startGoogleMobileAuth(invite: string | null, apiBase?: string): Promise<GoogleMobileStartResponse>;
  exchangeGoogleMobileAuth(
    code: string,
    handoffSecret: string,
    apiBase?: string,
  ): Promise<User>;
  /** Session-bound: begin linking Google to the signed-in account. */
  startGoogleMobileLink(): Promise<GoogleMobileStartResponse>;
  /** Session-bound: finish the link; returns the same account, now linked. */
  exchangeGoogleMobileLink(code: string, handoffSecret: string): Promise<User>;
  startPasskeyLogin(apiBase?: string): Promise<PasskeyCeremony>;
  finishPasskeyLogin(
    challengeId: string,
    credential: Record<string, unknown>,
    apiBase?: string,
  ): Promise<User>;
  startPasskeySignup(request: PasskeySignupRequest, apiBase?: string): Promise<PasskeyCeremony>;
  finishPasskeySignup(
    challengeId: string,
    credential: Record<string, unknown>,
    name: string,
    apiBase?: string,
  ): Promise<User>;
  logout(apiBase?: string): Promise<{ ok: boolean }>;
  deleteMe(): Promise<void>;
}

/** Production adapter backed by the decoded, session-aware API endpoints. */
export const defaultAuthRepository: AuthRepository = Object.freeze({
  me: () => endpoints.me(),
  login: (email: string, password: string, apiBase?: string) =>
    apiBase === undefined
      ? endpoints.login(email, password)
      : endpoints.login(email, password, apiBase),
  register: (request: RegisterRequest, apiBase?: string) =>
    apiBase === undefined
      ? endpoints.register(request)
      : endpoints.register(request, apiBase),
  getAuthProviders: (apiBase?: string, signal?: AbortSignal) =>
    endpoints.getAuthProviders(apiBase, signal),
  startGoogleMobileAuth: (invite: string | null, apiBase?: string) =>
    apiBase === undefined
      ? endpoints.startGoogleMobileAuth(invite)
      : endpoints.startGoogleMobileAuth(invite, apiBase),
  exchangeGoogleMobileAuth: (code: string, handoffSecret: string, apiBase?: string) =>
    apiBase === undefined
      ? endpoints.exchangeGoogleMobileAuth(code, handoffSecret)
      : endpoints.exchangeGoogleMobileAuth(code, handoffSecret, apiBase),
  startGoogleMobileLink: () => endpoints.startGoogleMobileLink(),
  exchangeGoogleMobileLink: (code: string, handoffSecret: string) =>
    endpoints.exchangeGoogleMobileLink(code, handoffSecret),
  startPasskeyLogin: (apiBase?: string) =>
    apiBase === undefined ? endpoints.startPasskeyLogin() : endpoints.startPasskeyLogin(apiBase),
  finishPasskeyLogin: (challengeId: string, credential: Record<string, unknown>, apiBase?: string) =>
    apiBase === undefined
      ? endpoints.finishPasskeyLogin(challengeId, credential)
      : endpoints.finishPasskeyLogin(challengeId, credential, apiBase),
  startPasskeySignup: (request: PasskeySignupRequest, apiBase?: string) =>
    apiBase === undefined
      ? endpoints.startPasskeySignup(request)
      : endpoints.startPasskeySignup(request, apiBase),
  finishPasskeySignup: (
    challengeId: string,
    credential: Record<string, unknown>,
    name: string,
    apiBase?: string,
  ) =>
    apiBase === undefined
      ? endpoints.finishPasskeySignup(challengeId, credential, name)
      : endpoints.finishPasskeySignup(challengeId, credential, name, apiBase),
  logout: (apiBase?: string) =>
    apiBase === undefined ? endpoints.logout() : endpoints.logout(apiBase),
  deleteMe: () => endpoints.deleteMe(),
});
