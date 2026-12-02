import {
  RELEASE_RADAR_SEEN_PREFIX,
  releaseRadarSeenStorageKey,
  waitForReleaseRadarSeenWrites,
} from './releaseRadar';
import {
  RELEASE_NOTIFY_STATE_PREFIX,
  releaseNotifyStorageKey,
} from '../notifications/releaseNotify';
import {
  INBOX_NOTIFY_STATE_PREFIX,
  inboxNotifyStorageKey,
} from '../notifications/inboxNotify';
import {
  NAVIGATION_STATE_PREFIX,
  navigationStateStorageKey,
  waitForNavigationStateWrites,
} from '../navigationPersistence';
import {
  OFFLINE_LYRICS_PREFIX,
  offlineLyricsStorageKey,
  waitForOfflineLyricsWrites,
} from '../offline/lyricsCache';
import {
  LEGACY_QUERY_CACHE_PREFIXES,
  QUERY_CACHE_PREFIX,
  legacyQueryCacheStorageKeys,
  queryCacheStorageKey,
  waitForQueryCacheWrites,
} from './queryPersistence';

export interface AccountScopedStorage {
  getAllKeys(): Promise<readonly string[]>;
  removeItem(key: string): Promise<void>;
}

const RECENT_SEARCH_PREFIX = 'lr.recent-searches.v1:';

function normalizedAccountScope(accountScope: string): string {
  const normalized = accountScope.trim();
  if (normalized.length === 0) {
    throw new Error('Account storage scope must not be empty');
  }
  return normalized;
}

export function recentSearchStorageKey(accountScope: string): string {
  return `${RECENT_SEARCH_PREFIX}${encodeURIComponent(normalizedAccountScope(accountScope))}`;
}

export function accountScopedStorageKeys(accountScope: string): readonly string[] {
  return [
    recentSearchStorageKey(accountScope),
    releaseRadarSeenStorageKey(accountScope),
    releaseNotifyStorageKey(accountScope),
    inboxNotifyStorageKey(accountScope),
    navigationStateStorageKey(accountScope),
    queryCacheStorageKey(accountScope),
    offlineLyricsStorageKey(accountScope),
    ...legacyQueryCacheStorageKeys(accountScope),
  ];
}

/**
 * Remove every non-query account-scoped value before another account can use
 * the process. Keep this registry explicit so new persisted feature state has
 * one auditable logout/deletion boundary.
 */
export async function clearAccountScopedStorage(
  storage: AccountScopedStorage,
  accountScope: string | null,
): Promise<void> {
  await Promise.all([
    waitForReleaseRadarSeenWrites(accountScope),
    waitForNavigationStateWrites(accountScope),
    waitForQueryCacheWrites(accountScope),
    waitForOfflineLyricsWrites(accountScope),
  ]);
  const keys = accountScope === null
    ? (await storage.getAllKeys()).filter(
        (key) =>
          key.startsWith(RECENT_SEARCH_PREFIX) ||
          key.startsWith(RELEASE_RADAR_SEEN_PREFIX) ||
          key.startsWith(RELEASE_NOTIFY_STATE_PREFIX) ||
          key.startsWith(INBOX_NOTIFY_STATE_PREFIX) ||
          key.startsWith(NAVIGATION_STATE_PREFIX) ||
          key.startsWith(QUERY_CACHE_PREFIX) ||
          LEGACY_QUERY_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
          key.startsWith(OFFLINE_LYRICS_PREFIX),
      )
    : accountScopedStorageKeys(accountScope);
  await Promise.all(keys.map((key) => storage.removeItem(key)));
}
