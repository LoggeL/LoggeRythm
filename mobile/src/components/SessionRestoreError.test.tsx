import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { mount } from '../test/mount';
import { byTestId, textContent } from '../test/render';
import SessionRestoreError from './SessionRestoreError';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../localization', () => ({
  activeLocale: 'en',
  createRuntimeCatalog: <T extends object>(catalogs: { en: T }) => catalogs.en,
  strings: {
    auth: {
      restoreFailedTitle: 'Could not restore session',
      forgetSession: 'Forget session',
      retryRestoreFailed: 'Could not retry session restore',
      forgetSessionFailed: 'Could not safely forget session',
    },
    common: { retry: 'Retry', working: 'Working' },
  },
}));
vi.mock('./BrandLockup', () => ({ default: 'BrandLockup' }));

const RESTORE_ERROR = 'Could not safely restore the session';

function open(actions: { onRetry?: () => Promise<void>; onForget?: () => Promise<void> } = {}) {
  const onRetry = vi.fn(actions.onRetry ?? (async () => undefined));
  const onForget = vi.fn(actions.onForget ?? (async () => undefined));
  const screen = mount(
    <SessionRestoreError error={{ kind: 'generic', message: RESTORE_ERROR }} onRetry={onRetry} onForget={onForget} />,
  );
  return {
    screen,
    onRetry,
    onForget,
    press: (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)(),
    message: () => byTestId(screen.tree, 'session-restore-message').props.children,
  };
}

describe('SessionRestoreError', () => {
  it('Retry invokes only the retry lifecycle action', async () => {
    const { screen, press, message, onRetry, onForget } = open();
    press('session-retry');
    await screen.settle();
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onForget).not.toHaveBeenCalled();
    expect(message()).toBe(RESTORE_ERROR);
  });

  it('Forget invokes only the credential-forgetting lifecycle action', async () => {
    const { screen, press, onRetry, onForget } = open();
    press('session-forget');
    await screen.settle();
    expect(onForget).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it.each([
    ['session-retry', 'onRetry', 'Could not retry session restore'],
    ['session-forget', 'onForget', 'Could not safely forget session'],
  ] as const)('announces a failed %s in its own words, without private diagnostics', async (testID, action, copy) => {
    const privateDetail = 'GET https://prod.example.test/me exposed token=private from keystore alias';
    const { screen, press } = open({ [action]: async () => { throw new Error(privateDetail); } });
    press(testID);
    await screen.settle();

    const message = byTestId(screen.tree, 'session-restore-message');
    expect(message.props.children).toBe(copy);
    expect(message.props.accessibilityRole).toBe('alert');
    expect(message.props.accessibilityLiveRegion).toBe('assertive');
    expect(textContent(screen.tree).join(' ')).not.toContain(privateDetail);
    expect(byTestId(screen.tree, 'session-restore-error').props.accessibilityViewIsModal).toBe(true);
  });

  it('drops the message of the last failure as soon as the next attempt starts', async () => {
    const { screen, press, message } = open({ onForget: async () => { throw new Error('locked'); } });
    press('session-forget');
    await screen.settle();
    expect(message()).toBe('Could not safely forget session');
    press('session-retry');
    expect(message()).toBe(RESTORE_ERROR);
  });

  it('locks both actions and reports the retry as busy while one is running', async () => {
    let finish!: () => void;
    const { screen, press } = open({ onRetry: () => new Promise((resolve) => { finish = resolve; }) });
    press('session-retry');

    const retry = byTestId(screen.tree, 'session-retry');
    expect(retry.props.accessibilityLabel).toBe('Retry');
    expect(retry.props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(byTestId(screen.tree, 'session-forget').props.disabled).toBe(true);

    finish();
    await screen.settle();
    expect(byTestId(screen.tree, 'session-forget').props.disabled).toBe(false);
  });
});
