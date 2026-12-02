import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refreshBrowseTree: vi.fn(async (_change?: string) => undefined),
  recordBackgroundDiagnostic: vi.fn(async () => true),
  reportPlayerNotice: vi.fn(),
}));

vi.mock('../player/browseTree', () => ({ refreshBrowseTree: mocks.refreshBrowseTree }));
vi.mock('../player/nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.recordBackgroundDiagnostic }));
vi.mock('../player/notices', () => ({ reportPlayerNotice: mocks.reportPlayerNotice }));

const { refreshAutoBrowseAfterHiddenChange } = await import('./autoBrowse');

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('refreshAutoBrowseAfterHiddenChange', () => {
  it('republishes the car’s mix nodes, where the personal mixes and the Tagesmix are inlined', async () => {
    await refreshAutoBrowseAfterHiddenChange();
    expect(mocks.refreshBrowseTree).toHaveBeenCalledExactlyOnceWith('mixes');
  });

  it('records a failed republish in the diagnostics outbox and never rejects the hide', async () => {
    mocks.refreshBrowseTree.mockRejectedValueOnce(new Error('Personal mixes: HTTP 503'));
    await expect(refreshAutoBrowseAfterHiddenChange()).resolves.toBeUndefined();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledExactlyOnceWith(
      'auto-browse-hidden-refresh-failed',
      { message: 'Error: Personal mixes: HTTP 503' },
    );
    expect(mocks.reportPlayerNotice).not.toHaveBeenCalled();
  });
});
