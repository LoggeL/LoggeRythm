import { getActiveConnectSnapshot, subscribeActiveConnectSnapshot } from '../connect/activeConnect';
import type { ConnectSessionSnapshot } from '../connect/connectModel';
import { getActivePartySnapshot, subscribeActivePartySnapshot } from '../party/activeParty';
import type { PartySessionSnapshot } from '../party/partySession';
import {
  isNativeMethodAvailable,
  setAutoResumePlaybackContext,
  type AutoResumePlaybackContext,
} from './nativeAudioCraft';
import { getPrivateSessionSnapshot, subscribePrivateSession, type PrivateSessionSnapshot } from './privateSession';

/**
 * Tells the native auto-resume controller ("Weiterspielen, wenn Kopfhörer verbunden werden") who
 * owns playback: a remote Connect target or a Jam host must never be overridden by reconnecting
 * headphones, and a private-session toggle voids a pending resume.
 */
export function computeAutoResumePlaybackContext(
  connect: Pick<ConnectSessionSnapshot, 'isControllingRemote'>,
  party: Pick<PartySessionSnapshot, 'party' | 'detached'>,
  privateSession: PrivateSessionSnapshot,
): AutoResumePlaybackContext {
  return {
    remoteConnect: connect.isControllingRemote,
    partyGuest: party.party !== null && !party.party.is_host && !party.detached,
    privateSession: privateSession.untilMs !== null,
  };
}

export interface AutoResumeContextSyncDeps {
  isAvailable(): boolean;
  read(): AutoResumePlaybackContext;
  subscribe(listener: () => void): () => void;
  push(context: AutoResumePlaybackContext): Promise<AutoResumePlaybackContext>;
  onError(error: unknown): void;
}

function defaultDeps(): AutoResumeContextSyncDeps {
  return {
    isAvailable: () => isNativeMethodAvailable('setAutoResumePlaybackContext'),
    read: () =>
      computeAutoResumePlaybackContext(
        getActiveConnectSnapshot(),
        getActivePartySnapshot(),
        getPrivateSessionSnapshot(),
      ),
    subscribe: (listener) => {
      const stops = [
        subscribeActiveConnectSnapshot(listener),
        subscribeActivePartySnapshot(listener),
        subscribePrivateSession(listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    push: setAutoResumePlaybackContext,
    onError: (error) => {
      console.error('[LoggeRythm] Syncing the auto-resume playback context failed:', error);
    },
  };
}

function sameContext(a: AutoResumePlaybackContext | null, b: AutoResumePlaybackContext): boolean {
  return (
    a !== null
    && a.remoteConnect === b.remoteConnect
    && a.partyGuest === b.partyGuest
    && a.privateSession === b.privateSession
  );
}

/**
 * Pushes the context now and on every change, in order. A failed push is reported and retried
 * with the next change. A native build without the method has no auto-resume at all; its
 * settings row shows that as an error, so nothing is pushed here.
 */
export function startAutoResumeContextSync(deps: AutoResumeContextSyncDeps = defaultDeps()): () => void {
  if (!deps.isAvailable()) return () => undefined;
  let lastSent: AutoResumePlaybackContext | null = null;
  let queue: Promise<void> = Promise.resolve();
  let stopped = false;
  const sync = () => {
    if (stopped) return;
    const next = deps.read();
    if (sameContext(lastSent, next)) return;
    lastSent = next;
    queue = queue.then(() =>
      deps.push(next).then(
        () => undefined,
        (error: unknown) => {
          if (sameContext(lastSent, next)) lastSent = null;
          deps.onError(error);
        },
      ),
    );
  };
  const unsubscribe = deps.subscribe(sync);
  sync();
  return () => {
    stopped = true;
    unsubscribe();
  };
}
