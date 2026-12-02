import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refreshBrowseTree: vi.fn(async (_change?: string) => undefined),
  recordBackgroundDiagnostic: vi.fn(async () => true),
  reportPlayerNotice: vi.fn(),
}));

vi.mock('../player/browseTree', () => ({ refreshBrowseTree: mocks.refreshBrowseTree }));
vi.mock('../player/nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.recordBackgroundDiagnostic }));
vi.mock('../player/notices', () => ({ reportPlayerNotice: mocks.reportPlayerNotice }));

const { refreshMixAutoBrowse } = await import('./mixBrowseRefresh');

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('refreshMixAutoBrowse', () => {
  it('republishes only the mix nodes', async () => {
    await refreshMixAutoBrowse();
    expect(mocks.refreshBrowseTree).toHaveBeenCalledExactlyOnceWith('mixes');
    expect(mocks.recordBackgroundDiagnostic).not.toHaveBeenCalled();
  });

  it('records a failure after the background sync in the outbox and shows no notice', async () => {
    mocks.refreshBrowseTree.mockRejectedValueOnce(new Error('Daypart mix: GET /api/home/daypart-mix returned 400'));
    await expect(refreshMixAutoBrowse()).resolves.toBeUndefined();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledExactlyOnceWith(
      'auto-browse-mix-sync-refresh-failed',
      { message: 'Error: Daypart mix: GET /api/home/daypart-mix returned 400' },
    );
    expect(mocks.reportPlayerNotice).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledOnce();
  });
});
