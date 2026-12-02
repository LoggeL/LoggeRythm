import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getAppIsActiveSnapshot,
  isAppStateActive,
  subscribeAppIsActive,
} from './useAppIsActive';

const mocks = vi.hoisted(() => ({
  state: { currentState: 'active' as string },
  listener: null as ((state: string) => void) | null,
  remove: vi.fn(),
}));

vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return mocks.state.currentState;
    },
    addEventListener: (event: string, listener: (state: string) => void) => {
      if (event !== 'change') throw new Error(`unexpected event ${event}`);
      mocks.listener = listener;
      return { remove: mocks.remove };
    },
  },
}));

beforeEach(() => {
  mocks.state.currentState = 'active';
  mocks.listener = null;
  mocks.remove.mockClear();
});

describe('useAppIsActive', () => {
  it('treats only the foreground state as active', () => {
    expect(isAppStateActive('active')).toBe(true);
    expect(isAppStateActive('background')).toBe(false);
    expect(isAppStateActive('inactive')).toBe(false);
  });

  it('reads the current AppState and follows change events until unsubscribed', () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeAppIsActive(onChange);
    expect(getAppIsActiveSnapshot()).toBe(true);

    mocks.state.currentState = 'background';
    mocks.listener?.('background');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(getAppIsActiveSnapshot()).toBe(false);

    unsubscribe();
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });
});
