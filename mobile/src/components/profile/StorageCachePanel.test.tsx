import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { byTestId } from '../../test/render';
import StorageCachePanel, { formatStorageBytes } from './StorageCachePanel';

const mocks = vi.hoisted(() => ({
  wifiOnly: false,
  clearCache: vi.fn(async () => undefined),
  setWifiOnly: vi.fn(async () => undefined),
  hydrateWifiOnly: vi.fn(async () => false),
  announce: vi.fn(),
  stateSetters: [] as ReturnType<typeof vi.fn>[],
  autoLiked: {
    scope: 'https://music.example.test::user:7' as string | null,
    hydrated: true,
    settings: { enabled: false },
    status: 'off',
    failures: [] as { trackId: string; code: string }[],
    settingsError: false,
  },
  likes: undefined as { id: string }[] | undefined,
  setAutoLiked: vi.fn(async () => undefined),
  retryAutoLiked: vi.fn(async () => undefined),
  autoMix: {
    scope: 'https://music.example.test::user:7' as string | null,
    hydrated: true,
    settings: { enabled: false },
    status: 'off',
    failures: [] as { trackId: string; code: string }[],
    settingsError: false,
    kept: null as null | { savedAt: string; sources: { key: string; shelves: { key: string; tracks: { id: string }[] }[] }[] },
  },
  setAutoMix: vi.fn(async () => undefined),
  retryAutoMix: vi.fn(async () => undefined),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  let idx = 0;
  return {
    ...actual,
    default: actual,
    useEffect: vi.fn(),
    useMemo: <T,>(factory: () => T): T => factory(),
    useState: (initial: unknown) => {
      const setter = vi.fn();
      mocks.stateSetters[idx++] = setter;
      return [initial, setter];
    },
  };
});
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: mocks.announce },
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../../data', () => ({
  musicQueries: { likes: (scope: string) => ({ queryKey: ['likes', scope] }) },
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mocks.likes, isError: false }),
}));
vi.mock('../../offline/autoLikedDownloads', () => {
  return {
    autoLikedProgress: (downloaded: ReadonlySet<string>, likes: { id: string }[]) => ({
      offline: likes.filter((like) => downloaded.has(like.id)).length,
      total: likes.length,
    }),
    retryAutoLikedFailures: mocks.retryAutoLiked,
    setAutoLikedSettings: mocks.setAutoLiked,
    useAutoLikedOffline: () => mocks.autoLiked,
  };
});
vi.mock('../../offline/autoMixDownloads', () => ({
  autoMixProgress: (
    downloaded: ReadonlySet<string>,
    kept: { sources: { shelves: { tracks: { id: string }[] }[] }[] },
  ) => {
    const ids = new Set(kept.sources.flatMap((source) =>
      source.shelves.flatMap((shelf) => shelf.tracks.map((track) => track.id))));
    return { offline: [...ids].filter((id) => downloaded.has(id)).length, total: ids.size };
  },
  retryAutoMixFailures: mocks.retryAutoMix,
  setAutoMixSettings: mocks.setAutoMix,
  useAutoMixOffline: () => mocks.autoMix,
}));
vi.mock('../../offline/hooks', () => ({
  useOfflineDownloads: () => ({
    scope: 'https://music.example.test::user:7',
    downloadedTrackIds: new Set(['1', '2', '3']),
    storageBytes: 15_728_640,
    availableDiskBytes: 2_147_483_648,
    progress: null,
  }),
}));
vi.mock('../../offline/native', () => ({
  cancelNativeOfflineDownload: vi.fn(async () => true),
  clearNativeRollingCache: vi.fn(async () => ({ bytesBefore: 0, bytesAfter: 0, resourcesRemoved: 0, verified: true })),
  getNativeOfflineStorageMetrics: vi.fn(async () => null),
  hasNativeOfflineExtension: () => false,
}));
vi.mock('../../offline/downloadSettings', () => ({
  hydrateWifiOnlyDownloads: mocks.hydrateWifiOnly,
  setWifiOnlyDownloads: mocks.setWifiOnly,
  useWifiOnlyDownloads: () => mocks.wifiOnly,
}));
vi.mock('../../player/player', () => ({
  default: { clearCache: mocks.clearCache },
}));

describe('StorageCachePanel', () => {
  beforeEach(() => {
    mocks.wifiOnly = false;
    mocks.stateSetters = [];
    mocks.autoLiked.settings = { enabled: false };
    mocks.autoLiked.failures = [];
    mocks.likes = undefined;
    mocks.autoMix.settings = { enabled: false };
    mocks.autoMix.failures = [];
    mocks.autoMix.status = 'off';
    mocks.autoMix.kept = null;
    vi.clearAllMocks();
  });

  it('formats byte counts clearly across units', () => {
    expect(formatStorageBytes(0)).toBe('0 B');
    expect(formatStorageBytes(512)).toBe('512 B');
    expect(formatStorageBytes(1024 * 1024 * 15)).toBe('15.0 MB');
    expect(formatStorageBytes(1024 * 1024 * 1024 * 2)).toBe('2.00 GB');
  });

  it('displays downloads footprint, toggles Wi-Fi-only, and clears stream cache', async () => {
    const tree = StorageCachePanel();
    expect(byTestId(tree, 'profile-storage-downloads-summary').props.children).toBe(
      strings.profile.storageDownloadsSummary(3, '15.0 MB'),
    );
    expect(byTestId(tree, 'profile-storage-free-space').props.children).toBe(
      strings.profile.storageFreeSpace('2.00 GB'),
    );

    const wifiSwitch = byTestId(tree, 'profile-storage-wifi-only');
    (wifiSwitch.props.onValueChange as (next: boolean) => void)(true);
    await vi.waitFor(() => expect(mocks.setWifiOnly).toHaveBeenCalledExactlyOnceWith(true));

    const clearBtn = byTestId(tree, 'profile-storage-clear-cache');
    (clearBtn.props.onPress as () => void)();
    await vi.waitFor(() => expect(mocks.clearCache).toHaveBeenCalledOnce());
    expect(mocks.announce).toHaveBeenCalledWith(strings.profile.streamCacheCleared);
  });

  it('enables auto-offline liked songs from the storage settings', async () => {
    const tree = StorageCachePanel();
    expect(() => byTestId(tree, 'profile-storage-auto-liked-progress')).toThrow();
    const toggle = byTestId(tree, 'profile-storage-auto-liked-toggle');
    expect(toggle.props.value).toBe(false);
    (toggle.props.onValueChange as (next: boolean) => void)(true);
    await vi.waitFor(() => expect(mocks.setAutoLiked).toHaveBeenCalledExactlyOnceWith(
      'https://music.example.test::user:7',
      { enabled: true },
    ));
  });

  it('shows liked-song coverage and failures when enabled, with no separate Wi-Fi switch', () => {
    mocks.autoLiked.settings = { enabled: true };
    mocks.autoLiked.failures = [{ trackId: '9', code: 'http-404' }];
    mocks.likes = [{ id: '1' }, { id: '2' }, { id: '9' }];
    const tree = StorageCachePanel();
    expect(byTestId(tree, 'profile-storage-auto-liked-progress').props.children).toBe(
      strings.profile.autoLikedProgress(2, 3),
    );
    // Auto-offline follows the global "Nur über WLAN herunterladen" switch.
    expect(() => byTestId(tree, 'profile-storage-auto-liked-wifi-only')).toThrow();
    const notice = byTestId(tree, 'profile-storage-auto-liked-failed');
    expect(notice.props.message).toBe(strings.profile.autoLikedFailed(1));
  });

  it('enables "Mixe offline halten" next to the liked-songs toggle, default off', async () => {
    const tree = StorageCachePanel();
    expect(() => byTestId(tree, 'profile-storage-auto-mixes-progress')).toThrow();
    const toggle = byTestId(tree, 'profile-storage-auto-mixes-toggle');
    expect(toggle.props.value).toBe(false);
    (toggle.props.onValueChange as (next: boolean) => void)(true);
    await vi.waitFor(() => expect(mocks.setAutoMix).toHaveBeenCalledExactlyOnceWith(
      'https://music.example.test::user:7',
      { enabled: true },
    ));
  });

  it('shows "x von y Mix-Titeln offline", the Wi-Fi wait and failures when enabled', () => {
    mocks.autoMix.settings = { enabled: true };
    mocks.autoMix.status = 'waiting-for-wifi';
    mocks.autoMix.failures = [{ trackId: '8', code: 'http-404' }];
    mocks.autoMix.kept = {
      savedAt: '2026-12-01T10:00:00.000Z',
      sources: [
        { key: 'personal', shelves: [{ key: 'on-repeat', tracks: [{ id: '1' }, { id: '8' }] }] },
        { key: 'mixes:weekly', shelves: [{ key: 'weekly', tracks: [{ id: '2' }, { id: '1' }, { id: '9' }] }] },
      ],
    };
    const tree = StorageCachePanel();
    expect(byTestId(tree, 'profile-storage-auto-mixes-progress').props.children).toBe(
      strings.profile.autoMixProgress(2, 4),
    );
    expect(byTestId(tree, 'profile-storage-auto-mixes-status').props.children).toBe(
      strings.profile.autoMixWaitingForWifi,
    );
    expect(byTestId(tree, 'profile-storage-auto-mixes-failed').props.message).toBe(
      strings.profile.autoMixFailed(1),
    );
  });
});
