import { useIsMutating, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { Track } from '../api/types';
import { likesMutationFilter, musicQueries } from '../data';
import {
  getAutoLikedSnapshot,
  hydrateAutoLikedSettings,
  requestAutoLikedSync,
  useAutoLikedOffline,
} from './autoLikedDownloads';
import { useWifiOnlyDownloads } from './downloadSettings';
import { useOfflineManifestState } from './hooks';

function reportSyncFailure(error: unknown): void {
  // The runner already marked the store as failed (shown in Downloads and Settings).
  console.error('[LoggeRythm] Auto-offline liked songs sync rejected:', error);
}

/**
 * The likes the runner may plan from, or `undefined` to wait. Like and unlike
 * write the liked list optimistically; releasing liked-auto downloads from an
 * unconfirmed unlike would delete files of songs that stay liked when the
 * request fails. The pass runs once every like change has settled (a failure
 * has rolled the list back by then).
 */
export function autoLikedSyncLikes(
  enabled: boolean,
  likes: readonly Track[] | null,
  likesMutating: boolean,
): readonly Track[] | null | undefined {
  if (!enabled) return null;
  return likesMutating ? undefined : likes;
}

/**
 * App-level driver for "Lieblingstitel automatisch offline": hydrates the per-account setting
 * and re-plans whenever the likes, the offline manifest, the setting, the global Wi-Fi-only
 * setting or the network changes.
 */
export function useAutoLikedOfflineSync(accountScope: string): void {
  const auto = useAutoLikedOffline();
  const offline = useOfflineManifestState();
  // Auto-offline follows the global "Nur über WLAN herunterladen" switch: toggling it re-plans
  // (turning it off resumes a pass that was waiting for Wi-Fi).
  const wifiOnly = useWifiOnlyDownloads();
  const enabled = auto.hydrated && auto.scope === accountScope && auto.settings.enabled;
  const likesQuery = useQuery({ ...musicQueries.likes(accountScope), enabled });
  const likes = likesQuery.data ?? null;
  const likesMutating = useIsMutating(likesMutationFilter(accountScope)) > 0;

  useEffect(() => {
    void hydrateAutoLikedSettings(accountScope).catch((error: unknown) => {
      // Surfaced as `settingsError` in the storage settings.
      console.error('[LoggeRythm] Failed to read the auto-offline liked songs setting:', error);
    });
  }, [accountScope]);

  useEffect(() => {
    if (!auto.hydrated || auto.scope !== accountScope) return;
    if (!offline.hydrated || offline.scope !== accountScope) return;
    const confirmedLikes = autoLikedSyncLikes(enabled, likes, likesMutating);
    if (confirmedLikes === undefined) return;
    void requestAutoLikedSync(accountScope, confirmedLikes).catch(reportSyncFailure);
  }, [
    accountScope,
    auto.hydrated,
    auto.scope,
    auto.settings,
    enabled,
    likes,
    likesMutating,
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
          && getAutoLikedSnapshot().status === 'waiting-for-wifi'
        ) {
          const confirmedLikes = autoLikedSyncLikes(enabled, likesQuery.data ?? null, likesMutating);
          // A pending like change re-plans through the effect above once it settles.
          if (confirmedLikes === undefined) return;
          void requestAutoLikedSync(accountScope, confirmedLikes).catch(reportSyncFailure);
        }
      });
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [accountScope, enabled, likesMutating, likesQuery.data]);
}
