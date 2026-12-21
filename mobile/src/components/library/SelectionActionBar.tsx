import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, elevation, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon, { type AppIconName } from '../AppIcon';
import { ActionButton, AppText, BottomSheet, IconButton } from '../ui';
import { InlineNotice } from './InlineNotice';
import type { Failure } from '../ui/failure';

export type SelectionAction = 'next' | 'append' | 'playlist' | 'remove';

export interface SelectionHeaderProps {
  count: number;
  /** Every visible (filtered) row is selected: the toggle clears instead. */
  allVisibleSelected: boolean;
  /** No visible rows to select (empty filter result). */
  selectAllDisabled: boolean;
  busy: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onClose: () => void;
}

/** "{n} ausgewählt" with "Alle auswählen" / "Auswahl aufheben" and the close (X) button. */
export function SelectionHeader({
  count,
  allVisibleSelected,
  selectAllDisabled,
  busy,
  onSelectAll,
  onClearSelection,
  onClose,
}: SelectionHeaderProps) {
  const copy = libraryStrings.selection;
  const clears = allVisibleSelected;
  return (
    <View testID="playlist-selection-header" style={styles.header}>
      <IconButton
        testID="playlist-selection-close"
        icon="close"
        variant="tonal"
        accessibilityLabel={copy.close}
        disabled={busy}
        onPress={onClose}
      />
      <AppText
        testID="playlist-selection-count"
        accessibilityRole="header"
        accessibilityLiveRegion="polite"
        variant="section"
        numberOfLines={1}
        style={styles.headerTitle}
      >
        {copy.selectedCount(count)}
      </AppText>
      <Pressable
        testID="playlist-selection-toggle-all"
        accessibilityRole="button"
        accessibilityState={{ disabled: busy || (!clears && selectAllDisabled) }}
        disabled={busy || (!clears && selectAllDisabled)}
        onPress={clears ? onClearSelection : onSelectAll}
        style={({ pressed }) => [styles.headerAction, pressed ? styles.pressed : null]}
      >
        <AppText variant="callout" color="accent">
          {clears ? copy.clearSelection : copy.selectAll}
        </AppText>
      </Pressable>
    </View>
  );
}

export interface SelectionActionBarProps {
  count: number;
  /** "Entfernen" only where the user may edit (owner/collaborator, or liked songs). */
  canRemove: boolean;
  /** The action in flight, or null. Every button is disabled while one runs. */
  pending: SelectionAction | null;
  /** The last action's failure; the selection is kept so the user can retry. */
  error: Failure | null;
  /** Distance from the screen bottom: the MiniPlayer footprint from `useBottomInset`. */
  bottom: number;
  onPlayNext: () => void;
  onAddToQueue: () => void;
  onAddToPlaylist: () => void;
  onRemove: () => void;
}

/** Height the list has to reserve below its last row while the bar is shown. */
export const SELECTION_ACTION_BAR_HEIGHT = 72;

interface BarButton {
  action: SelectionAction;
  testID: string;
  icon: AppIconName;
  label: string;
  danger?: boolean;
  onPress: () => void;
}

/** Sticky bottom bar of selection mode, sitting directly above the MiniPlayer. */
export function SelectionActionBar({
  count,
  canRemove,
  pending,
  error,
  bottom,
  onPlayNext,
  onAddToQueue,
  onAddToPlaylist,
  onRemove,
}: SelectionActionBarProps) {
  const copy = libraryStrings.selection;
  const buttons: BarButton[] = [
    { action: 'next', testID: 'playlist-selection-play-next', icon: 'playlist-play', label: copy.playNext, onPress: onPlayNext },
    { action: 'append', testID: 'playlist-selection-add-queue', icon: 'playlist-plus', label: copy.addToQueue, onPress: onAddToQueue },
    { action: 'playlist', testID: 'playlist-selection-add-playlist', icon: 'playlist-music', label: copy.addToPlaylist, onPress: onAddToPlaylist },
    ...(canRemove
      ? [{ action: 'remove' as const, testID: 'playlist-selection-remove', icon: 'delete-outline' as const, label: copy.remove, danger: true, onPress: onRemove }]
      : []),
  ];
  const disabled = count === 0 || pending !== null;
  return (
    <View testID="playlist-selection-bar" pointerEvents="box-none" style={[styles.dock, { bottom }]}>
      {error === null ? null : (
        <InlineNotice
          testID="playlist-selection-error"
          tone="danger"
          live="assertive"
          message={error.message}
          detail={error.detail}
        />
      )}
      <View accessibilityRole="toolbar" accessibilityLabel={copy.actionsLabel} style={styles.bar}>
        {buttons.map((button) => {
          const foreground = button.danger ? colors.danger : colors.textPrimary;
          return (
            <Pressable
              key={button.action}
              testID={button.testID}
              accessibilityRole="button"
              accessibilityLabel={button.label}
              accessibilityState={{ disabled, busy: pending === button.action }}
              disabled={disabled}
              onPress={button.onPress}
              android_ripple={{ color: colors.fillStrong, borderless: false }}
              style={({ pressed }) => [
                styles.button,
                disabled ? styles.disabled : null,
                pressed ? styles.pressed : null,
              ]}
            >
              {pending === button.action ? (
                <ActivityIndicator accessible={false} size="small" color={foreground} />
              ) : (
                <AppIcon name={button.icon} size={22} color={foreground} />
              )}
              <AppText
                variant="caption"
                color={button.danger ? 'danger' : 'primary'}
                numberOfLines={1}
                align="center"
              >
                {button.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export interface SelectionRemoveSheetProps {
  visible: boolean;
  count: number;
  /** Playlist name, or null for Lieblingstitel. */
  playlistName: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** "{n} Titel entfernen?" — cancel is the safe default. Failures show above the action bar. */
export function SelectionRemoveSheet({
  visible,
  count,
  playlistName,
  busy,
  onCancel,
  onConfirm,
}: SelectionRemoveSheetProps) {
  const copy = libraryStrings.selection;
  return (
    <BottomSheet
      visible={visible}
      onClose={() => {
        if (!busy) onCancel();
      }}
      closeLabel={libraryStrings.common.cancel}
      title={copy.removeTitle(count)}
      testID="playlist-selection-remove-sheet"
      contentStyle={styles.sheet}
    >
      <AppText testID="playlist-selection-remove-message" color="secondary">
        {playlistName === null ? copy.removeLikedMessage : copy.removePlaylistMessage(playlistName)}
      </AppText>
      <View style={styles.sheetActions}>
        <ActionButton
          testID="playlist-selection-remove-cancel"
          label={libraryStrings.common.cancel}
          variant="secondary"
          disabled={busy}
          onPress={onCancel}
          style={styles.sheetAction}
        />
        <ActionButton
          testID="playlist-selection-remove-confirm"
          label={busy ? copy.removing : copy.removeConfirm(count)}
          icon="delete-outline"
          variant="danger"
          busy={busy}
          disabled={busy || count === 0 || !visible}
          onPress={onConfirm}
          style={styles.sheetAction}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerTitle: { flex: 1, minWidth: 0 },
  headerAction: {
    minHeight: metrics.minimumTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  dock: {
    position: 'absolute',
    left: spacing.sm,
    right: spacing.sm,
    gap: spacing.xs,
    paddingBottom: spacing.xs,
  },
  bar: {
    minHeight: SELECTION_ACTION_BAR_HEIGHT - spacing.xs,
    flexDirection: 'row',
    alignItems: 'stretch',
    borderRadius: radii.panel,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    overflow: 'hidden',
    ...elevation.floating,
  },
  button: {
    flex: 1,
    minWidth: 0,
    minHeight: metrics.minimumTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxs,
    paddingHorizontal: spacing.xxs,
    paddingVertical: spacing.sm,
  },
  disabled: { opacity: opacity.disabled },
  pressed: { opacity: opacity.pressed },
  sheet: { gap: spacing.md, paddingHorizontal: spacing.lg },
  sheetActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, paddingTop: spacing.xs },
  sheetAction: { flexGrow: 1, flexBasis: 120 },
});
