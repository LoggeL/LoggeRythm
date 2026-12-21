import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { PartyState } from '../../api/types';
import { strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import { partyDisplayName } from '../../party/partyModel';
import type { PartyPhase } from '../../party/partySession';
import { colors, layout, radii, spacing } from '../../theme';
import { ActionButton, AppText, Artwork, IconButton, TextField } from '../ui';
import { PartyMenuSheet, partyMenuHasItems } from './PartyMenuSheet';

interface PartyHeaderProps {
  party: PartyState;
  phase: PartyPhase;
  leaving: boolean;
  ending?: boolean;
  locked: boolean;
  controlOnly?: boolean;
  onShare: () => void;
  onLeave: () => void;
  onEnd?: () => void;
  onRename?: (nextName: string) => void;
  onToggleGuestsCanControl?: (enabled: boolean) => void;
  onToggleAutoDj?: (enabled: boolean) => void;
  onFillAutoDj?: () => void;
  fillingAutoDj?: boolean;
  onSaveAsPlaylist?: () => void;
  onOpenKiosk?: () => void;
  onToggleControlOnly?: (enabled: boolean) => void;
  /**
   * Android TV: no sharing and no avatar stack (members are listed below), and
   * the end/leave button sits beside the code to save height.
   */
  tv?: boolean;
  /** Android TV: initial focus on the menu when there are no playback controls. */
  preferredFocus?: boolean;
}

/**
 * Spotify Jam-aligned header: name, live status, stacked member avatars, the
 * big 6-char code with share and a ⋯ menu, and exactly one primary action
 * ("Jam beenden" for the host, "Jam verlassen" otherwise). Rename, Jam-Screen,
 * save as playlist, fill queue and the settings toggles live in the menu.
 */
export function PartyHeader({
  party,
  phase,
  leaving,
  ending = false,
  locked,
  controlOnly = false,
  onShare,
  onLeave,
  onEnd,
  onRename,
  onToggleGuestsCanControl,
  onToggleAutoDj,
  onFillAutoDj,
  fillingAutoDj = false,
  onSaveAsPlaylist,
  onOpenKiosk,
  onToggleControlOnly,
  tv = false,
  preferredFocus = false,
}: PartyHeaderProps) {
  const stale = phase === 'stale';
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(party.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const stackedAvatars = party.members.slice(0, 5);
  // The host's one visible action is "Jam beenden"; leaving without ending moves into the menu.
  const hostEnds = party.is_host && onEnd !== undefined;

  const openRename = () => {
    setDraftName(party.name);
    setEditingName(true);
  };

  const commitRename = () => {
    if (onRename === undefined) return;
    setEditingName(false);
    onRename(draftName.trim());
  };

  const menuActions = {
    party,
    onRename: onRename !== undefined ? openRename : undefined,
    onOpenKiosk,
    onSaveAsPlaylist,
    onFillAutoDj,
    onToggleGuestsCanControl,
    onToggleAutoDj,
    onToggleControlOnly,
    onLeave: hostEnds ? onLeave : undefined,
  };
  const hasMenu = partyMenuHasItems(menuActions);
  const primaryAction = hostEnds ? (
    <ActionButton
      testID="party-end"
      label={ending ? strings.party.endingJam : strings.party.endJam}
      icon="stop-circle-outline"
      variant="danger"
      busy={ending}
      disabled={locked}
      onPress={onEnd}
    />
  ) : (
    <ActionButton
      testID="party-leave"
      label={leaving ? strings.party.leaving : strings.party.leave}
      icon="logout"
      variant="secondary"
      busy={leaving}
      disabled={locked}
      onPress={onLeave}
    />
  );

  return (
    <View testID="party-header" style={styles.header}>
      <AppText variant="overline" color="accent">{strings.party.eyebrow}</AppText>

      {editingName && party.is_host && onRename !== undefined ? (
        <View testID="party-rename-form" style={styles.renameRow}>
          <TextField
            testID="party-rename-input"
            label={strings.party.renameLabel}
            value={draftName}
            onChangeText={setDraftName}
            placeholder={strings.party.renamePlaceholder}
            maxLength={80}
            returnKeyType="done"
            onSubmitEditing={commitRename}
            style={styles.renameInput}
          />
          <ActionButton
            testID="party-rename-save"
            label={strings.party.renameSave}
            variant="primary"
            disabled={locked}
            onPress={commitRename}
          />
        </View>
      ) : (
        <View style={styles.titleRow}>
          <AppText
            variant="hero"
            accessibilityRole="header"
            numberOfLines={2}
            style={styles.titleText}
          >
            {partyDisplayName(party)}
          </AppText>
        </View>
      )}

      <View style={styles.statusLine}>
        <View
          testID="party-live-status"
          accessibilityLabel={stale ? strings.party.stale : strings.party.live}
          style={styles.statusItem}
        >
          <View style={[styles.dot, stale ? styles.dotStale : styles.dotLive]} />
          <AppText variant="label" color={stale ? 'danger' : 'accent'}>
            {stale ? strings.party.stale : strings.party.live}
          </AppText>
        </View>
        <AppText variant="callout" color="secondary" numberOfLines={1} style={styles.statusText}>
          {party.is_host ? strings.party.youAreHost : strings.party.hostedBy(party.host_name)}
          {' · '}
          {strings.party.memberCount(party.members.length)}
        </AppText>
      </View>

      {!tv && stackedAvatars.length > 0 ? (
        <View testID="party-avatar-stack" style={styles.avatarStack}>
          {stackedAvatars.map((member, index) => (
            <View
              key={`${member.key || member.name}-${index}`}
              style={[styles.avatarRing, index > 0 ? styles.avatarOverlap : null]}
            >
              <Artwork uri={member.avatar_url ?? ''} size={28} shape="round" icon="account" />
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.codeRow}>
        <View style={styles.codeCopy}>
          <AppText variant="overline" color="muted">{strings.party.codeLabel}</AppText>
          <AppText
            testID="party-code"
            variant="display"
            // Selectable text is a D-pad stop on TV, where there is nothing to copy to.
            selectable={!tv}
            accessibilityLabel={`${strings.party.codeLabel} ${party.code.split('').join(' ')}`}
          >
            {party.code}
          </AppText>
        </View>
        {tv ? null : (
          <IconButton
            testID="party-share"
            icon="share-variant"
            variant="tonal"
            accessibilityLabel={strings.party.share}
            onPress={onShare}
          />
        )}
        {hasMenu ? (
          <IconButton
            testID="party-menu-open"
            icon="dots-horizontal"
            variant="tonal"
            accessibilityLabel={wave2Strings.party2.menuOpen}
            hasTVPreferredFocus={tv && preferredFocus ? true : undefined}
            onPress={() => setMenuOpen(true)}
          />
        ) : null}
        {tv ? primaryAction : null}
      </View>

      {tv ? null : <View style={styles.headerActions}>{primaryAction}</View>}

      {hasMenu ? (
        <PartyMenuSheet
          {...menuActions}
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          locked={locked}
          controlOnly={controlOnly}
          fillingAutoDj={fillingAutoDj}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: layout.pagePadding, paddingTop: spacing.md, gap: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  titleText: { flex: 1, minWidth: 0 },
  renameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  renameInput: { flex: 1, minWidth: 0 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  statusItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  statusText: { flex: 1, minWidth: 0 },
  avatarStack: { flexDirection: 'row', alignItems: 'center' },
  avatarRing: {
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.background,
    overflow: 'hidden',
  },
  avatarOverlap: { marginLeft: -8 },
  dot: { width: 8, height: 8, borderRadius: radii.pill },
  dotLive: { backgroundColor: colors.accent },
  dotStale: { backgroundColor: colors.danger },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  codeCopy: { flex: 1, minWidth: 0 },
  headerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
});
