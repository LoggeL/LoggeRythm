import type { StateStorage } from "zustand/middleware";

/**
 * localStorage for a persisted store whose state changes far more often than
 * its saved part. Zustand saves after every change, so a playing song would
 * write the same settings to disk several times a second.
 */
export function changedOnlyStorage(): StateStorage<void> {
  return {
    getItem: (name) => localStorage.getItem(name),
    setItem(name, value) {
      // Asked every time: another tab or a cleared browser may have changed it.
      if (localStorage.getItem(name) !== value) localStorage.setItem(name, value);
    },
    removeItem: (name) => localStorage.removeItem(name),
  };
}
