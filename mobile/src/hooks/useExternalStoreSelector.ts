import { useRef, useSyncExternalStore } from 'react';

/** Equality used to decide whether a selected value changed. */
export type SelectionEquality<T> = (previous: T, next: T) => boolean;

interface SelectionCache<S, T> {
  readonly snapshot: S;
  readonly selector: (snapshot: S) => T;
  readonly value: T;
}

/**
 * Pure core of {@link useExternalStoreSelector}: returns the cached value when
 * the store snapshot and selector are unchanged, and keeps the previous value's
 * identity when the new selection is equal to it. Exported for tests.
 */
export function selectFromSnapshot<S, T>(
  cache: { current: SelectionCache<S, T> | null },
  snapshot: S,
  selector: (snapshot: S) => T,
  isEqual: SelectionEquality<T>,
): T {
  const previous = cache.current;
  if (previous !== null && previous.snapshot === snapshot && previous.selector === selector) {
    return previous.value;
  }
  const next = selector(snapshot);
  const value = previous !== null && isEqual(previous.value, next) ? previous.value : next;
  cache.current = { snapshot, selector, value };
  return value;
}

/**
 * `useSyncExternalStore` over a slice of a store snapshot. The component only
 * re-renders when the selected value changes (by `isEqual`, default
 * `Object.is`), not every time the store publishes a new snapshot object.
 *
 * Selectors returning objects must pass an `isEqual`, otherwise every publish
 * yields a new object and the component re-renders anyway.
 */
export function useExternalStoreSelector<S, T>(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => S,
  selector: (snapshot: S) => T,
  isEqual: SelectionEquality<T> = Object.is,
): T {
  const cache = useRef<SelectionCache<S, T> | null>(null);
  const getSelection = (): T => selectFromSnapshot(cache, getSnapshot(), selector, isEqual);
  return useSyncExternalStore(subscribe, getSelection, getSelection);
}
