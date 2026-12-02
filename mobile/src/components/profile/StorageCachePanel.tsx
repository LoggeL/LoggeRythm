import { useQuery } from '@tanstack/react-query';
import React, { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Switch, View } from 'react-native';
import { musicQueries } from '../../data';
import { strings } from '../../localization';
import {
  autoLikedProgress,
  retryAutoLikedFailures,
  setAutoLikedSettings,
  useAutoLikedOffline,
  type AutoLikedSettings,
} from '../../offline/autoLikedDownloads';
import {
  autoMixProgress,
  retryAutoMixFailures,
  setAutoMixSettings,
  useAutoMixOffline,
} from '../../offline/autoMixDownloads';
import {
  hydrateWifiOnlyDownloads,
  setWifiOnlyDownloads,
  useWifiOnlyDownloads,
} from '../../offline/downloadSettings';
import { useOfflineDownloads } from '../../offline/hooks';
import {
  cancelNativeOfflineDownload,
  clearNativeRollingCache,
  getNativeOfflineStorageMetrics,
  hasNativeOfflineExtension,
  type NativeOfflineStorageMetrics,
} from '../../offline/native';
import Player from '../../player/player';
import { colors, radii, spacing } from '../../theme';
import { InlineNotice } from '../library/InlineNotice';
import { ActionButton, AppText } from '../ui';
import { ProfileGroup } from './ProfileGroup';

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(1)} MB`;
  return `${(mib / 1024).toFixed(2)} GB`;
}

/**
 * Storage & Cache Dashboard in Profile: displays offline download footprint +
 * free device space, provides rolling stream cache clearing, and persists the
 * Wi-Fi-only download guard.
 */
export default function StorageCachePanel() {
  const offline = useOfflineDownloads();
  const wifiOnly = useWifiOnlyDownloads();
  const [metrics, setMetrics] = useState<NativeOfflineStorageMetrics | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cancellingDownload, setCancellingDownload] = useState(false);
  const [savingWifi, setSavingWifi] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoLiked = useAutoLikedOffline();
  const [savingAutoLiked, setSavingAutoLiked] = useState(false);
  const autoLikedScope = autoLiked.hydrated ? autoLiked.scope : null;
  const autoLikedEnabled = autoLikedScope !== null && autoLiked.settings.enabled;
  const likesQuery = useQuery({
    ...musicQueries.likes(autoLikedScope ?? 'auto-liked-unhydrated'),
    enabled: autoLikedEnabled,
  });
  const likedProgress = useMemo(
    () => (likesQuery.data === undefined || offline.scope !== autoLikedScope
      ? null
      : autoLikedProgress(offline.downloadedTrackIds, likesQuery.data)),
    [autoLikedScope, likesQuery.data, offline.downloadedTrackIds, offline.scope],
  );
  const [retryingAutoLiked, setRetryingAutoLiked] = useState(false);
  const autoMix = useAutoMixOffline();
  const [savingAutoMix, setSavingAutoMix] = useState(false);
  const [retryingAutoMix, setRetryingAutoMix] = useState(false);
  const autoMixScope = autoMix.hydrated ? autoMix.scope : null;
  const autoMixEnabled = autoMixScope !== null && autoMix.settings.enabled;
  const mixProgress = useMemo(
    () => (autoMix.kept === null || offline.scope !== autoMixScope
      ? null
      : autoMixProgress(offline.downloadedTrackIds, autoMix.kept)),
    [autoMix.kept, autoMixScope, offline.downloadedTrackIds, offline.scope],
  );

  useEffect(() => {
    void hydrateWifiOnlyDownloads().catch((cause: unknown) => {
      console.error('[LoggeRythm] Failed to read the Wi-Fi-only download setting:', cause);
      setError(strings.profile.wifiOnlySaveFailed);
    });
  }, []);

  useEffect(() => {
    if (offline.scope === null || !hasNativeOfflineExtension('getStorageMetrics')) return undefined;
    let active = true;
    void getNativeOfflineStorageMetrics(offline.scope)
      .then((next) => {
        if (active) setMetrics(next);
      })
      .catch((cause: unknown) => {
        console.error('[LoggeRythm] Failed to read offline storage metrics:', cause);
      });
    return () => {
      active = false;
    };
  }, [offline.scope, offline.storageBytes, offline.downloadedTrackIds.size]);

  const downloadedCount = metrics?.scopeTrackCount ?? offline.downloadedTrackIds.size;
  const downloadsSize = formatStorageBytes(metrics?.scopeBytes ?? offline.storageBytes);
  const availableBytes = metrics?.availableDiskBytes ?? offline.availableDiskBytes;
  const freeDisk = availableBytes !== null ? formatStorageBytes(availableBytes) : null;
  const rollingCacheSummary = metrics !== null
    ? `${formatStorageBytes(metrics.rollingCacheBytes)} / ${formatStorageBytes(metrics.rollingCacheMaxBytes)} (${metrics.rollingCacheEntryCount})`
    : null;

  const handleToggleWifiOnly = async (next: boolean) => {
    if (savingWifi) return;
    setSavingWifi(true);
    setError(null);
    setStatusMessage(null);
    try {
      await setWifiOnlyDownloads(next);
    } catch (cause) {
      console.error('[LoggeRythm] Failed to save the Wi-Fi-only download setting:', cause);
      setError(strings.profile.wifiOnlySaveFailed);
    } finally {
      setSavingWifi(false);
    }
  };

  const handleAutoLikedChange = async (patch: Partial<AutoLikedSettings>) => {
    if (savingAutoLiked || autoLikedScope === null) return;
    setSavingAutoLiked(true);
    setError(null);
    setStatusMessage(null);
    try {
      await setAutoLikedSettings(autoLikedScope, patch);
    } catch (cause) {
      console.error('[LoggeRythm] Failed to save the auto-offline liked songs setting:', cause);
      setError(strings.profile.autoLikedSaveFailed);
    } finally {
      setSavingAutoLiked(false);
    }
  };

  const handleRetryAutoLiked = () => {
    if (retryingAutoLiked) return;
    setRetryingAutoLiked(true);
    // Failures re-enter the store and the notice; the rejection is logged by the runner.
    void retryAutoLikedFailures()
      .catch((cause: unknown) => {
        console.error('[LoggeRythm] Retrying auto-offline liked songs failed:', cause);
      })
      .finally(() => setRetryingAutoLiked(false));
  };

  const handleAutoMixChange = async (enabled: boolean) => {
    if (savingAutoMix || autoMixScope === null) return;
    setSavingAutoMix(true);
    setError(null);
    setStatusMessage(null);
    try {
      await setAutoMixSettings(autoMixScope, { enabled });
    } catch (cause) {
      console.error('[LoggeRythm] Failed to save the auto-offline mixes setting:', cause);
      setError(strings.profile.autoMixSaveFailed);
    } finally {
      setSavingAutoMix(false);
    }
  };

  const handleRetryAutoMix = () => {
    if (retryingAutoMix) return;
    setRetryingAutoMix(true);
    // Failures re-enter the store and the notice; the rejection is logged by the runner.
    void retryAutoMixFailures()
      .catch((cause: unknown) => {
        console.error('[LoggeRythm] Retrying auto-offline mixes failed:', cause);
      })
      .finally(() => setRetryingAutoMix(false));
  };

  const autoMixStatus = autoMix.status === 'syncing'
    ? strings.profile.autoMixSyncing
    : autoMix.status === 'waiting-for-wifi'
      ? strings.profile.autoMixWaitingForWifi
      : null;

  const autoLikedStatus = autoLiked.status === 'syncing'
    ? strings.profile.autoLikedSyncing
    : autoLiked.status === 'waiting-for-wifi'
      ? strings.profile.autoLikedWaitingForWifi
      : null;

  const handleCancelActiveDownload = async () => {
    if (cancellingDownload) return;
    setCancellingDownload(true);
    setError(null);
    try {
      await cancelNativeOfflineDownload();
    } catch (cause) {
      // The cause itself, never a button label standing in for an error text.
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCancellingDownload(false);
    }
  };

  const handleClearStreamCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    setError(null);
    setStatusMessage(null);
    try {
      if (hasNativeOfflineExtension('clearRollingCache')) {
        await clearNativeRollingCache();
      } else {
        await Player.clearCache();
      }
      if (offline.scope !== null && hasNativeOfflineExtension('getStorageMetrics')) {
        setMetrics(await getNativeOfflineStorageMetrics(offline.scope));
      }
      setStatusMessage(strings.profile.streamCacheCleared);
      AccessibilityInfo.announceForAccessibility(strings.profile.streamCacheCleared);
    } catch (cause) {
      console.error('[LoggeRythm] Failed to clear the stream cache:', cause);
      setError(strings.profile.streamCacheClearFailed);
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <ProfileGroup
      testID="profile-storage"
      icon="harddisk"
      title={strings.profile.storageTitle}
    >
      <View testID="profile-storage-downloads" style={styles.metricCard}>
        <AppText variant="label">{strings.profile.storageDownloadsLabel}</AppText>
        <AppText testID="profile-storage-downloads-summary" variant="bodyStrong" color="accent">
          {strings.profile.storageDownloadsSummary(downloadedCount, downloadsSize)}
        </AppText>
        {freeDisk !== null ? (
          <AppText testID="profile-storage-free-space" variant="caption" color="secondary">
            {strings.profile.storageFreeSpace(freeDisk)}
          </AppText>
        ) : null}
        {offline.progress !== null && hasNativeOfflineExtension('cancelDownload') ? (
          <ActionButton
            testID="profile-storage-cancel-download"
            variant="danger"
            icon="close-circle-outline"
            label={strings.common.cancel}
            busy={cancellingDownload}
            disabled={cancellingDownload}
            onPress={() => void handleCancelActiveDownload()}
          />
        ) : null}
      </View>

      <View style={styles.toggleRow}>
        <AppText variant="bodyStrong" style={styles.toggleLabel}>{strings.profile.wifiOnlyLabel}</AppText>
        <Switch
          testID="profile-storage-wifi-only"
          accessibilityLabel={strings.profile.wifiOnlyLabel}
          disabled={savingWifi}
          value={wifiOnly}
          onValueChange={(next) => void handleToggleWifiOnly(next)}
          trackColor={{ false: colors.border, true: colors.accentSolid }}
          thumbColor={wifiOnly ? colors.onAccent : colors.textSecondary}
        />
      </View>

      <View testID="profile-storage-auto-liked" style={styles.cacheSection}>
        <View style={styles.toggleRow}>
          <AppText variant="bodyStrong" style={styles.toggleLabel}>
            {strings.profile.autoLikedLabel}
          </AppText>
          <Switch
            testID="profile-storage-auto-liked-toggle"
            accessibilityLabel={strings.profile.autoLikedLabel}
            disabled={savingAutoLiked || autoLikedScope === null}
            value={autoLikedEnabled}
            onValueChange={(next) => void handleAutoLikedChange({ enabled: next })}
            trackColor={{ false: colors.border, true: colors.accentSolid }}
            thumbColor={autoLikedEnabled ? colors.onAccent : colors.textSecondary}
          />
        </View>
        {autoLikedEnabled ? (
          <>
            {likedProgress !== null ? (
              <AppText
                testID="profile-storage-auto-liked-progress"
                accessibilityLiveRegion="polite"
                variant="callout"
                color="accent"
              >
                {strings.profile.autoLikedProgress(likedProgress.offline, likedProgress.total)}
              </AppText>
            ) : null}
            {autoLikedStatus !== null ? (
              <AppText testID="profile-storage-auto-liked-status" variant="caption" color="secondary">
                {autoLikedStatus}
              </AppText>
            ) : null}
            {likesQuery.isError ? (
              <AppText testID="profile-storage-auto-liked-likes-error" variant="caption" color="danger">
                {strings.profile.autoLikedLikesFailed}
              </AppText>
            ) : null}
            {autoLiked.failures.length > 0 ? (
              <InlineNotice
                testID="profile-storage-auto-liked-failed"
                tone="danger"
                title={strings.profile.autoLikedFailedTitle}
                message={strings.profile.autoLikedFailed(autoLiked.failures.length)}
                retry={{
                  onRetry: handleRetryAutoLiked,
                  busy: retryingAutoLiked,
                  testID: 'profile-storage-auto-liked-retry',
                  accessibilityLabel: strings.profile.autoLikedRetry,
                }}
              />
            ) : null}
          </>
        ) : (
          <AppText variant="caption" color="secondary">{strings.profile.autoLikedHint}</AppText>
        )}
        {autoLiked.settingsError ? (
          <AppText testID="profile-storage-auto-liked-settings-error" variant="caption" color="danger">
            {strings.profile.autoLikedLoadFailed}
          </AppText>
        ) : null}
      </View>

      <View testID="profile-storage-auto-mixes" style={styles.cacheSection}>
        <View style={styles.toggleRow}>
          <AppText variant="bodyStrong" style={styles.toggleLabel}>
            {strings.profile.autoMixLabel}
          </AppText>
          <Switch
            testID="profile-storage-auto-mixes-toggle"
            accessibilityLabel={strings.profile.autoMixLabel}
            disabled={savingAutoMix || autoMixScope === null}
            value={autoMixEnabled}
            onValueChange={(next) => void handleAutoMixChange(next)}
            trackColor={{ false: colors.border, true: colors.accentSolid }}
            thumbColor={autoMixEnabled ? colors.onAccent : colors.textSecondary}
          />
        </View>
        {autoMixEnabled ? (
          <>
            {mixProgress !== null ? (
              <AppText
                testID="profile-storage-auto-mixes-progress"
                accessibilityLiveRegion="polite"
                variant="callout"
                color="accent"
              >
                {strings.profile.autoMixProgress(mixProgress.offline, mixProgress.total)}
              </AppText>
            ) : null}
            {autoMixStatus !== null ? (
              <AppText testID="profile-storage-auto-mixes-status" variant="caption" color="secondary">
                {autoMixStatus}
              </AppText>
            ) : null}
            {autoMix.status === 'error' && autoMix.failures.length === 0 ? (
              <AppText testID="profile-storage-auto-mixes-sync-error" variant="caption" color="danger">
                {strings.profile.autoMixSyncFailed}
              </AppText>
            ) : null}
            {autoMix.failures.length > 0 ? (
              <InlineNotice
                testID="profile-storage-auto-mixes-failed"
                tone="danger"
                title={strings.profile.autoMixFailedTitle}
                message={strings.profile.autoMixFailed(autoMix.failures.length)}
                retry={{
                  onRetry: handleRetryAutoMix,
                  busy: retryingAutoMix,
                  testID: 'profile-storage-auto-mixes-retry',
                  accessibilityLabel: strings.profile.autoMixRetry,
                }}
              />
            ) : null}
          </>
        ) : (
          <AppText variant="caption" color="secondary">{strings.profile.autoMixHint}</AppText>
        )}
        {autoMix.settingsError ? (
          <AppText testID="profile-storage-auto-mixes-settings-error" variant="caption" color="danger">
            {strings.profile.autoMixLoadFailed}
          </AppText>
        ) : null}
      </View>

      <View style={styles.cacheSection}>
        <AppText variant="bodyStrong">{strings.profile.storageStreamCacheLabel}</AppText>
        <AppText variant="caption" color="secondary">
          {rollingCacheSummary ?? strings.profile.storageStreamCacheHint}
        </AppText>
        <ActionButton
          testID="profile-storage-clear-cache"
          variant="secondary"
          icon="broom"
          label={
            clearingCache
              ? strings.profile.clearingStreamCache
              : strings.profile.clearStreamCache
          }
          busy={clearingCache}
          disabled={clearingCache}
          fullWidth
          onPress={() => void handleClearStreamCache()}
        />
      </View>

      {statusMessage !== null ? (
        <AppText
          testID="profile-storage-status"
          accessibilityLiveRegion="polite"
          variant="callout"
          color="success"
        >
          {statusMessage}
        </AppText>
      ) : null}

      {error !== null ? (
        <AppText
          testID="profile-storage-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
        >
          {error}
        </AppText>
      ) : null}
    </ProfileGroup>
  );
}

const styles = StyleSheet.create({
  metricCard: {
    gap: spacing.xxs,
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.backgroundElevated,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  toggleLabel: {
    flex: 1,
    minWidth: 0,
  },
  cacheSection: {
    gap: spacing.xs,
  },
});
