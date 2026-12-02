import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

function requireAppState(): typeof AppState {
  if (
    AppState === undefined
    || typeof AppState.addEventListener !== 'function'
    || typeof AppState.currentState !== 'string'
  ) {
    throw new Error('React Native AppState API is unavailable');
  }
  return AppState;
}

/** Only the foreground state counts: background (screen off, other app) and inactive do not. */
export function isAppStateActive(state: AppStateStatus): boolean {
  return state === 'active';
}

export function getAppIsActiveSnapshot(): boolean {
  return isAppStateActive(requireAppState().currentState);
}

export function subscribeAppIsActive(listener: () => void): () => void {
  const subscription = requireAppState().addEventListener('change', listener);
  return () => subscription.remove();
}

/**
 * True while the app is in the foreground. Lets work that only matters on screen (for example
 * the 20 Hz visualizer capture) stop when the screen goes off or another app comes to front.
 */
export function useAppIsActive(): boolean {
  return useSyncExternalStore(subscribeAppIsActive, getAppIsActiveSnapshot, getAppIsActiveSnapshot);
}
