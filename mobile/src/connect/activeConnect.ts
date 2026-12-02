import { useSyncExternalStore } from 'react';
import { useExternalStoreSelector, type SelectionEquality } from '../hooks/useExternalStoreSelector';
import type {
  ConnectCommandAction,
  ConnectCommandPayloadMap,
  ConnectDevice,
  ConnectPlaybackState,
} from '../api/types';
import { IDLE_CONNECT_SNAPSHOT, type ConnectSessionSnapshot } from './connectModel';

/**
 * Dependency-free router so controller, trackActions, player chrome, and
 * player setup can consult Connect without circular or native-module imports.
 */
export interface ActiveConnectRouter {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ConnectSessionSnapshot;
  isControllingRemote(): boolean;
  activeDevice(): ConnectDevice | null;
  remotePlayback(): ConnectPlaybackState | null;
  transferPlayback(targetDeviceId: string, play?: boolean): Promise<void>;
  sendCommand<A extends ConnectCommandAction>(
    action: A,
    payload: ConnectCommandPayloadMap[A],
    targetDeviceId?: string,
  ): Promise<void>;
  reset(): void;
}

let router: ActiveConnectRouter | null = null;
let unsubscribeRouter: (() => void) | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of [...listeners]) listener();
}

export function installActiveConnectRouter(next: ActiveConnectRouter): void {
  if (router !== null && router !== next) {
    throw new Error('A different Connect session is already installed');
  }
  router = next;
  unsubscribeRouter?.();
  unsubscribeRouter = next.subscribe(notifyListeners);
  notifyListeners();
}

export function activeConnectRouter(): ActiveConnectRouter | null {
  return router;
}

export function getActiveConnectSnapshot(): ConnectSessionSnapshot {
  return router?.getSnapshot() ?? IDLE_CONNECT_SNAPSHOT;
}

export function subscribeActiveConnectSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useActiveConnectSnapshot(): ConnectSessionSnapshot {
  return useSyncExternalStore(
    subscribeActiveConnectSnapshot,
    getActiveConnectSnapshot,
    getActiveConnectSnapshot,
  );
}

/**
 * Subscribe to one slice of the Connect snapshot. The snapshot object is
 * replaced on every Connect frame (every few seconds during playback, even in
 * the background), so chrome that only needs a flag must select it here
 * instead of re-rendering on each frame via {@link useActiveConnectSnapshot}.
 */
export function useActiveConnectSelector<T>(
  selector: (snapshot: ConnectSessionSnapshot) => T,
  isEqual?: SelectionEquality<T>,
): T {
  return useExternalStoreSelector(
    subscribeActiveConnectSnapshot,
    getActiveConnectSnapshot,
    selector,
    isEqual,
  );
}

export function transferActiveConnectPlayback(
  targetDeviceId: string,
  play?: boolean,
): Promise<void> {
  if (router === null) {
    return Promise.reject(new Error('Connect session is not initialized'));
  }
  return router.transferPlayback(targetDeviceId, play);
}
