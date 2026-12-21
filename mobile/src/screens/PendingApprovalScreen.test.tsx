import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../localization';
import { mount } from '../test/mount';
import { byTestId, byType, queryByTestId, textContent } from '../test/render';
import PendingApprovalScreen from './PendingApprovalScreen';

const mocks = vi.hoisted(() => ({
  announce: vi.fn(),
  refreshUser: vi.fn(),
  logout: vi.fn(),
  tvEnv: { isTv: false, overscan: { top: 0, right: 0, bottom: 0, left: 0 } },
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: mocks.announce },
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    user: { email: 'pending@example.test' },
    refreshUser: mocks.refreshUser,
    logout: mocks.logout,
  }),
}));
vi.mock('../components/BrandLockup', () => ({ default: 'BrandLockup' }));
vi.mock('../tv', () => ({ useTvEnvironment: () => mocks.tvEnv }));

function open() {
  const screen = mount(<PendingApprovalScreen />);
  return {
    screen,
    press: (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)(),
  };
}
const never = () => new Promise<never>(() => undefined);

describe('PendingApprovalScreen', () => {
  beforeEach(() => {
    mocks.announce.mockReset();
    mocks.refreshUser.mockReset();
    mocks.logout.mockReset();
    mocks.tvEnv = { isTv: false, overscan: { top: 0, right: 0, bottom: 0, left: 0 } };
  });

  it('shows the full server origin', () => {
    const { screen } = open();
    expect(byTestId(screen.tree, 'approval-server-origin').props.numberOfLines).toBeUndefined();
    expect(queryByTestId(screen.tree, 'approval-status')).toBeNull();
  });

  it('announces and shows that the account is still waiting after a recheck', async () => {
    mocks.refreshUser.mockResolvedValue({ is_approved: false });
    const { screen, press } = open();
    press('approval-recheck');
    await screen.settle();

    expect(mocks.refreshUser).toHaveBeenCalledOnce();
    const status = byTestId(screen.tree, 'approval-status');
    expect(status.props.children).toBe(strings.auth.approvalStillPending);
    expect(status.props.accessibilityLiveRegion).toBe('polite');
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.approvalStillPending);
    expect(byTestId(screen.tree, 'approval-recheck').props.disabled).toBe(false);
  });

  it('announces approval without a stale waiting status', async () => {
    mocks.refreshUser.mockResolvedValue({ is_approved: true });
    const { screen, press } = open();
    press('approval-recheck');
    await screen.settle();
    expect(queryByTestId(screen.tree, 'approval-status')).toBeNull();
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.approvalGranted);
  });

  it.each([
    ['approval-recheck', 'refreshUser', strings.auth.approvalCheckFailed],
    ['approval-logout', 'logout', strings.auth.logoutFailedMessage],
  ] as const)('reports a failed %s in its own words, without private diagnostics', async (testID, action, copy) => {
    const privateDetail = 'GET /me exposed private@example.test from db.internal';
    mocks[action].mockRejectedValue(new Error(privateDetail));
    const { screen, press } = open();
    press(testID);
    await screen.settle();
    const error = byTestId(screen.tree, 'approval-error');
    expect(error.props.children).toBe(copy);
    expect(error.props.accessibilityRole).toBe('alert');
    expect(textContent(screen.tree).join(' ')).not.toContain(privateDetail);
  });

  it.each(['approval-recheck', 'approval-logout'])('drops the last answer as soon as %s starts', async (next) => {
    mocks.logout.mockImplementation(never);
    for (const [answer, shown] of [
      [() => Promise.reject(new Error('offline')), 'approval-error'],
      [async () => ({ is_approved: false }), 'approval-status'],
    ] as const) {
      mocks.refreshUser.mockReset().mockImplementationOnce(answer).mockImplementation(never);
      const { screen, press } = open();
      press('approval-recheck');
      await screen.settle();
      expect(queryByTestId(screen.tree, shown)).not.toBeNull();
      press(next);
      expect(queryByTestId(screen.tree, shown)).toBeNull();
    }
  });

  it.each([
    ['approval-recheck', 'approval-logout', strings.auth.checkingApproval],
    ['approval-logout', 'approval-recheck', strings.auth.signingOut],
  ])('locks both actions while %s runs and says what is going on', (testID, other, label) => {
    mocks.refreshUser.mockImplementation(never);
    mocks.logout.mockImplementation(never);
    const { screen, press } = open();
    press(testID);

    const progress = byTestId(screen.tree, 'approval-progress');
    expect(progress.props).toMatchObject({
      accessibilityRole: 'progressbar', accessibilityLabel: label, accessibilityLiveRegion: 'polite',
    });
    const running = byTestId(screen.tree, testID);
    expect(running.props.accessibilityLabel).toBe(label);
    expect(running.props.accessibilityState).toEqual({ disabled: true, busy: true });
    const waiting = byTestId(screen.tree, other);
    expect(waiting.props.accessibilityState).toEqual({ disabled: true, busy: false });
    expect(waiting.props.disabled).toBe(true);
  });

  it('starts on the recheck button on TV and keeps the logo out of the focus order', () => {
    mocks.tvEnv = { isTv: true, overscan: { top: 27, right: 48, bottom: 27, left: 48 } };
    const { screen } = open();
    expect(byTestId(screen.tree, 'approval-recheck').props.hasTVPreferredFocus).toBe(true);
    expect(byType(screen.tree, 'BrandLockup')[0].props.accessible).toBe(false);
    expect(byTestId(screen.tree, 'approval-server-origin')).toBeDefined();
  });
});
