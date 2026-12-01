import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  addEventListener: vi.fn(),
  remove: vi.fn(),
  hasSession: vi.fn(async () => true),
  captureSessionGuard: vi.fn(async () => () => true),
  enqueueDiagnosticsUpload: vi.fn(async () => true),
  hydrateApiBaseFromStoredSession: vi.fn(async () => 'https://music.example.test'),
  getPlaybackSettings: vi.fn(),
  uploadDiagnosticEvents: vi.fn(),
  invalidateQueries: vi.fn(),
  getDiagnosticsConsent: vi.fn(),
  setDiagnosticsConsent: vi.fn(),
  readDiagnosticsOutbox: vi.fn(),
  acknowledgeDiagnosticsOutbox: vi.fn(),
  clearDiagnosticsOutbox: vi.fn(async () => true),
  finishDiagnosticsUploadRun: vi.fn(async () => true),
}));

vi.mock('react-native', () => ({ AppState: { addEventListener: mocks.addEventListener } }));
vi.mock('../api/client', () => ({
  hasSession: mocks.hasSession,
  captureSessionGuard: mocks.captureSessionGuard,
  hydrateApiBaseFromStoredSession: mocks.hydrateApiBaseFromStoredSession,
}));
vi.mock('../api/endpoints', () => ({
  getPlaybackSettings: mocks.getPlaybackSettings,
  uploadDiagnosticEvents: mocks.uploadDiagnosticEvents,
}));
vi.mock('../data', () => ({
  musicQueryClient: { invalidateQueries: mocks.invalidateQueries },
  queryKeys: { profile: { privateRoot: () => ['music', 'profile', 'private'] } },
}));
vi.mock('../player/nativeAudioCraft', () => ({
  getDiagnosticsConsent: mocks.getDiagnosticsConsent,
  setDiagnosticsConsent: mocks.setDiagnosticsConsent,
  readDiagnosticsOutbox: mocks.readDiagnosticsOutbox,
  acknowledgeDiagnosticsOutbox: mocks.acknowledgeDiagnosticsOutbox,
  clearDiagnosticsOutbox: mocks.clearDiagnosticsOutbox,
  enqueueDiagnosticsUpload: mocks.enqueueDiagnosticsUpload,
  finishDiagnosticsUploadRun: mocks.finishDiagnosticsUploadRun,
}));

const {
  deleteDiagnosticsEverywhere,
  requestDiagnosticsUpload,
  runDiagnosticsUploadHeadlessTask,
  startDiagnosticsForegroundUploads,
} = await import('./diagnosticsRuntime');
const { ApiError } = await import('../api/error');

const wireEvent = {
  event_id: '00000000-0000-4000-8000-000000000001',
  created_at_ms: 1_790_000_000_000,
  kind: 'smart',
  code: 'smart-align-no-match',
  detail: { max_lag_frames: 800 },
  from_track_id: null,
  to_track_id: null,
  app_version: '1.0.36 (136)',
  device_model: 'Test Phone',
  android_sdk: 35,
};

describe('diagnostics runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getDiagnosticsConsent.mockResolvedValue({ transitions: true, audioPerformance: false, includeTracks: false });
    mocks.readDiagnosticsOutbox.mockReset();
    mocks.uploadDiagnosticEvents.mockReset();
    mocks.readDiagnosticsOutbox
      .mockResolvedValueOnce({ token: 'token-1', events: [wireEvent] })
      .mockResolvedValue({ token: null, events: [] });
    mocks.acknowledgeDiagnosticsOutbox.mockResolvedValue(1);
    mocks.uploadDiagnosticEvents.mockResolvedValue({ accepted: 1, duplicates: 0 });
  });

  it('headless task hydrates the session, uploads and reports done to the waiting worker', async () => {
    await runDiagnosticsUploadHeadlessTask({ runId: 'run-1' });
    expect(mocks.hydrateApiBaseFromStoredSession).toHaveBeenCalledOnce();
    expect(mocks.uploadDiagnosticEvents).toHaveBeenCalledWith([wireEvent]);
    expect(mocks.acknowledgeDiagnosticsOutbox).toHaveBeenCalledWith('token-1');
    expect(mocks.finishDiagnosticsUploadRun).toHaveBeenCalledExactlyOnceWith('run-1', 'done');
  });

  it('headless task reports retry when the server asks to come back later', async () => {
    mocks.uploadDiagnosticEvents.mockRejectedValueOnce(new ApiError(422, '{"detail":"bad"}', 'invalid'));
    await runDiagnosticsUploadHeadlessTask({ runId: 'run-2' });
    expect(mocks.acknowledgeDiagnosticsOutbox).not.toHaveBeenCalled();
    expect(mocks.finishDiagnosticsUploadRun).toHaveBeenCalledExactlyOnceWith('run-2', 'retry');
  });

  it('headless task propagates failures: logs, reports retry and rethrows', async () => {
    const failure = new Error('outbox read failed');
    mocks.readDiagnosticsOutbox.mockReset();
    mocks.readDiagnosticsOutbox.mockRejectedValueOnce(failure);
    await expect(runDiagnosticsUploadHeadlessTask({ runId: 'run-3' })).rejects.toBe(failure);
    expect(mocks.finishDiagnosticsUploadRun).toHaveBeenCalledExactlyOnceWith('run-3', 'retry');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Background diagnostics upload failed'), failure);
  });

  it('headless task without a run id throws', async () => {
    await expect(runDiagnosticsUploadHeadlessTask({})).rejects.toThrow(/runId/);
    expect(mocks.finishDiagnosticsUploadRun).not.toHaveBeenCalled();
  });

  it('uploads when the app returns to the foreground until unsubscribed', async () => {
    mocks.addEventListener.mockReturnValue({ remove: mocks.remove });
    const stop = startDiagnosticsForegroundUploads();
    const listener = mocks.addEventListener.mock.calls[0]?.[1] as (state: string) => void;
    listener('background');
    expect(mocks.getDiagnosticsConsent).not.toHaveBeenCalled();
    listener('active');
    // wait for the whole pass (ack, then the empty read) so it does not overlap the next test
    await vi.waitFor(() => expect(mocks.readDiagnosticsOutbox).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.acknowledgeDiagnosticsOutbox).toHaveBeenCalledWith('token-1');
    stop();
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  it('a 403 invalidates the cached account settings so the toggles show the server state', async () => {
    mocks.uploadDiagnosticEvents.mockRejectedValueOnce(new ApiError(403, 'consent', 'forbidden'));
    mocks.getPlaybackSettings.mockResolvedValueOnce({ crossfade_enabled: false, crossfade_duration_sec: 0 });
    mocks.setDiagnosticsConsent.mockResolvedValueOnce({ transitions: false, audioPerformance: false, includeTracks: false });
    await runDiagnosticsUploadHeadlessTask({ runId: 'run-4' });
    const predicate = mocks.invalidateQueries.mock.calls[0]?.[0].predicate as (query: { queryKey: unknown[] }) => boolean;
    expect(predicate({ queryKey: ['music', 'profile', 'private', 'scope', 'settings'] })).toBe(true);
    expect(predicate({ queryKey: ['music', 'profile', 'private', 'scope', 'stats'] })).toBe(false);
    expect(mocks.finishDiagnosticsUploadRun).toHaveBeenCalledExactlyOnceWith('run-4', 'done');
  });

  it('a foreground pass that ends in retry is handed to WorkManager', async () => {
    mocks.uploadDiagnosticEvents.mockRejectedValueOnce(new ApiError(0, '', 'network down'));
    requestDiagnosticsUpload('foreground');
    await vi.waitFor(() => expect(mocks.enqueueDiagnosticsUpload).toHaveBeenCalledOnce());
    expect(mocks.acknowledgeDiagnosticsOutbox).not.toHaveBeenCalled();
  });

  it('a foreground pass that fails is logged and handed to WorkManager', async () => {
    const failure = new Error('outbox read failed');
    mocks.readDiagnosticsOutbox.mockReset();
    mocks.readDiagnosticsOutbox.mockRejectedValueOnce(failure);
    requestDiagnosticsUpload('settings-sync');
    await vi.waitFor(() => expect(mocks.enqueueDiagnosticsUpload).toHaveBeenCalledOnce());
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('(settings-sync) failed'), failure);
  });

  it('a successful foreground pass schedules nothing; a failed scheduling is logged', async () => {
    requestDiagnosticsUpload('foreground');
    await vi.waitFor(() => expect(mocks.acknowledgeDiagnosticsOutbox).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.enqueueDiagnosticsUpload).not.toHaveBeenCalled();

    mocks.readDiagnosticsOutbox.mockReset();
    mocks.readDiagnosticsOutbox.mockRejectedValueOnce(new Error('read failed'));
    mocks.enqueueDiagnosticsUpload.mockRejectedValueOnce(new Error('WorkManager unavailable'));
    requestDiagnosticsUpload('foreground');
    await vi.waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('scheduling the background retry failed'),
        expect.objectContaining({ message: 'WorkManager unavailable' }),
      ),
    );
  });

  it('deletes everywhere: local outbox first, then the server, after an in-flight POST', async () => {
    const order: string[] = [];
    let release!: () => void;
    mocks.uploadDiagnosticEvents.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            order.push('POST resolved');
            resolve({ accepted: 1, duplicates: 0 });
          };
        }),
    );
    mocks.clearDiagnosticsOutbox.mockImplementationOnce(async () => {
      order.push('local clear');
      return true;
    });
    requestDiagnosticsUpload('settings-sync');
    await vi.waitFor(() => expect(mocks.uploadDiagnosticEvents).toHaveBeenCalledOnce());
    const deleteOnServer = vi.fn(async () => {
      order.push('DELETE');
      return { deleted: 3 };
    });
    const deletion = deleteDiagnosticsEverywhere(deleteOnServer);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([]);
    release();
    await expect(deletion).resolves.toEqual({ deleted: 3 });
    expect(order).toEqual(['POST resolved', 'local clear', 'DELETE']);
  });

  it('a failed local clear never asks the server to delete', async () => {
    mocks.clearDiagnosticsOutbox.mockRejectedValueOnce(new Error('outbox not deletable'));
    const deleteOnServer = vi.fn(async () => ({ deleted: 0 }));
    await expect(deleteDiagnosticsEverywhere(deleteOnServer)).rejects.toThrow('outbox not deletable');
    expect(deleteOnServer).not.toHaveBeenCalled();
  });
});
