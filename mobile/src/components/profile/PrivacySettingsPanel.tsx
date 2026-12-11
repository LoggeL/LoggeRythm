import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Switch, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { captureSessionGuard } from '../../api/client';
import type { PlaybackSettingsUpdate, PrivacySettingsUpdate } from '../../api/endpoints';
import type { DiagnosticEventsDeleted, PlaybackSettings, PrivacySettings } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicQueries, musicRepository, queryKeys } from '../../data';
import { deleteDiagnosticsEverywhere } from '../../diagnostics/diagnosticsRuntime';
import { strings } from '../../localization';
import {
  applyNativeDiagnosticsConsent,
  syncNativePlaybackSettings,
} from '../../player/playbackSettingsSync';
import { colors, spacing } from '../../theme';
import { ActionButton, AppText, BottomSheet, ErrorState, ListSeparator, Skeleton } from '../ui';
import PrivateSessionSetting from './PrivateSessionSetting';
import { ProfileGroup } from './ProfileGroup';

type DiagnosticsField = Exclude<keyof PrivacySettings, 'share_listening_activity'>;

interface DiagnosticsRow {
  field: DiagnosticsField;
  testID: string;
  label: () => string;
  hint: () => string;
}

/** Same order and wording as the web "Privatsphäre" card. */
const DIAGNOSTICS_ROWS: readonly DiagnosticsRow[] = [
  {
    field: 'diagnostics_transitions',
    testID: 'profile-privacy-transitions-toggle',
    label: () => strings.profile.privacy.transitionsLabel,
    hint: () => strings.profile.privacy.transitionsHint,
  },
  {
    field: 'diagnostics_audio_performance',
    testID: 'profile-privacy-audio-performance-toggle',
    label: () => strings.profile.privacy.audioPerformanceLabel,
    hint: () => strings.profile.privacy.audioPerformanceHint,
  },
  {
    field: 'diagnostics_include_tracks',
    testID: 'profile-privacy-include-tracks-toggle',
    label: () => strings.profile.privacy.includeTracksLabel,
    hint: () => strings.profile.privacy.includeTracksHint,
  },
];

/** The confirmation for a saved privacy change, read from the server's answer. */
export function privacySavedNotice(patch: PlaybackSettingsUpdate, saved: PlaybackSettings): string {
  const copy = strings.profile.privacy;
  if (patch.share_listening_activity !== undefined && patch.share_listening_activity !== null) {
    return saved.share_listening_activity === true ? copy.shareActivityOn : copy.shareActivityOff;
  }
  const privacy = saved.privacy;
  const field = patch.privacy ? (Object.keys(patch.privacy)[0] as keyof PrivacySettingsUpdate | undefined) : undefined;
  if (privacy === undefined || field === undefined) {
    throw new Error('A privacy change was saved but the server answered without the privacy settings');
  }
  const on = privacy[field];
  switch (field) {
    case 'diagnostics_transitions':
      return on ? copy.transitionsOn : copy.transitionsOff;
    case 'diagnostics_audio_performance':
      return on ? copy.audioPerformanceOn : copy.audioPerformanceOff;
    case 'diagnostics_include_tracks':
      return on ? copy.includeTracksOn : copy.includeTracksOff;
    case 'share_listening_activity':
      return on ? copy.shareActivityOn : copy.shareActivityOff;
  }
}

export function diagnosticsDeletedNotice(result: DiagnosticEventsDeleted): string {
  return result.deleted === 0
    ? strings.profile.privacy.deleteNothing
    : strings.profile.privacy.deleteDone(result.deleted);
}

export interface PrivacySettingsPanelViewProps {
  settings: PlaybackSettings | undefined;
  isPending: boolean;
  isError: boolean;
  saving: boolean;
  notice: string | null;
  saveError: string | null;
  onRetry: () => void;
  onUpdate: (patch: PlaybackSettingsUpdate) => void;
  confirmingDelete: boolean;
  deleting: boolean;
  deleteError: string | null;
  onOpenDelete: () => void;
  onCloseDelete: () => void;
  onConfirmDelete: () => void;
}

interface ToggleRowProps {
  testID: string;
  label: string;
  hint: string;
  value: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}

export function ToggleRow({ testID, label, hint, value, disabled, onChange }: ToggleRowProps) {
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleCopy}>
        <AppText variant="bodyStrong">{label}</AppText>
        <AppText variant="caption" color="secondary">{hint}</AppText>
      </View>
      <Switch
        testID={testID}
        accessibilityLabel={label}
        accessibilityHint={hint}
        disabled={disabled}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.border, true: colors.accentSolid }}
        thumbColor={value ? colors.onAccent : colors.textSecondary}
      />
    </View>
  );
}

export function PrivacySettingsPanelView({
  settings,
  isPending,
  isError,
  saving,
  notice,
  saveError,
  onRetry,
  onUpdate,
  confirmingDelete,
  deleting,
  deleteError,
  onOpenDelete,
  onCloseDelete,
  onConfirmDelete,
}: PrivacySettingsPanelViewProps) {
  const copy = strings.profile.privacy;
  const privacy = settings?.privacy;
  const shareActivity = privacy?.share_listening_activity ?? settings?.share_listening_activity === true;

  const content = isPending && settings === undefined ? (
    <View testID="profile-privacy-loading" style={styles.skeleton}>
      <Skeleton width="65%" height={20} />
      <Skeleton width="90%" height={36} />
    </View>
  ) : isError && settings === undefined ? (
    <ErrorState
      testID="profile-privacy-error"
      retryTestID="profile-privacy-retry"
      message={strings.profile.crossfadeLoadFailed}
      onRetry={onRetry}
      style={styles.flat}
    />
  ) : (
    <>
      <ToggleRow
        testID="profile-share-activity-toggle"
        label={copy.shareActivityLabel}
        hint={settings?.listening_activity_audience === 'mutual_follows'
          ? copy.shareActivityHint
          : copy.shareActivityLegacyHint}
        value={shareActivity}
        disabled={saving}
        onChange={(next) => onUpdate({ share_listening_activity: next })}
      />
      {/* the temporary counterpart of the permanent switch above; it saves on its own */}
      <PrivateSessionSetting />

      {/* A server without `privacy` cannot take diagnostics: there is nothing to switch on. */}
      {privacy !== undefined ? (
        <>
          {DIAGNOSTICS_ROWS.map((row) => (
            <ToggleRow
              key={row.field}
              testID={row.testID}
              label={row.label()}
              hint={row.hint()}
              value={privacy[row.field]}
              disabled={saving}
              onChange={(next) => onUpdate({ privacy: { [row.field]: next } })}
            />
          ))}

          <ListSeparator />

          <View style={styles.deleteRow}>
            <AppText variant="bodyStrong">{copy.deleteHeading}</AppText>
            <AppText variant="caption" color="secondary">{copy.deleteHint}</AppText>
            <ActionButton
              testID="profile-privacy-delete"
              variant="secondary"
              icon="delete-outline"
              label={copy.deleteLabel}
              disabled={deleting}
              fullWidth
              onPress={onOpenDelete}
            />
          </View>
        </>
      ) : null}

      {notice !== null ? (
        <AppText
          testID="profile-privacy-notice"
          accessibilityLiveRegion="polite"
          variant="callout"
          color="success"
        >
          {notice}
        </AppText>
      ) : null}

      {saveError !== null ? (
        <AppText
          testID="profile-privacy-save-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
        >
          {saveError}
        </AppText>
      ) : null}
    </>
  );

  return (
    <ProfileGroup
      testID="profile-privacy"
      icon="shield-lock-outline"
      title={copy.title}
      description={copy.description}
    >
      {content}
      <BottomSheet
        testID="profile-privacy-delete-confirmation"
        visible={confirmingDelete}
        onClose={() => {
          if (!deleting) onCloseDelete();
        }}
        closeLabel={strings.common.cancel}
        title={copy.deleteTitle}
        contentStyle={styles.sheet}
      >
        <AppText color="secondary">{copy.deleteWarning}</AppText>
        {deleteError !== null ? (
          <AppText
            testID="profile-privacy-delete-error"
            variant="callout"
            color="danger"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
          >
            {deleteError}
          </AppText>
        ) : null}
        <ActionButton
          testID="profile-privacy-delete-confirm"
          variant="danger"
          icon="delete-outline"
          label={deleting ? copy.deleting : copy.deleteConfirm}
          busy={deleting}
          disabled={deleting}
          fullWidth
          onPress={onConfirmDelete}
        />
        <ActionButton
          testID="profile-privacy-delete-cancel"
          variant="secondary"
          label={strings.common.cancel}
          disabled={deleting}
          fullWidth
          onPress={onCloseDelete}
        />
      </BottomSheet>
    </ProfileGroup>
  );
}

function applySyncedPlaybackSettings(settings: PlaybackSettings): void {
  void syncNativePlaybackSettings(settings).catch((cause: unknown) => {
    console.error('[LoggeRythm] Failed to sync native playback settings:', cause);
  });
}

/** The server saved a diagnostics change, but this device could not apply the new consent. */
export class PrivacyNotAppliedError extends Error {
  readonly reason: unknown;

  constructor(reason: unknown) {
    super(
      'The privacy change was saved on the server but not applied on this device: '
        + (reason instanceof Error ? reason.message : String(reason)),
    );
    this.name = 'PrivacyNotAppliedError';
    this.reason = reason;
  }
}

/**
 * "Privatsphäre": friends activity and the diagnostics opt-ins (GET/PATCH /api/me/settings), plus
 * "Diagnosedaten löschen" (local outbox and DELETE /api/diagnostics/events).
 */
export default function PrivacySettingsPanel() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const scope = user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
  const [notice, setNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const query = useQuery({
    ...musicQueries.playbackSettings(scope ?? 'signed-out'),
    enabled: scope !== null,
  });

  useEffect(() => {
    if (query.data !== undefined) applySyncedPlaybackSettings(query.data);
  }, [query.data]);

  const mutation = useMutation({
    mutationFn: async (patch: PlaybackSettingsUpdate) => {
      // captured before the PATCH: an answer that arrives after sign-out or an account switch is
      // never applied to the next account's cache or device consent
      const isStillCurrent = await captureSessionGuard();
      const saved = await musicRepository.updatePlaybackSettings(patch);
      if (!isStillCurrent()) {
        throw new Error('The account signed out or changed while a privacy change was being saved');
      }
      // the server has it: the toggles show the saved state even if this device cannot apply it
      if (scope !== null) queryClient.setQueryData(queryKeys.profile.settings(scope), saved);
      if (patch.privacy !== undefined && patch.privacy !== null) {
        // success only once this device applies it: a withdrawal must stop recording and purge here
        try {
          await applyNativeDiagnosticsConsent(saved, isStillCurrent);
        } catch (reason) {
          throw new PrivacyNotAppliedError(reason);
        }
      }
      return saved;
    },
    onMutate: () => {
      setNotice(null);
      setSaveError(null);
    },
    onSuccess: (saved, patch) => {
      const message = privacySavedNotice(patch, saved);
      setNotice(message);
      AccessibilityInfo.announceForAccessibility(message);
    },
    onError: (error) => {
      if (error instanceof PrivacyNotAppliedError) {
        console.error('[LoggeRythm] A privacy change was saved on the server but not applied on this device:', error.reason);
        setSaveError(strings.profile.privacy.saveNotApplied);
        return;
      }
      console.error('[LoggeRythm] Saving a privacy setting failed:', error);
      setSaveError(strings.profile.privacy.saveFailed);
    },
  });

  const deletion = useMutation({
    // local first and with the uploader held: nothing read from the outbox before the clear is
    // POSTed after the server delete (deleteDiagnosticsEverywhere)
    mutationFn: () => deleteDiagnosticsEverywhere(() => musicRepository.deleteDiagnosticEvents()),
    onMutate: () => {
      setDeleteError(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      setConfirmingDelete(false);
      const message = diagnosticsDeletedNotice(result);
      setNotice(message);
      AccessibilityInfo.announceForAccessibility(message);
    },
    onError: (error) => {
      console.error('[LoggeRythm] Deleting diagnostics data failed:', error);
      setDeleteError(strings.profile.privacy.deleteFailed);
    },
  });

  return (
    <PrivacySettingsPanelView
      settings={query.data}
      isPending={query.isPending}
      isError={query.isError}
      saving={mutation.isPending}
      notice={notice}
      saveError={saveError}
      onRetry={() => void query.refetch()}
      onUpdate={(patch) => mutation.mutate(patch)}
      confirmingDelete={confirmingDelete}
      deleting={deletion.isPending}
      deleteError={deleteError}
      onOpenDelete={() => {
        setDeleteError(null);
        setConfirmingDelete(true);
      }}
      onCloseDelete={() => {
        setDeleteError(null);
        setConfirmingDelete(false);
      }}
      onConfirmDelete={() => deletion.mutate()}
    />
  );
}

const styles = StyleSheet.create({
  flat: { padding: 0, borderWidth: 0, backgroundColor: 'transparent' },
  skeleton: { gap: spacing.sm },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  toggleCopy: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xxs / 2,
  },
  deleteRow: { gap: spacing.xs },
  sheet: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xxs },
});
