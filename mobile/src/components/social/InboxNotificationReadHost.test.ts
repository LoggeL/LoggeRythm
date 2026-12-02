import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Linking: { getInitialURL: vi.fn(), addEventListener: vi.fn() },
  Platform: { OS: 'android' },
  ToastAndroid: { show: vi.fn(), LONG: 1 },
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: vi.fn() }));
vi.mock('../../social/sendToFriend/api', () => ({ markInboxRead: vi.fn() }));
vi.mock('../../social/sendToFriend/queries', () => ({
  invalidateSocial: vi.fn(),
  setInboxUnreadCount: vi.fn(),
  socialFailureMessage: (_cause: unknown, fallback: string) => fallback,
  useSocialScope: vi.fn(),
}));

import {
  handleInboxReadLink,
  resetHandledInboxReadLinks,
  type InboxReadLinkDeps,
} from './InboxNotificationReadHost';

function deps(overrides: Partial<InboxReadLinkDeps> = {}) {
  return {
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
    expect(await handleInboxReadLink('loggerythm://album/104?inbox=4', d)).toBe('marked');
    expect(d.markRead).toHaveBeenCalledWith([4]);
    expect(d.onUnreadCount).toHaveBeenCalledWith(2);
    expect(d.refresh).toHaveBeenCalledOnce();
    // The launch link repeats when the signed-in app remounts.
    expect(await handleInboxReadLink('loggerythm://album/104?inbox=4', d)).toBe('ignored');
    expect(d.markRead).toHaveBeenCalledOnce();
  });

  it('ignores links that are not notification taps', async () => {
    const d = deps();
    expect(await handleInboxReadLink(null, d)).toBe('ignored');
    expect(await handleInboxReadLink('loggerythm://album/104', d)).toBe('ignored');
    expect(d.markRead).not.toHaveBeenCalled();
  });

  it('reports a failed mark-read loudly instead of dropping it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deps({ markRead: vi.fn(async () => { throw new Error('HTTP 404'); }) });
    expect(await handleInboxReadLink('loggerythm://playlist/42?inbox=9', d)).toBe('failed');
    expect(d.report).toHaveBeenCalledWith('Die Empfehlung konnte nicht als gelesen markiert werden.');
    expect(error).toHaveBeenCalled();
    expect(await handleInboxReadLink('loggerythm://playlist/42?inbox=x', d)).toBe('failed');
    error.mockRestore();
  });
});
