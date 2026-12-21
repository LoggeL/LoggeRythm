import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SseHttpError } from '../../api/sseStream';
import type { openPlaylistEventsStream } from '../../data/playlistEventsStream';
import { PlaylistLiveSyncBanner } from './PlaylistLiveSyncBanner';
import { wave2Strings } from '../../localization/wave2Strings';
import { mount } from '../../test/mount';
import { byTestId, byType, queryByTestId } from '../../test/render';

const harness = vi.hoisted(() => ({
  connectivity: { status: 'online' as 'online' | 'offline' },
  openStream: vi.fn(),
  invalidateQueries: vi.fn(async () => undefined),
  announceForAccessibility: vi.fn(),
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: harness.announceForAccessibility },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: vi.fn() }) },
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: harness.invalidateQueries }),
}));
vi.mock('../../api/client', () => ({
  authenticatedHeadersFor: vi.fn(),
}));
vi.mock('../../config', () => ({
  getApiBase: vi.fn(async () => 'https://music.test'),
}));
vi.mock('../../connectivity/store', () => ({
  getConnectivitySnapshot: () => harness.connectivity,
  subscribeConnectivity: () => () => undefined,
}));
vi.mock('../../data/playlistEventsStream', () => ({
  openPlaylistEventsStream: harness.openStream,
}));
vi.mock('./InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../ui', () => ({
  ActionButton: 'ActionButton',
  AppText: 'AppText',
}));

type StreamHandlers = Parameters<typeof openPlaylistEventsStream>[1];

const PLAYLIST = {
  playlistId: 10,
  scope: 'https://music.test::user:1',
  currentRevision: 2,
  focused: true,
  isCollaborative: true,
  onExit: vi.fn(),
};
let stream: StreamHandlers;

async function open(props: Partial<typeof PLAYLIST> = {}) {
  const screen = mount(<PlaylistLiveSyncBanner {...PLAYLIST} {...props} />);
  await vi.advanceTimersByTimeAsync(0);
  return screen;
}

describe('PlaylistLiveSyncBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    harness.connectivity = { status: 'online' };
    harness.openStream.mockReset().mockImplementation(async (_id: number, handlers: StreamHandlers) => {
      stream = handlers;
      return vi.fn();
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not open an SSE stream for non-collaborative personal playlists', async () => {
    const screen = await open({ isCollaborative: false });
    expect(screen.tree).toBeNull();
    expect(harness.openStream).not.toHaveBeenCalled();
  });

  it('refetches the playlist only for a newer revision', async () => {
    const screen = await open();
    expect(queryByTestId(screen.tree, 'playlist-live-badge')).not.toBeNull();
    stream.onMessage({ event: 'updated', revision: 2 } as never);
    expect(harness.invalidateQueries).not.toHaveBeenCalled();
    stream.onMessage({ event: 'updated', revision: 3 } as never);
    expect(harness.invalidateQueries).toHaveBeenCalledOnce();
  });

  it.each([
    [403, wave2Strings.collab.revokedNotice],
    [404, wave2Strings.collab.deletedNotice],
  ])('says that the playlist is out of reach after HTTP %i and does not retry', async (status, notice) => {
    const onExit = vi.fn();
    const screen = await open({ onExit });
    stream.onClosed(new SseHttpError(status, `Playlist events stream rejected with HTTP ${status}`));

    const terminal = byTestId(screen.tree, 'playlist-live-terminal');
    expect(byType(terminal, 'AppText')[0].props.children).toBe(notice);
    expect(harness.announceForAccessibility).toHaveBeenCalledExactlyOnceWith(notice);
    (byTestId(terminal, 'playlist-live-exit').props.onPress as () => void)();
    expect(onExit).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(20_000);
    expect(screen.tree).not.toBeNull();
    expect(harness.openStream).toHaveBeenCalledTimes(1);
  });

  it('stops reconnecting and surfaces error loudly on terminal HTTP 401', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const screen = await open();
    stream.onClosed(new SseHttpError(401, 'Playlist events stream rejected with HTTP 401'));

    expect(byType(screen.tree, 'InlineNotice')[0].props).toMatchObject({
      message: wave2Strings.collab.streamError,
      detail: expect.stringContaining('HTTP 401'),
    });
    expect(errSpy).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(screen.tree).not.toBeNull();
    expect(harness.openStream).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it('shows a failed opening and tries again', async () => {
    harness.openStream.mockRejectedValueOnce(new Error('no session yet'));
    const screen = await open();
    expect(byType(screen.tree, 'InlineNotice')[0].props).toMatchObject({
      message: wave2Strings.collab.streamError,
      detail: expect.stringContaining('no session yet'),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(harness.openStream).toHaveBeenCalledTimes(2);
  });

  it('retries after 5s when the connection drops, and is live again with the first message', async () => {
    const screen = await open();
    stream.onClosed(new Error('network error'));
    expect(byType(screen.tree, 'InlineNotice')[0].props).toMatchObject({
      message: wave2Strings.collab.streamError,
      detail: expect.stringContaining('network error'),
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(harness.openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.openStream).toHaveBeenCalledTimes(2);
    stream.onMessage({ event: 'snapshot', revision: 2 } as never);
    expect(queryByTestId(screen.tree, 'playlist-live-badge')).not.toBeNull();
  });
});
