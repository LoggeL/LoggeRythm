import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import type { HookRuntime } from '../../test/hookRuntime';
import { byTestId, queryByTestId } from '../../test/render';
import StorageCachePanel from './StorageCachePanel';

const mocks = vi.hoisted(() => ({
  runtime: null as unknown,
  metrics: vi.fn(),
}));
const runtime = () => mocks.runtime as HookRuntime;

vi.mock('react', async (original) => {
  const { createHookRuntime } = await import('../../test/hookRuntime');
  const created = createHookRuntime();
  mocks.runtime = created;
  return created.mockReact(await original<typeof import('react')>());
});
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../../data', () => ({ musicQueries: { likes: () => ({ queryKey: ['likes'] }) } }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: undefined, isError: false }) }));
vi.mock('../../offline/autoLikedDownloads', () => ({
  autoLikedProgress: vi.fn(),
  retryAutoLikedFailures: vi.fn(),
  setAutoLikedSettings: vi.fn(),
  useAutoLikedOffline: () => ({ scope: null, hydrated: true, settings: { enabled: false }, status: 'off', failures: [], settingsError: false }),
}));
vi.mock('../../offline/autoMixDownloads', () => ({
  autoMixProgress: vi.fn(),
  retryAutoMixFailures: vi.fn(),
  setAutoMixSettings: vi.fn(),
  useAutoMixOffline: () => ({ scope: null, hydrated: true, settings: { enabled: false }, status: 'off', failures: [], settingsError: false, kept: null }),
}));
const downloaded = new Set(['1', '2', '3']);
vi.mock('../../offline/hooks', () => ({
  useOfflineStorageState: () => ({
    scope: 'account-7',
    downloadedTrackIds: downloaded,
    storageBytes: 15_728_640,
    availableDiskBytes: null,
    transferActive: false,
  }),
}));
vi.mock('../../offline/native', () => ({
  cancelNativeOfflineDownload: vi.fn(),
  clearNativeRollingCache: vi.fn(),
  getNativeOfflineStorageMetrics: mocks.metrics,
  hasNativeOfflineExtension: () => true,
}));
vi.mock('../../offline/downloadSettings', () => ({
  hydrateWifiOnlyDownloads: vi.fn(async () => false),
  setWifiOnlyDownloads: vi.fn(),
  useWifiOnlyDownloads: () => false,
}));
vi.mock('../../player/player', () => ({ default: { clearCache: vi.fn() } }));

const MB = 1024 * 1024;

describe('StorageCachePanel storage usage', () => {
  beforeEach(() => {
    runtime().reset();
    mocks.metrics.mockReset();
  });

  it('names a failed reading with its cause and shows the usage after a retry', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.metrics.mockRejectedValueOnce(new Error('storage index is locked'));
    runtime().render(StorageCachePanel);
    await runtime().settle();

    const failed = runtime().render(StorageCachePanel);
    const notice = byTestId(failed, 'profile-storage-metrics-error');
    expect(notice.props).toMatchObject({
      tone: 'danger',
      message: strings.profile.storageMetricsFailed,
      detail: 'storage index is locked',
    });
    expect(queryByTestId(failed, 'profile-storage-cache-usage')).toBeNull();
    expect(logged).toHaveBeenCalledOnce();

    mocks.metrics.mockResolvedValueOnce({
      scopeTrackCount: 3,
      scopeBytes: 15 * MB,
      availableDiskBytes: 100 * MB,
      rollingCacheBytes: 40 * MB,
      rollingCacheMaxBytes: 500 * MB,
      rollingCacheEntryCount: 12,
    });
    (notice.props.retry as { onRetry: () => void }).onRetry();
    runtime().render(StorageCachePanel);
    await runtime().settle();

    const recovered = runtime().render(StorageCachePanel);
    expect(queryByTestId(recovered, 'profile-storage-metrics-error')).toBeNull();
    expect(byTestId(recovered, 'profile-storage-cache-usage').props.children)
      .toBe(strings.profile.streamCacheUsage('40,0 MB', '500,0 MB'));
    expect(mocks.metrics).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
