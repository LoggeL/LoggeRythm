/**
 * Test-only stand-in for React's hooks, so the blend overlay's stateful
 * pieces can be rendered across several renders with fake timers in the
 * house test style (no renderer: components are called as functions).
 *
 * Use in a test file:
 *   vi.mock('react', async (importOriginal) =>
 *     (await import('./blendTestHarness')).mockReact(await importOriginal()));
 *
 * Hooks keep their slots between renders of the component passed to
 * mountWithHooks; effects run after each render when their deps change, with
 * the previous cleanup first, like React. Function components that the tree
 * walk (test/render.ts `elements`) expands later run "detached": their hooks
 * return initial values and their effects never run.
 */
import type React from 'react';

type Cleanup = void | (() => void);

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup: Cleanup;
  pending: (() => Cleanup) | null;
}

interface Harness {
  rendering: boolean;
  mounted: boolean;
  dirty: boolean;
  cursor: number;
  slots: unknown[];
  effects: EffectSlot[];
  effectCursor: number;
  /** setState calls that arrived after unmount (React would drop them). */
  lateSetStates: number;
}

const harness: Harness = {
  rendering: false,
  mounted: false,
  dirty: false,
  cursor: 0,
  slots: [],
  effects: [],
  effectCursor: 0,
  lateSetStates: 0,
};

function depsChanged(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (previous === undefined || next === undefined) return true;
  return previous.length !== next.length || previous.some((value, i) => !Object.is(value, next[i]));
}

function initialValue<T>(initial: T | (() => T)): T {
  return typeof initial === 'function' ? (initial as () => T)() : initial;
}

function useState<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] {
  if (!harness.rendering) return [initialValue(initial), () => undefined];
  const index = harness.cursor++;
  if (!(index in harness.slots)) harness.slots[index] = { value: initialValue(initial) };
  const slot = harness.slots[index] as { value: T };
  const setState = (next: T | ((previous: T) => T)) => {
    if (!harness.mounted) {
      harness.lateSetStates += 1;
      return;
    }
    const value =
      typeof next === 'function' ? (next as (previous: T) => T)(slot.value) : next;
    if (Object.is(value, slot.value)) return;
    slot.value = value;
    harness.dirty = true;
  };
  return [slot.value, setState];
}

function useRef<T>(initial: T): { current: T } {
  if (!harness.rendering) return { current: initial };
  const index = harness.cursor++;
  if (!(index in harness.slots)) harness.slots[index] = { current: initial };
  return harness.slots[index] as { current: T };
}

function memoSlot<T>(factory: () => T, deps: readonly unknown[] | undefined): T {
  if (!harness.rendering) return factory();
  const index = harness.cursor++;
  const slot = harness.slots[index] as { value: T; deps: readonly unknown[] | undefined } | undefined;
  if (slot !== undefined && !depsChanged(slot.deps, deps)) return slot.value;
  const value = factory();
  harness.slots[index] = { value, deps };
  return value;
}

function useMemo<T>(factory: () => T, deps: readonly unknown[] | undefined): T {
  return memoSlot(factory, deps);
}

function useCallback<T>(callback: T, deps: readonly unknown[] | undefined): T {
  return memoSlot(() => callback, deps);
}

function useEffect(effect: () => Cleanup, deps?: readonly unknown[]): void {
  if (!harness.rendering) return;
  const index = harness.effectCursor++;
  const slot = harness.effects[index];
  if (slot === undefined) {
    harness.effects[index] = { deps, cleanup: undefined, pending: effect };
    return;
  }
  if (depsChanged(slot.deps, deps)) {
    slot.deps = deps;
    slot.pending = effect;
  }
}

function useSyncExternalStore<T>(_subscribe: unknown, getSnapshot: () => T): T {
  return getSnapshot();
}

/** Spreads the harness hooks over the real React module (for vi.mock('react')). */
export function mockReact<T extends object>(actual: T): T {
  const hooks = {
    useState,
    useRef,
    useMemo,
    useCallback,
    useEffect,
    useLayoutEffect: useEffect,
    useSyncExternalStore,
  };
  return { ...actual, ...hooks, default: { ...(actual as { default?: object }).default, ...hooks } };
}

export interface MountedComponent<P> {
  /** The element tree of the latest render. */
  tree(): React.ReactNode;
  /** Re-render with new props (effects run when their deps change). */
  update(props: P): void;
  /** Re-render while a state update is pending (after timers fired, say). */
  flush(): void;
  /** Runs every effect cleanup; later setState calls are counted in lateSetStates(). */
  unmount(): void;
  lateSetStates(): number;
}

const MAX_RENDERS = 25;

/** Renders `component` with hooks that persist between renders. One mount at a time. */
export function mountWithHooks<P>(
  component: (props: P) => React.ReactNode,
  initialProps: P,
): MountedComponent<P> {
  if (harness.mounted) {
    throw new Error('blendTestHarness supports one mounted component at a time; unmount first');
  }
  harness.slots = [];
  harness.effects = [];
  harness.lateSetStates = 0;
  harness.mounted = true;
  let props = initialProps;
  let tree: React.ReactNode = null;

  const renderOnce = () => {
    harness.rendering = true;
    harness.cursor = 0;
    harness.effectCursor = 0;
    harness.dirty = false;
    try {
      tree = component(props);
    } finally {
      harness.rendering = false;
    }
    harness.effects.forEach((slot) => {
      if (slot.pending === null) return;
      const effect = slot.pending;
      slot.pending = null;
      if (typeof slot.cleanup === 'function') slot.cleanup();
      slot.cleanup = effect();
    });
  };

  const settle = () => {
    let renders = 0;
    do {
      if (renders++ >= MAX_RENDERS) {
        throw new Error(`Component kept updating state after ${MAX_RENDERS} renders`);
      }
      renderOnce();
    } while (harness.dirty);
  };

  try {
    settle();
  } catch (error) {
    // A component that throws on mount is not mounted.
    harness.mounted = false;
    throw error;
  }
  return {
    tree: () => tree,
    update(next) {
      props = next;
      settle();
    },
    flush() {
      if (harness.dirty) settle();
    },
    unmount() {
      harness.effects.forEach((slot) => {
        if (typeof slot.cleanup === 'function') slot.cleanup();
        slot.cleanup = undefined;
      });
      harness.mounted = false;
    },
    lateSetStates: () => harness.lateSetStates,
  };
}
