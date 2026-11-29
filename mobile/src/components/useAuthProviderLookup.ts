import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { getAuthProviders } from '../api/endpoints';
import type { AuthProviders } from '../api/types';
import { presentError } from '../auth/presentationError';
import { normalizeSignInApiBase } from '../config';

export type AuthProviderLookupState =
  | { server: string; kind: 'hidden' }
  | { server: string; kind: 'ready' }
  | { server: string; kind: 'error'; message: string };

const PROVIDER_DEBOUNCE_MS = 250;

interface SharedLookup {
  promise: Promise<AuthProviders>;
  controller: AbortController;
  users: number;
}

const pendingLookups = new Map<string, SharedLookup>();

/**
 * One /api/auth/providers request per server at a time. The sign-in form asks
 * for several providers at once (passkey and Google buttons); sharing the
 * request means they always see the same answer, so one error message under
 * the form describes them all. The request is aborted once every caller has
 * aborted.
 */
export function lookupAuthProviders(server: string, signal: AbortSignal): Promise<AuthProviders> {
  let shared = pendingLookups.get(server);
  if (shared === undefined) {
    const controller = new AbortController();
    const entry: SharedLookup = {
      controller,
      users: 0,
      promise: getAuthProviders(server, controller.signal).finally(() => {
        if (pendingLookups.get(server) === entry) pendingLookups.delete(server);
      }),
    };
    pendingLookups.set(server, entry);
    shared = entry;
  }
  const entry = shared;
  entry.users += 1;
  signal.addEventListener(
    'abort',
    () => {
      entry.users -= 1;
      if (entry.users > 0) return;
      if (pendingLookups.get(server) === entry) pendingLookups.delete(server);
      entry.controller.abort();
    },
    { once: true },
  );
  return entry.promise;
}

/**
 * Ask the server typed into the sign-in form whether it offers one optional
 * authentication provider. Returns null while the server is invalid, the
 * answer is pending, or the answer belongs to a previously typed server.
 */
export function useAuthProviderLookup(
  serverUrl: string,
  provider: keyof AuthProviders,
  unavailableMessage: string,
): AuthProviderLookupState | null {
  const [state, setState] = useState<AuthProviderLookupState | null>(null);
  const hasCheckedRef = useRef(false);

  let normalizedServer: string | null = null;
  try {
    normalizedServer = normalizeSignInApiBase(serverUrl);
  } catch {
    normalizedServer = null;
  }

  useEffect(() => {
    if (normalizedServer === null) return undefined;

    const targetServer = normalizedServer;
    const controller = new AbortController();
    const delayMs = hasCheckedRef.current ? PROVIDER_DEBOUNCE_MS : 0;
    hasCheckedRef.current = true;

    const runLookup = () => {
      void lookupAuthProviders(targetServer, controller.signal)
        .then((providers) => {
          if (controller.signal.aborted) return;
          setState(
            providers[provider]
              ? { server: targetServer, kind: 'ready' }
              : { server: targetServer, kind: 'hidden' },
          );
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          if (cause instanceof ApiError && cause.status === 404) {
            setState({ server: targetServer, kind: 'hidden' });
            return;
          }
          setState({
            server: targetServer,
            kind: 'error',
            message: presentError(cause, unavailableMessage).message,
          });
        });
    };

    if (delayMs === 0) {
      runLookup();
      return () => {
        controller.abort();
      };
    }

    const timer = setTimeout(runLookup, delayMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [normalizedServer, provider, unavailableMessage]);

  if (normalizedServer === null || state === null || state.server !== normalizedServer) {
    return null;
  }
  return state;
}
