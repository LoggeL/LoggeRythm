/* eslint-disable import/first */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Linking: { getInitialURL: vi.fn(), addEventListener: vi.fn() },
  Platform: { OS: 'android' },
  ToastAndroid: { show: vi.fn(), LONG: 1 },
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: vi.fn() }));
vi.mock('../../player/nativeAudioCraft', () => ({ recordBackgroundDiagnostic: vi.fn() }));
vi.mock('../../social/sendToFriend/api', () => ({ markInboxRead: vi.fn() }));
vi.mock('../../social/sendToFriend/queries', () => ({
  invalidateSocial: vi.fn(),
  setInboxUnreadCount: vi.fn(),
  useSocialScope: vi.fn(),
}));

import { ToastAndroid } from 'react-native';
import {
  handleInboxReadLink,
  INBOX_READ_DIAGNOSTICS,
  resetHandledInboxReadLinks,
  type InboxReadLinkDeps,
} from './InboxNotificationReadHost';

const SCOPE = 'https://music.example.test::user:7';
const ACCOUNT = `account=${encodeURIComponent(SCOPE)}`;

function deps(overrides: Partial<InboxReadLinkDeps> = {}) {
  return {
    accountScope: SCOPE,
    markRead: vi.fn(async () => 2),
    onUnreadCount: vi.fn(),
    refresh: vi.fn(async () => undefined),
    report: vi.fn(),
    ...overrides,
  };
}

describe('handleInboxReadLink', () => {
  beforeEach(() => resetHandledInboxReadLinks());

  it('marks the tapped item read once and updates the unread badge', async () => {
    const d = deps();
    expect(await handleInboxReadLink(`loggerythm://album/104?inbox=4&${ACCOUNT}`, d)).toBe('marked');
    expect(d.markRead).toHaveBeenCalledWith([4]);
    expect(d.onUnreadCount).toHaveBeenCalledWith(2);
    expect(d.refresh).toHaveBeenCalledOnce();
    // The launch link repeats when the signed-in app remounts.
    expect(await handleInboxReadLink(`loggerythm://album/104?inbox=4&${ACCOUNT}`, d)).toBe('ignored');
    expect(d.markRead).toHaveBeenCalledOnce();
    expect(d.report).not.toHaveBeenCalled();
  });

  it('ignores links that are not notification taps', async () => {
    const d = deps();
    expect(await handleInboxReadLink(null, d)).toBe('ignored');
    expect(await handleInboxReadLink('loggerythm://album/104', d)).toBe('ignored');
    expect(d.markRead).not.toHaveBeenCalled();
  });

  it('does not mark a notification of another account read as the signed-in one', async () => {
    // Regression: a notification posted for account A, tapped after switching to account B,
    // marked the item read as B (404) and showed an error toast.
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deps();
    const otherAccount = `account=${encodeURIComponent('https://music.example.test::user:8')}`;
    expect(await handleInboxReadLink(`loggerythm://album/104?inbox=5&${otherAccount}`, d)).toBe('other-account');
    const otherServer = `account=${encodeURIComponent('https://other.example.test::user:7')}`;
    expect(await handleInboxReadLink(`loggerythm://album/104?inbox=6&${otherServer}`, d)).toBe('other-account');
    // Posted before links named their account: the account is unknown, so it is not marked.
    expect(await handleInboxReadLink('loggerythm://album/104?inbox=7', d)).toBe('other-account');
    expect(d.markRead).not.toHaveBeenCalled();
    expect(d.report).toHaveBeenNthCalledWith(1, INBOX_READ_DIAGNOSTICS.otherAccount, { reason: 'account-mismatch' });
    expect(d.report).toHaveBeenNthCalledWith(2, INBOX_READ_DIAGNOSTICS.otherAccount, { reason: 'account-mismatch' });
    expect(d.report).toHaveBeenNthCalledWith(3, INBOX_READ_DIAGNOSTICS.otherAccount, { reason: 'account-missing' });
    expect(ToastAndroid.show).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('records a failed mark-read in the diagnostics outbox instead of a toast', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deps({ markRead: vi.fn(async () => { throw new Error('HTTP 503\nupstream'); }) });
    expect(await handleInboxReadLink(`loggerythm://playlist/42?inbox=9&${ACCOUNT}`, d)).toBe('failed');
    expect(d.report).toHaveBeenCalledWith(INBOX_READ_DIAGNOSTICS.failed, { error: 'Error: HTTP 503 upstream' });
    expect(error).toHaveBeenCalled();
    expect(await handleInboxReadLink(`loggerythm://playlist/42?inbox=x&${ACCOUNT}`, d)).toBe('failed');
    expect(d.report).toHaveBeenLastCalledWith(INBOX_READ_DIAGNOSTICS.invalidLink, expect.any(Object));
    expect(ToastAndroid.show).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
