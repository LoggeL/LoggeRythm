import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import type { PartyState } from '../../api/types';
import { strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import { spacing } from '../../theme';
import { SheetActionRow } from '../library/SheetActionRow';
import { BottomSheet, SwitchRow } from '../ui';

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
 * and settings toggles that used to crowd the header. Filling the queue once
 * is its own row below the Auto-DJ switch. Rows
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
            icon="content-save-outline"
            label={wave2Strings.party2.savePlaylistButton}
            disabled={locked}
            onPress={closeThen(onSaveAsPlaylist)}
          />
        ) : null}
        {party.is_host && onToggleAutoDj !== undefined ? (
          <SwitchRow
            inset
            testID="party-auto-dj-toggle"
            icon="robot-outline"
            label={wave2Strings.party2.autoDjLabel}
            hint={wave2Strings.party2.autoDjHint}
            value={party.auto_dj === true}
            disabled={locked}
            onValueChange={onToggleAutoDj}
          />
        ) : null}
        {party.is_host && onFillAutoDj !== undefined ? (
          <SheetActionRow
            testID="party-fill-auto-dj"
            icon="playlist-plus"
            label={
              fillingAutoDj ? wave2Strings.party2.fillingAutoDj : wave2Strings.party2.fillAutoDj
            }
            disabled={locked || fillingAutoDj}
            onPress={onFillAutoDj}
          />
        ) : null}
        {party.is_host && onToggleGuestsCanControl !== undefined ? (
          <SwitchRow
            inset
            testID="party-guests-control-toggle"
            icon="account-multiple-outline"
            label={strings.party.guestsCanControlLabel}
            hint={strings.party.guestsCanControlHint}
            value={party.guests_can_control}
            disabled={locked}
            onValueChange={onToggleGuestsCanControl}
          />
        ) : null}
        {!party.is_host && onToggleControlOnly !== undefined ? (
          <SwitchRow
            inset
            testID="party-listen-mode-toggle"
            icon={controlOnly ? 'volume-off' : 'volume-high'}
            label={strings.party.listenOnDevice}
            hint={strings.party.controlOnlyHint}
            value={!controlOnly}
            disabled={locked}
            onValueChange={(listen) => onToggleControlOnly(!listen)}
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
});
