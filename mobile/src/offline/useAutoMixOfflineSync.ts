import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { HomeShelf } from '../api/types';
import { musicQueries } from '../data';
import {
  getAutoMixSnapshot,
  hydrateAutoMixSettings,
  requestAutoMixSync,
  useAutoMixOffline,
  type MixSourceInput,
  type MixSyncSources,
} from './autoMixDownloads';
import { useWifiOnlyDownloads } from './downloadSettings';
import { useOfflineManifestState } from './hooks';

function reportSyncFailure(error: unknown): void {
  // The runner already marked the store as failed (shown in the storage settings).
  console.error('[LoggeRythm] Auto-offline mixes sync rejected:', error);
}

/**
 * The mix sources exactly as Home loads them (same query keys, so Home and this driver share one
 * cache entry and one server draw): the personal mixes plus every Home mix shelf, with the
 * "Top Hits" stand-in when all of them came back empty. A source that has not loaded is `null`,
 * so the runner keeps its previous tracks instead of treating the mix as gone.
 */
export function mixSyncSources(
  personal: readonly HomeShelf[] | undefined,
  mixKeys: readonly string[] | undefined,
  parts: readonly (readonly HomeShelf[] | undefined)[],
  needsTop: boolean,
  top: readonly HomeShelf[] | undefined,
): MixSyncSources {
  const sources: MixSourceInput[] = [{ key: 'personal', shelves: personal ?? null }];
  if (mixKeys === undefined) return { sources, retainUnlisted: true };
  mixKeys.forEach((key, index) => {
    sources.push({ key: `mixes:${key}`, shelves: parts[index] ?? null });
  });
  if (needsTop) sources.push({ key: 'mixes:top', shelves: top ?? null });
  return { sources, retainUnlisted: false };
}

interface MixPartsResult {
  data: (HomeShelf[] | undefined)[];
  allEmpty: boolean;
}

function combineMixParts(
  results: readonly { data: HomeShelf[] | undefined; isSuccess: boolean }[],
): MixPartsResult {
  return {
    data: results.map((result) => result.data),
    allEmpty: results.every((result) => result.isSuccess && result.data?.length === 0),
  };
}

/**
 * App-level driver for "Mixe offline halten": hydrates the per-account setting and re-plans
 * whenever a mix, the offline manifest, the setting, the global Wi-Fi-only setting or the network
 * changes.
 */
export function useAutoMixOfflineSync(accountScope: string): void {
  const auto = useAutoMixOffline();
  const offline = useOfflineManifestState();
  const wifiOnly = useWifiOnlyDownloads();
  const enabled = auto.hydrated && auto.scope === accountScope && auto.settings.enabled;

  const personal = useQuery({ ...musicQueries.personalMixes(accountScope), enabled });
  const index = useQuery({ ...musicQueries.shelfKeys(accountScope, 'mixes'), enabled });
  const keys = index.data;
  const parts = useQueries({
    queries: (keys ?? []).map((key) => ({
      ...musicQueries.shelfItems(accountScope, 'mixes', key),
      enabled,
    })),
    combine: combineMixParts,
  });
  const needsTop = index.isSuccess && parts.allEmpty;
  const top = useQuery({
    ...musicQueries.shelfItems(accountScope, 'mixes', 'top'),
    enabled: enabled && needsTop,
  });

  // Keyed by content: a pass publishes status changes that re-render this hook, and a new array
  // identity for unchanged mixes must not start another pass.
  const current = enabled
    ? mixSyncSources(personal.data, keys, parts.data, needsTop, top.data)
    : null;
  const signature = JSON.stringify(current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sources = useMemo(() => current, [signature]);

  useEffect(() => {
    void hydrateAutoMixSettings(accountScope).catch((error: unknown) => {
      // Surfaced as `settingsError` in the storage settings.
      console.error('[LoggeRythm] Failed to read the auto-offline mixes setting:', error);
    });
  }, [accountScope]);

  useEffect(() => {
    if (!auto.hydrated || auto.scope !== accountScope) return;
    if (!offline.hydrated || offline.scope !== accountScope) return;
    void requestAutoMixSync(accountScope, sources).catch(reportSyncFailure);
  }, [
    accountScope,
    auto.hydrated,
    auto.scope,
    auto.settings,
    sources,
    offline.hydrated,
    offline.scope,
    offline.manifest,
    wifiOnly,
  ]);

  // Wi-Fi coming back resumes a pass that was waiting for it.
  useEffect(() => {
    if (!enabled) return undefined;
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;
    void import('@react-native-community/netinfo').then((mod) => {
      if (cancelled) return;
      unsubscribe = mod.default.addEventListener((net) => {
        if (
          (net.type === 'wifi' || net.type === 'ethernet')
          && getAutoMixSnapshot().status === 'waiting-for-wifi'
        ) {
          void requestAutoMixSync(accountScope, sources).catch(reportSyncFailure);
        }
      });
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [accountScope, enabled, sources]);
}
