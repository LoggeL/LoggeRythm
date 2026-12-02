import React from 'react';
import { ScrollView, StyleSheet, Switch, View } from 'react-native';
import type { PartyState } from '../../api/types';
import { strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import { colors, spacing } from '../../theme';
import { SheetActionRow } from '../library/SheetActionRow';
import { ActionButton, BottomSheet } from '../ui';

export interface PartyMenuSheetProps {
  visible: boolean;
  onClose: () => void;
  party: PartyState;
  locked: boolean;
  controlOnly: boolean;
  onRename?: () => void;
  onOpenKiosk?: () => void;
  onSaveAsPlaylist?: () => void;
  onFillAutoDj?: () => void;
  fillingAutoDj: boolean;
  onToggleGuestsCanControl?: (enabled: boolean) => void;
  onToggleAutoDj?: (enabled: boolean) => void;
  onToggleControlOnly?: (enabled: boolean) => void;
  /** Host-only "leave without ending": the header's primary action is "Jam beenden" then. */
  onLeave?: () => void;
}

/** Whether the Jam's ⋯ menu would show at least one row for these props. */
export function partyMenuHasItems(props: Omit<PartyMenuSheetProps, 'visible' | 'onClose' | 'locked' | 'controlOnly' | 'fillingAutoDj'>): boolean {
  const { party } = props;
  return (party.is_host && props.onRename !== undefined)
    || props.onOpenKiosk !== undefined
    || (props.onSaveAsPlaylist !== undefined && party.tracks.length > 0)
    || (party.is_host && props.onFillAutoDj !== undefined)
    || (party.is_host && props.onToggleGuestsCanControl !== undefined)
    || (party.is_host && props.onToggleAutoDj !== undefined)
    || (!party.is_host && props.onToggleControlOnly !== undefined)
    || props.onLeave !== undefined;
}

/**
 * The Jam's ⋯ menu: secondary actions (Jam-Screen, save as playlist, rename)
 * and settings toggles that used to crowd the header. The Auto-DJ row carries
 * both its toggle and a small "Jetzt" action that fills the queue once. Rows
 * that open another surface close the menu first; settings toggles stay in
 * place so their new state is visible.
 */
export function PartyMenuSheet({
  visible,
  onClose,
  party,
  locked,
  controlOnly,
  onRename,
  onOpenKiosk,
  onSaveAsPlaylist,
  onFillAutoDj,
  fillingAutoDj,
  onToggleGuestsCanControl,
  onToggleAutoDj,
  onToggleControlOnly,
  onLeave,
}: PartyMenuSheetProps) {
  const closeThen = (action: () => void) => () => {
    onClose();
    action();
  };
  const autoDj = party.auto_dj === true;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={wave2Strings.party2.menuClose}
      title={wave2Strings.party2.menuTitle}
      testID="party-menu-sheet"
      contentStyle={styles.sheet}
    >
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {onOpenKiosk !== undefined ? (
          <SheetActionRow
            testID="party-open-kiosk"
            icon="television"
            label={wave2Strings.party2.kioskButton}
            description={wave2Strings.party2.kioskHint}
            disabled={locked}
            onPress={closeThen(onOpenKiosk)}
          />
        ) : null}
        {onSaveAsPlaylist !== undefined && party.tracks.length > 0 ? (
          <SheetActionRow
            testID="party-save-playlist"
            icon="playlist-plus"
            label={wave2Strings.party2.savePlaylistButton}
            disabled={locked}
            onPress={closeThen(onSaveAsPlaylist)}
          />
        ) : null}
        {party.is_host && (onToggleAutoDj !== undefined || onFillAutoDj !== undefined) ? (
          <SheetActionRow
            icon="robot-outline"
            label={wave2Strings.party2.autoDjLabel}
            description={wave2Strings.party2.autoDjHint}
            disabled={locked}
            trailing={
              <View style={styles.autoDjControls}>
                {onFillAutoDj !== undefined ? (
                  <ActionButton
                    testID="party-fill-auto-dj"
                    variant="secondary"
                    label={wave2Strings.party2.fillAutoDjNow}
                    accessibilityLabel={
                      fillingAutoDj ? wave2Strings.party2.fillingAutoDj : wave2Strings.party2.fillAutoDj
                    }
                    busy={fillingAutoDj}
                    disabled={locked}
                    onPress={onFillAutoDj}
                  />
                ) : null}
                {onToggleAutoDj !== undefined ? (
                  <Switch
                    testID="party-auto-dj-toggle"
                    accessibilityLabel={wave2Strings.party2.autoDjLabel}
                    accessibilityHint={wave2Strings.party2.autoDjHint}
                    accessibilityState={{ checked: autoDj, disabled: locked }}
                    disabled={locked}
                    value={autoDj}
                    onValueChange={onToggleAutoDj}
                    trackColor={{ false: colors.border, true: colors.accentSolid }}
                    thumbColor={autoDj ? colors.accentSoft : colors.textSecondary}
                  />
                ) : null}
              </View>
            }
          />
        ) : null}
        {party.is_host && onToggleGuestsCanControl !== undefined ? (
          <SheetActionRow
            icon="account-multiple-outline"
            label={strings.party.guestsCanControlLabel}
            description={strings.party.guestsCanControlHint}
            disabled={locked}
            trailing={
              <Switch
                testID="party-guests-control-toggle"
                accessibilityLabel={strings.party.guestsCanControlLabel}
                accessibilityHint={strings.party.guestsCanControlHint}
                accessibilityState={{ checked: party.guests_can_control, disabled: locked }}
                disabled={locked}
                value={party.guests_can_control}
                onValueChange={onToggleGuestsCanControl}
                trackColor={{ false: colors.border, true: colors.accentSolid }}
                thumbColor={party.guests_can_control ? colors.accentSoft : colors.textSecondary}
              />
            }
          />
        ) : null}
        {!party.is_host && onToggleControlOnly !== undefined ? (
          <SheetActionRow
            icon={controlOnly ? 'volume-off' : 'volume-high'}
            label={strings.party.listenOnDevice}
            description={strings.party.controlOnlyHint}
            disabled={locked}
            trailing={
              <Switch
                testID="party-listen-mode-toggle"
                accessibilityLabel={controlOnly ? strings.party.controlOnly : strings.party.listenOnDevice}
                accessibilityHint={strings.party.controlOnlyHint}
                accessibilityState={{ checked: !controlOnly, disabled: locked }}
                disabled={locked}
                value={!controlOnly}
                onValueChange={(listen) => onToggleControlOnly(!listen)}
                trackColor={{ false: colors.border, true: colors.accentSolid }}
                thumbColor={!controlOnly ? colors.accentSoft : colors.textSecondary}
              />
            }
          />
        ) : null}
        {party.is_host && onRename !== undefined ? (
          <SheetActionRow
            testID="party-rename-open"
            icon="pencil-outline"
            label={wave2Strings.party2.renameAction}
            disabled={locked}
            onPress={closeThen(onRename)}
          />
        ) : null}
        {onLeave !== undefined ? (
          <SheetActionRow
            testID="party-leave"
            icon="logout"
            tone="danger"
            label={strings.party.leave}
            disabled={locked}
            onPress={closeThen(onLeave)}
          />
        ) : null}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.sm },
  content: { gap: spacing.xs, paddingBottom: spacing.md },
  autoDjControls: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
