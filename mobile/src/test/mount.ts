import React from 'react';
import type { TestElement } from './render';

/**
 * Mounts a whole screen for behaviour tests: every component runs with its own
 * state, effects and context, so a test can type, tap, wait for the server and
 * read what is on screen. The helpers in `render.ts` work on `screen.tree`.
 *
 * Unlike a renderer from npm this needs no DOM or native code: it installs a
 * hook dispatcher the way `react-dom` and React Native do, and turns the
 * component tree into its host elements (mocked as strings, e.g. `View: 'View'`).
 */
type Deps = readonly unknown[] | undefined;
type Dispatcher = Record<string, unknown>;
interface EffectSlot { deps: Deps; cleanup?: void | (() => void) }
interface Instance { slots: unknown[]; cursor: number; effects: (() => void)[]; used: boolean; again: boolean }
type HostRef = ((host: unknown) => void) | { current: unknown };

const CONTEXT = Symbol.for('react.context');
const CONSUMER = Symbol.for('react.consumer');
const MEMO = Symbol.for('react.memo');
const FORWARD_REF = Symbol.for('react.forward_ref');
const LISTS = new Set(['FlatList', 'SectionList']);
const MAX_RENDERS = 50;
const QUIET_TURNS = 5;

const internals = (React as unknown as Record<string, { H: Dispatcher | null } | undefined>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

function changed(before: Deps, after: Deps): boolean {
  return before === undefined || after === undefined || before.length !== after.length
    || after.some((value, index) => !Object.is(value, before[index]));
}

export interface MountedScreen {
  /** What is on screen now. Reads the latest state, so read it again after every action. */
  readonly tree: React.ReactNode;
  /** Lets answered requests, zero timers and promise callbacks finish. Longer timers do not run. */
  settle(): Promise<void>;
  /** Shows the same component with other props, or something else. */
  rerender(next: React.ReactElement): void;
  unmount(): void;
}

interface MountOptions {
  /** The native view a `ref` on a host element receives. Without it such refs stay empty. */
  host?: (element: TestElement) => unknown;
}

/** With fake timers use `vi.advanceTimersByTimeAsync()` and read `tree` instead of `settle()`. */
export function mount(root: React.ReactElement, options: MountOptions = {}): MountedScreen {
  if (internals === undefined) throw new Error('This React version has no hook dispatcher to install');
  const instances = new Map<string, Instance>();
  const contexts = new Map<unknown, unknown[]>();
  const hostRefs = new Map<string, HostRef>();
  let shown = root;
  let current: Instance | null = null;
  let effects: (() => void)[] = [];
  let dirty = true;
  let mounted = true;
  let output: React.ReactNode = null;

  const slot = <T,>(create: () => T): T => {
    if (current === null) throw new Error('A hook ran outside of a component');
    const index = current.cursor++;
    if (index >= current.slots.length) current.slots.push(create());
    return current.slots[index] as T;
  };
  const update = () => { dirty = true; };

  const reducerState = (
    reducer: (state: unknown, action: unknown) => unknown,
    argument: unknown,
    init?: (value: unknown) => unknown,
  ) => {
    const owner = current;
    const state = slot(() => {
      const created = {
        value: init === undefined ? argument : init(argument),
        reducer,
        dispatch: (action: unknown) => {
          const next = created.reducer(created.value, action);
          if (Object.is(next, created.value)) return;
          created.value = next;
          // Set while rendering: the component runs again before anything is shown.
          if (owner !== null && owner === current) owner.again = true;
          else update();
        },
      };
      return created;
    });
    state.reducer = reducer;
    return [state.value, state.dispatch];
  };
  const memoize = (create: () => unknown, deps: Deps) => {
    const kept = slot(() => ({ deps, value: create() }));
    if (kept.deps !== deps && changed(kept.deps, deps)) Object.assign(kept, { deps, value: create() });
    return kept.value;
  };
  const queueEffect = (effect: () => void | (() => void), deps: Deps) => {
    const kept = slot<{ current: EffectSlot | null }>(() => ({ current: null }));
    if (kept.current !== null && !changed(kept.current.deps, deps)) return;
    current?.effects.push(() => {
      kept.current?.cleanup?.();
      kept.current = { deps, cleanup: effect() };
    });
  };
  const contextValue = (context: { _currentValue: unknown }) => {
    const values = contexts.get(context);
    return values === undefined || values.length === 0 ? context._currentValue : values[values.length - 1];
  };
  const supported: Dispatcher = {
    useCallback: (callback: unknown, deps: Deps) => memoize(() => callback, deps),
    useContext: contextValue,
    readContext: contextValue,
    useDebugValue: () => undefined,
    useDeferredValue: (value: unknown) => value,
    useEffect: queueEffect,
    useId: () => slot(() => `id-${instances.size}`),
    useInsertionEffect: queueEffect,
    useLayoutEffect: queueEffect,
    useMemo: memoize,
    useReducer: reducerState,
    useRef: (initial: unknown) => slot(() => ({ current: initial })),
    useState: (initial: unknown) => reducerState(
      (state, action) => (typeof action === 'function' ? action(state) : action),
      initial,
      (value) => (typeof value === 'function' ? value() : value),
    ),
    useSyncExternalStore: (subscribe: (notify: () => void) => () => void, snapshot: () => unknown) => {
      const value = snapshot();
      const last = slot(() => ({ value }));
      last.value = value;
      queueEffect(() => {
        const check = () => { if (!Object.is(snapshot(), last.value)) update(); };
        check();
        return subscribe(check);
      }, [subscribe]);
      return value;
    },
    useTransition: () => [false, (run: () => void) => run()],
  };
  const dispatcher = new Proxy(supported, {
    get(target, hook: string) {
      if (!(hook in target)) throw new Error(`mount() does not support the hook ${hook}`);
      return target[hook];
    },
  });

  const attach = (element: TestElement, id: string) => {
    const ref = element.props.ref as HostRef | undefined | null;
    if (options.host === undefined || ref === undefined || ref === null || hostRefs.get(id) === ref) return;
    hostRefs.set(id, ref);
    const host = options.host(element);
    if (typeof ref === 'function') ref(host);
    else ref.current = host;
  };

  const expandList = (props: Record<string, unknown>): React.ReactNode[] => {
    const part = (value: unknown): React.ReactNode =>
      (typeof value === 'function' ? React.createElement(value as React.FC) : value) as React.ReactNode;
    const keyOf = props.keyExtractor as ((item: unknown, index: number) => string) | undefined;
    const renderItem = props.renderItem as (info: { item: unknown; index: number }) => React.ReactNode;
    const rows = (data: readonly unknown[]) => data.map((item, index) => React.createElement(
      React.Fragment,
      { key: keyOf?.(item, index) ?? String(index) },
      renderItem({ item, index }),
    ));
    type Section = { key?: string; data: readonly unknown[] };
    const around = (name: string, section: Section) =>
      (props[name] as ((info: { section: Section }) => React.ReactNode) | undefined)?.({ section });
    const content = props.sections === undefined
      ? rows((props.data ?? []) as unknown[])
      : (props.sections as Section[]).map((section, index) => React.createElement(
        React.Fragment,
        { key: section.key ?? String(index) },
        around('renderSectionHeader', section),
        ...rows(section.data),
        around('renderSectionFooter', section),
      ));
    return [
      part(props.ListHeaderComponent),
      content.length === 0 ? part(props.ListEmptyComponent) : content,
      part(props.ListFooterComponent),
    ];
  };

  const expand = (node: React.ReactNode, path: string): React.ReactNode => {
    if (Array.isArray(node)) {
      return node.map((child, index) => expand(child, `${path}/${(child as TestElement | null)?.key ?? index}`));
    }
    if (node === null || typeof node !== 'object' || !('props' in node)) return node;
    const element = node as TestElement;
    const { props } = element;
    let type = element.type as unknown;
    const within = (children: React.ReactNode) => expand(children, `${path}/*`);

    while (typeof type === 'object' && type !== null && (type as { $$typeof: symbol }).$$typeof === MEMO) {
      type = (type as { type: unknown }).type;
    }
    if (typeof type === 'string') {
      const children = LISTS.has(type) ? expandList(props) : props.children;
      const next = { ...props, children: within(children) };
      attach(element, `${path}<${type}>`);
      return { ...element, type, props: next } as TestElement;
    }
    if (typeof type === 'symbol') return within(props.children);
    const kind = (type as { $$typeof?: symbol }).$$typeof;
    if (kind === CONTEXT) {
      const stack = contexts.get(type) ?? [];
      contexts.set(type, stack);
      stack.push(props.value);
      const children = within(props.children);
      stack.pop();
      return children;
    }
    if (kind === CONSUMER) {
      const context = (type as { _context: { _currentValue: unknown } })._context;
      return within((props.children as unknown as (value: unknown) => React.ReactNode)(contextValue(context)));
    }
    let component: (...args: unknown[]) => React.ReactNode;
    if (kind === FORWARD_REF) {
      component = (type as { render: typeof component }).render;
    } else if (typeof type === 'function' && type.prototype?.isReactComponent === undefined) {
      component = type as typeof component;
    } else {
      throw new Error(`mount() cannot render ${String((type as { name?: string }).name ?? type)}; mock it as a string`);
    }
    const id = `${path}<${component.name}>`;
    const instance = instances.get(id) ?? { slots: [], cursor: 0, effects: [], used: true, again: false };
    instances.set(id, instance);
    const outer = current;
    current = instance;
    let rendered: React.ReactNode;
    let runs = 0;
    try {
      do {
        if (runs++ === MAX_RENDERS) throw new Error(`${component.name} never stops setting state while rendering`);
        Object.assign(instance, { cursor: 0, effects: [], used: true, again: false });
        rendered = component(props, (props as { ref?: unknown }).ref);
      } while (instance.again);
    } finally {
      current = outer;
    }
    const children = expand(rendered, id);
    effects.push(...instance.effects);
    return children;
  };

  const dispose = (instance: Instance) => {
    for (const kept of instance.slots) {
      const effect = (kept as { current?: EffectSlot | null } | null)?.current;
      if (typeof effect?.cleanup === 'function' && 'deps' in effect) effect.cleanup();
    }
  };

  const render = () => {
    for (let count = 0; dirty && mounted; count += 1) {
      if (count === MAX_RENDERS) throw new Error('The screen never stops re-rendering');
      dirty = false;
      effects = [];
      instances.forEach((instance) => { instance.used = false; });
      const before = internals.H;
      internals.H = dispatcher;
      try {
        output = expand(shown, 'root');
      } finally {
        internals.H = before;
      }
      instances.forEach((instance, id) => {
        if (instance.used) return;
        dispose(instance);
        instances.delete(id);
      });
      effects.forEach((run) => run());
    }
  };

  render();
  return {
    get tree() {
      render();
      return output;
    },
    async settle() {
      // Work is chained through zero timers (TanStack Query publishes that way),
      // so only several turns without a new render mean that nothing is left.
      for (let quiet = 0; quiet < QUIET_TURNS; quiet += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        if (dirty) quiet = -1;
        render();
      }
    },
    rerender(next) {
      shown = next;
      dirty = true;
      render();
    },
    unmount() {
      mounted = false;
      instances.forEach(dispose);
      instances.clear();
    },
  };
}
