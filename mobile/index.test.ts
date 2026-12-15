import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  registerHeadlessTask: vi.fn(),
  registerRootComponent: vi.fn(),
  registerBackgroundEventHandler: vi.fn(),
  hydrateApiBaseFromStoredSession: vi.fn(async () => 'https://music.example.test'),
  drainDurablePlaybackEvents: vi.fn(async () => ({ claimed: 0, completed: 0, retried: 0 })),
  handleBackgroundPlaybackEvent: vi.fn(async () => undefined),
  runDiagnosticsUploadHeadlessTask: vi.fn(async () => undefined),
  runReleaseNotifyHeadlessTask: vi.fn(async () => undefined),
  runInboxNotifyHeadlessTask: vi.fn(async () => undefined),
}));

vi.mock('react-native', () => ({
  AppRegistry: { registerHeadlessTask: mocks.registerHeadlessTask },
}));
vi.mock('expo', () => ({ registerRootComponent: mocks.registerRootComponent }));
vi.mock('./App', () => ({ default: function TestApp() {} }));
vi.mock('./src/player/player', () => ({
  default: { registerBackgroundEventHandler: mocks.registerBackgroundEventHandler },
}));
vi.mock('./src/player/controller', () => ({
  drainDurablePlaybackEvents: mocks.drainDurablePlaybackEvents,
  handleBackgroundPlaybackEvent: mocks.handleBackgroundPlaybackEvent,
}));
vi.mock('./src/diagnostics/diagnosticsRuntime', () => ({
  runDiagnosticsUploadHeadlessTask: mocks.runDiagnosticsUploadHeadlessTask,
}));
vi.mock('./src/notifications/releaseNotifyRuntime', () => ({
  RELEASE_NOTIFY_HEADLESS_TASK: 'LoggeRythmReleaseNotify',
  runReleaseNotifyHeadlessTask: mocks.runReleaseNotifyHeadlessTask,
}));
vi.mock('./src/notifications/inboxNotifyRuntime', () => ({
  INBOX_NOTIFY_HEADLESS_TASK: 'LoggeRythmInboxNotify',
  runInboxNotifyHeadlessTask: mocks.runInboxNotifyHeadlessTask,
}));
vi.mock('./src/api/client', () => ({
  hydrateApiBaseFromStoredSession: mocks.hydrateApiBaseFromStoredSession,
}));

describe('mobile entry point', () => {
  it('registers the exact durable playback headless task before the app', async () => {
    await import('./index');

    expect(mocks.registerHeadlessTask).toHaveBeenCalledTimes(5);
    expect(mocks.registerHeadlessTask.mock.calls[4]?.[0]).toBe('LoggeRythmWifiDownload');
    expect(mocks.registerHeadlessTask.mock.calls[0]?.[0]).toBe('LoggeRythmPlaybackEventDrain');
    const provider = mocks.registerHeadlessTask.mock.calls[0]?.[1] as () => () => Promise<void>;
    await provider()();
    expect(mocks.hydrateApiBaseFromStoredSession).toHaveBeenCalledOnce();
    expect(mocks.drainDurablePlaybackEvents).toHaveBeenCalledOnce();
    mocks.drainDurablePlaybackEvents.mockRejectedValueOnce(
      new Error('private headless diagnostic'),
    );
    await expect(provider()()).resolves.toBeUndefined();
    expect(mocks.hydrateApiBaseFromStoredSession).toHaveBeenCalledTimes(2);
    expect(mocks.drainDurablePlaybackEvents).toHaveBeenCalledTimes(2);
    expect(mocks.registerBackgroundEventHandler).toHaveBeenCalledOnce();
    const backgroundFactory = mocks.registerBackgroundEventHandler.mock.calls[0]?.[0] as
      () => (event: unknown) => Promise<void>;
    await backgroundFactory()({ type: 'playback-error' });
    expect(mocks.hydrateApiBaseFromStoredSession).toHaveBeenCalledTimes(3);
    expect(mocks.handleBackgroundPlaybackEvent).toHaveBeenCalledOnce();
    expect(mocks.registerRootComponent).toHaveBeenCalledOnce();
    expect(mocks.registerHeadlessTask.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.registerRootComponent.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it('registers the diagnostics upload headless task, which propagates failures to native', async () => {
    await import('./index');

    const call = mocks.registerHeadlessTask.mock.calls.find(
      ([name]) => name === 'LoggeRythmDiagnosticsUpload',
    );
    expect(call).toBeDefined();
    expect(mocks.registerHeadlessTask.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.registerRootComponent.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    const task = (call?.[1] as () => (data: unknown) => Promise<void>)();
    await task({ runId: 'run-1' });
    expect(mocks.runDiagnosticsUploadHeadlessTask).toHaveBeenCalledWith({ runId: 'run-1' });
    const failure = new Error('upload failed');
    mocks.runDiagnosticsUploadHeadlessTask.mockRejectedValueOnce(failure);
    await expect(task({ runId: 'run-2' })).rejects.toBe(failure);
  });

  it('registers the release notification headless task, which propagates failures', async () => {
    await import('./index');

    const call = mocks.registerHeadlessTask.mock.calls.find(
      ([name]) => name === 'LoggeRythmReleaseNotify',
    );
    expect(call).toBeDefined();
    const task = (call?.[1] as () => (data: unknown) => Promise<void>)();
    await task({ runId: 'run-9' });
    expect(mocks.runReleaseNotifyHeadlessTask).toHaveBeenCalledWith({ runId: 'run-9' });
    const failure = new Error('radar failed');
    mocks.runReleaseNotifyHeadlessTask.mockRejectedValueOnce(failure);
    await expect(task({ runId: 'run-10' })).rejects.toBe(failure);
  });

  it('registers the inbox notification headless task, which propagates failures', async () => {
    await import('./index');

    const call = mocks.registerHeadlessTask.mock.calls.find(
      ([name]) => name === 'LoggeRythmInboxNotify',
    );
    expect(call).toBeDefined();
    const task = (call?.[1] as () => (data: unknown) => Promise<void>)();
    await task({ runId: 'run-11' });
    expect(mocks.runInboxNotifyHeadlessTask).toHaveBeenCalledWith({ runId: 'run-11' });
    const failure = new Error('inbox failed');
    mocks.runInboxNotifyHeadlessTask.mockRejectedValueOnce(failure);
    await expect(task({ runId: 'run-12' })).rejects.toBe(failure);
  });
});
