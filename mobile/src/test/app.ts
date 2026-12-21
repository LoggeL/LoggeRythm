import { vi } from 'vitest';

/**
 * The outside of the app for tests that `mount()` a whole screen: React Native
 * hosts, the hardware Back key and the server. Everything between them runs for
 * real, so such a test keeps passing when a screen is only reorganised.
 *
 *   vi.mock('react-native', async () => (await import('../test/app')).reactNative());
 *   vi.mock('../api/client', async () => (await import('../test/app')).apiClient());
 *   vi.mock('../api/endpoints', async (original) =>
 *     (await import('../test/app')).endpoints(await original()));
 */
const backHandlers: (() => boolean)[] = [];

/** The Android Back key: the newest handler that consumes it wins. True when one did. */
export function pressBack(): boolean {
  return [...backHandlers].reverse().some((handler) => handler());
}

class AnimatedValue {
  setValue = vi.fn();
  stopAnimation = vi.fn();
  interpolate = () => 0;
}
const animation = () => ({
  start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
  stop: vi.fn(),
  reset: vi.fn(),
});
const WINDOW = { width: 412, height: 915, scale: 2, fontScale: 1 };

export function reactNative() {
  return {
    AccessibilityInfo: {
      addEventListener: () => ({ remove: vi.fn() }),
      announceForAccessibility: vi.fn(),
      isReduceMotionEnabled: async () => true,
    },
    ActivityIndicator: 'ActivityIndicator',
    Alert: { alert: vi.fn() },
    Animated: {
      Value: AnimatedValue,
      View: 'Animated.View',
      createAnimatedComponent: (component: unknown) => component,
      loop: animation,
      parallel: animation,
      sequence: animation,
      spring: animation,
      timing: animation,
    },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: vi.fn() }) },
    BackHandler: {
      addEventListener: (_event: string, handler: () => boolean) => {
        backHandlers.push(handler);
        return { remove: () => backHandlers.splice(backHandlers.indexOf(handler), 1) };
      },
    },
    Dimensions: { get: () => WINDOW, addEventListener: () => ({ remove: vi.fn() }) },
    Easing: { inOut: () => 0, out: () => 0, linear: 0, quad: 0, cubic: 0, bezier: () => 0 },
    FlatList: 'FlatList',
    Image: 'Image',
    Keyboard: { addListener: () => ({ remove: vi.fn() }), dismiss: vi.fn() },
    Modal: 'Modal',
    NativeModules: {},
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Platform: { OS: 'android', isTV: false, Version: 35 },
    Pressable: 'Pressable',
    RefreshControl: 'RefreshControl',
    ScrollView: 'ScrollView',
    SectionList: 'SectionList',
    Share: { share: vi.fn() },
    StyleSheet: {
      absoluteFill: {},
      absoluteFillObject: {},
      create: <T,>(styles: T): T => styles,
      flatten: (style: unknown) => style,
      hairlineWidth: 1,
    },
    Switch: 'Switch',
    Text: 'Text',
    TextInput: 'TextInput',
    Vibration: { vibrate: vi.fn() },
    View: 'View',
    useWindowDimensions: () => WINDOW,
  };
}

/**
 * Stands in for the module that owns the session and the network. Requests that
 * have no function in `endpoints` are answered by `server['GET /api/…']`.
 */
export function apiClient() {
  return {
    apiRequest: async <T,>(
      path: string,
      { method = 'GET', body, decode }: { method?: string; body?: unknown; decode?: (value: unknown) => T } = {},
    ) => {
      const value = await ask(`${method} ${path}`, body as never);
      return decode === undefined ? value : decode(value);
    },
    captureSessionGuard: async () => () => true,
    onSessionInvalidated: () => () => undefined,
  };
}

type Handler = (...args: never[]) => unknown;

/** Answers of the server by endpoint function name. A request without one fails loudly. */
export const server: Record<string, Handler> = {};
/** Names asked since the last `resetServer()`. */
export const requests: string[] = [];

async function ask(name: string, ...args: never[]): Promise<unknown> {
  requests.push(name);
  const handler = server[name];
  if (handler === undefined) throw new Error(`The test's server has no answer for ${name}`);
  return handler(...args);
}

export function endpoints<T extends object>(actual: T): T {
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [
      name,
      typeof value !== 'function' || /^class\b/.test(String(value))
        ? value
        : (...args: never[]) => ask(name, ...args),
    ]),
  ) as T;
}

/** Removes the answers and requests of the previous test. */
export function resetServer(): void {
  Object.keys(server).forEach((name) => delete server[name]);
  requests.length = 0;
}
