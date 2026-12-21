import { vi } from 'vitest';

/**
 * A minimal hook runtime for component tests without a renderer: state and refs
 * persist by call order across `render()`, effects run once per dependency
 * change, and setters only record. Render again to see their result.
 *
 *   vi.mock('react', async (original) => hookRuntime.mockReact(await original()));
 */
export function createHookRuntime() {
  const slots: unknown[] = [];
  let cursor = 0;
  let pending: (() => void)[] = [];

  const changed = (before: readonly unknown[] | undefined, after: readonly unknown[] | undefined) =>
    before === undefined
    || after === undefined
    || before.length !== after.length
    || after.some((value, index) => !Object.is(value, before[index]));

  const useState = (initial: unknown) => {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    const set = (next: unknown) => {
      slots[slot] = typeof next === 'function' ? (next as (current: unknown) => unknown)(slots[slot]) : next;
    };
    return [slots[slot], set];
  };
  const useRef = (initial: unknown) => {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = { current: initial };
    return slots[slot];
  };
  const memo = (factory: () => unknown, deps?: readonly unknown[]) => {
    const slot = cursor++;
    const kept = slots[slot] as { value: unknown; deps?: readonly unknown[] } | undefined;
    if (kept === undefined || changed(kept.deps, deps)) slots[slot] = { value: factory(), deps };
    return (slots[slot] as { value: unknown }).value;
  };
  const useEffect = (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    const slot = cursor++;
    const kept = slots[slot] as { deps?: readonly unknown[]; cleanup?: void | (() => void) } | undefined;
    if (kept !== undefined && !changed(kept.deps, deps)) return;
    pending.push(() => {
      kept?.cleanup?.();
      slots[slot] = { deps, cleanup: effect() };
    });
  };

  return {
    mockReact<T extends object>(actual: T) {
      const react = {
        ...actual,
        useCallback: (callback: unknown, deps?: readonly unknown[]) => memo(() => callback, deps),
        useEffect,
        useLayoutEffect: useEffect,
        useMemo: memo,
        useRef,
        useState,
      };
      return { ...react, default: react };
    },
    /** Calls the component and then runs the effects it scheduled. */
    render<T>(component: () => T): T {
      cursor = 0;
      pending = [];
      const tree = component();
      pending.forEach((run) => run());
      return tree;
    },
    /** Lets promise callbacks settle, so the next render sees their state. */
    async settle(): Promise<void> {
      await vi.waitFor(() => undefined);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    },
    reset(): void {
      slots.length = 0;
      cursor = 0;
      pending = [];
    },
  };
}

export type HookRuntime = ReturnType<typeof createHookRuntime>;
