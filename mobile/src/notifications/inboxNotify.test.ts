/* eslint-disable import/first */
import { describe, expect, it, vi } from 'vitest';
import type { InboxEntry } from '../social/sendToFriend/api';

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('../api/client', () => ({ hasSession: vi.fn(), hydrateApiBaseFromStoredSession: vi.fn() }));
vi.mock('../api/endpoints', () => ({ me: vi.fn() }));
vi.mock('../config', () => ({ getCurrentApiBase: vi.fn() }));
vi.mock('../data/queryClient', () => ({ musicCacheScope: vi.fn() }));
vi.mock('../localization/localeStorage', () => ({ readPersistedLocale: vi.fn() }));
vi.mock('../social/sendToFriend/api', () => ({ getInbox: vi.fn() }));
vi.mock('../player/nativeAudioCraft', () => ({
  finishInboxNotifyRun: vi.fn(),
  postInboxNotifications: vi.fn(),
}));

import {
  decodeInboxNotifyState,
  inboxItemDeepLink,
  inboxReadLinkFromUrl,
  planInboxNotifications,
  withoutInboxReadParam,
} from './inboxNotify';
import {
  checkNewInboxItems,
  inboxNotificationBatch,
  runInboxNotifyHeadlessTask,
  type InboxNotifyDeps,
} from './inboxNotifyRuntime';

function item(id: number, overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    id,
    sender: { id: 3, display_name: 'Mia', avatar_url: null },
    item_type: 'album',
    item_id: String(100 + id),
    title: `Album ${id}`,
    subtitle: 'Künstlerin',
    cover_url: null,
    track: null,
    message: null,
    created_at: '2026-12-02T10:00:00Z',
    read: false,
    ...overrides,
  };
}

describe('planInboxNotifications', () => {
  it('seeds with the newest id without notifying on the first run', () => {
    const plan = planInboxNotifications([item(5), item(3)], null);
    expect(plan).toEqual({ items: [], nextState: { version: 1, lastNotifiedId: 5 }, seeded: true });
    expect(planInboxNotifications([], null).nextState.lastNotifiedId).toBe(0);
  });

  it('notifies new unread items oldest first, once', () => {
    const inbox = [item(9), item(8, { read: true }), item(7), item(4)];
    const plan = planInboxNotifications(inbox, { version: 1, lastNotifiedId: 5 });
    expect(plan.items.map((i) => i.id)).toEqual([7, 9]);
    expect(plan.nextState.lastNotifiedId).toBe(9);
    expect(planInboxNotifications(inbox, plan.nextState).items).toEqual([]);
  });

  it('never moves the remembered id backwards', () => {
    expect(planInboxNotifications([item(2)], { version: 1, lastNotifiedId: 6 }).nextState.lastNotifiedId).toBe(6);
  });

  it('rejects a corrupt saved state instead of reseeding silently', () => {
    expect(() => decodeInboxNotifyState('{"version":1}')).toThrow(/lastNotifiedId/);
    expect(() => decodeInboxNotifyState('{"version":1,"lastNotifiedId":-1}')).toThrow(/lastNotifiedId/);
    expect(() => decodeInboxNotifyState('nope')).toThrow(/not valid JSON/);
    expect(decodeInboxNotifyState(null)).toBeNull();
  });
});

describe('inbox notification links', () => {
  const SCOPE = 'https://music.test::user:7';
  const ACCOUNT = 'account=https%3A%2F%2Fmusic.test%3A%3Auser%3A7';

  it('opens the item through the existing deep links and carries the id and account to mark read', () => {
    expect(inboxItemDeepLink(item(4), SCOPE)).toBe(`loggerythm://album/104?inbox=4&${ACCOUNT}`);
    expect(inboxItemDeepLink(item(5, { item_type: 'playlist', item_id: '42' }), SCOPE))
      .toBe(`loggerythm://playlist/42?inbox=5&${ACCOUNT}`);
    const track = { id: '1', album_id: 77 } as unknown as InboxEntry['track'];
    expect(inboxItemDeepLink(item(6, { item_type: 'track', item_id: '1', track }), SCOPE))
      .toBe(`loggerythm://album/77?inbox=6&${ACCOUNT}`);
    const loose = { id: '1', album_id: 0 } as unknown as InboxEntry['track'];
    expect(inboxItemDeepLink(item(7, { item_type: 'track', track: loose }), SCOPE))
      .toBe(`loggerythm://account?inbox=7&${ACCOUNT}`);
    expect(() => inboxItemDeepLink(item(8, { item_type: 'playlist', item_id: 'x' }), SCOPE)).toThrow(/invalid playlist id/);
    expect(() => inboxItemDeepLink(item(9), ' ')).toThrow(/account scope/);
  });

  it('reads and strips the mark-read parameters', () => {
    expect(inboxReadLinkFromUrl(`loggerythm://album/104?inbox=4&${ACCOUNT}`)).toEqual({ id: 4, account: SCOPE });
    expect(inboxReadLinkFromUrl('loggerythm://album/104?inbox=4')).toEqual({ id: 4, account: null });
    expect(inboxReadLinkFromUrl('loggerythm://album/104')).toBeNull();
    expect(inboxReadLinkFromUrl('https://loggerythm.logge.top/album/104?inbox=4')).toBeNull();
    expect(() => inboxReadLinkFromUrl('loggerythm://album/104?inbox=abc')).toThrow(/invalid inbox id/);
    expect(() => inboxReadLinkFromUrl('loggerythm://album/104?inbox=4&account=')).toThrow(/empty account/);
    expect(() => inboxReadLinkFromUrl(`loggerythm://album/104?${ACCOUNT}`)).toThrow(/no inbox id/);
    expect(withoutInboxReadParam('album/104?inbox=4')).toBe('album/104');
    expect(withoutInboxReadParam(`album/104?inbox=4&${ACCOUNT}`)).toBe('album/104');
    expect(withoutInboxReadParam('album/104?x=1&inbox=4#h')).toBe('album/104?x=1#h');
    expect(withoutInboxReadParam('album/104')).toBe('album/104');
  });
});

describe('inbox notify runtime', () => {
  function deps(overrides: Partial<InboxNotifyDeps> = {}): InboxNotifyDeps & { store: Map<string, string> } {
    const store = new Map<string, string>();
    return {
      store,
      prepare: async () => undefined,
      hasSession: async () => true,
      accountScope: async () => 'https://music.test::user:7',
      fetchInbox: async () => [item(2), item(1)],
      readState: async (key) => store.get(key) ?? null,
      writeState: async (key, value) => { store.set(key, value); },
      post: async (items, _accountScope) => items.length,
      ...overrides,
    };
  }

  it('seeds on the first run, then posts only what arrived since', async () => {
    const post = vi.fn(async (items: InboxEntry[], _accountScope: string) => items.length);
    const d = deps({ post });
    expect(await checkNewInboxItems(d)).toEqual({ kind: 'seeded', lastNotifiedId: 2 });
    expect(post).not.toHaveBeenCalled();
    d.fetchInbox = async () => [item(3), item(2), item(1)];
    expect(await checkNewInboxItems(d)).toEqual({ kind: 'checked', posted: 1 });
    expect(post.mock.calls[0]![0].map((i) => i.id)).toEqual([3]);
    // The links name the account they were posted for.
    expect(post.mock.calls[0]![1]).toBe('https://music.test::user:7');
    expect(d.store.get('lr.inbox-notify.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7')).toBe('{"version":1,"lastNotifiedId":3}');
  });

  it('does nothing without a session', async () => {
    expect(await checkNewInboxItems(deps({ hasSession: async () => false }))).toEqual({ kind: 'no-session' });
  });

  it('keeps the state when posting fails so the next run repeats the items', async () => {
    const d = deps();
    d.store.set('lr.inbox-notify.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7', '{"version":1,"lastNotifiedId":1}');
    d.post = async () => 0;
    await expect(checkNewInboxItems(d)).rejects.toThrow('Posted 0 of 1 inbox notifications');
    expect(d.store.get('lr.inbox-notify.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7')).toBe('{"version":1,"lastNotifiedId":1}');
  });

  it('builds "<Name> hat dir <Titel> geschickt" with the message as text', () => {
    const batch = inboxNotificationBatch([
      item(4, { message: 'Hör dir das an!' }),
      item(5, { sender: { id: 9, display_name: null, avatar_url: null } }),
    ], 'https://music.test::user:7');
    expect(batch.channelName).toBe('Von Freund:innen');
    expect(batch.summaryUrl).toBe('loggerythm://account');
    expect(batch.items[0]).toEqual({
      itemId: '4',
      title: 'Mia hat dir Album 4 geschickt',
      text: 'Hör dir das an!',
      url: 'loggerythm://album/104?inbox=4&account=https%3A%2F%2Fmusic.test%3A%3Auser%3A7',
    });
    expect(batch.items[1]!.title).toBe('Konto #9 hat dir Album 5 geschickt');
    expect(batch.items[1]!.text).toBe('Album · Künstlerin');
  });

  it('reports a failed check as retry and rethrows; a good one as done', async () => {
    const finish = vi.fn(async () => true);
    await runInboxNotifyHeadlessTask({ runId: 'r1' }, deps(), finish);
    expect(finish).toHaveBeenLastCalledWith('r1', 'done', null);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = deps({ fetchInbox: async () => { throw new Error('HTTP 502'); } });
    await expect(runInboxNotifyHeadlessTask({ runId: 'r2' }, failing, finish)).rejects.toThrow('HTTP 502');
    expect(finish).toHaveBeenLastCalledWith('r2', 'retry', 'Error: HTTP 502');
    error.mockRestore();
    await expect(runInboxNotifyHeadlessTask({}, deps(), finish)).rejects.toThrow(/without a runId/);
  });
});
