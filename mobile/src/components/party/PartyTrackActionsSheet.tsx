import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { PartyState } from '../../api/types';
import { strings } from '../../localization';
import { canControlPartyPlayback, canRemovePartyTrack } from '../../party/partyModel';
import { catalogStrings } from '../../screens/catalogStrings';
import { spacing } from '../../theme';
import { SheetActionRow } from '../library/SheetActionRow';
import { AppText, Artwork, BottomSheet } from '../ui';

export interface PartyTrackActionsSheetProps {
  party: PartyState;
  /** The entry the menu was opened for; null keeps the sheet closed. */
  entryId: number | null;
  locked: boolean;
  onClose: () => void;
  onMove: (index: number, to: number) => void;
  onRemove: (index: number) => void;
}

/** Where an entry stands, as the screen shows it: counted among the songs still to come. */
function entryPosition(party: PartyState, index: number): string {
  if (index < party.current_index) return strings.party.playedEarlierTitle;
  if (index === party.current_index) return strings.party.nowPlaying;
  return strings.party.trackPosition(
    index - party.current_index,
    party.tracks.length - party.current_index - 1,
  );
}

/**
 * Everything one Jam entry offers besides playing it. It follows the live
 * queue: the position is the current one, and moving keeps the sheet open, so
 * a song can travel several places. It closes when the entry leaves the queue.
 */
export function PartyTrackActionsSheet({
  party,
  entryId,
  locked,
  onClose,
  onMove,
  onRemove,
}: PartyTrackActionsSheetProps) {
  const index = entryId === null ? -1 : party.tracks.findIndex((entry) => entry.id === entryId);
  const entry = index === -1 ? null : party.tracks[index];
  return (
    <BottomSheet
      visible={entry !== null}
      onClose={onClose}
      closeLabel={catalogStrings.common.closeActions}
      testID="party-track-actions"
      contentStyle={styles.sheet}
    >
      {entry === null ? null : (
        <>
          <View style={styles.header}>
            <Artwork uri={entry.cover} size={48} icon="music-note" />
            <View style={styles.copy}>
              <AppText variant="bodyStrong" numberOfLines={1} accessibilityRole="header">
                {entry.title}
              </AppText>
              <AppText
                testID="party-track-actions-position"
                variant="callout"
                color="secondary"
                numberOfLines={1}
                accessibilityLiveRegion="polite"
              >
                {`${entry.artist} · ${entryPosition(party, index)}`}
              </AppText>
            </View>
          </View>
          {canControlPartyPlayback(party) ? (
            <>
              <SheetActionRow
                testID={`party-track-${entry.id}-up`}
                icon="chevron-up"
                label={strings.party.moveUpAction}
                // The next song is at the top: above it is only what plays or has played.
                disabled={locked || index === 0 || index === party.current_index + 1}
                onPress={() => onMove(index, index - 1)}
              />
              <SheetActionRow
                testID={`party-track-${entry.id}-down`}
                icon="chevron-down"
                label={strings.party.moveDownAction}
                disabled={locked || index === party.tracks.length - 1}
                onPress={() => onMove(index, index + 1)}
              />
            </>
          ) : null}
          {canRemovePartyTrack(party, index) ? (
            <SheetActionRow
              testID={`party-track-${entry.id}-remove`}
              icon="close"
              tone="danger"
              label={strings.party.removeAction}
              disabled={locked}
              onPress={() => {
                onClose();
                onRemove(index);
              }}
            />
          ) : null}
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.sm, paddingBottom: spacing.md },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
  },
  copy: { flex: 1, minWidth: 0 },
});
