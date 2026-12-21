import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { PartyMember } from '../../api/types';
import { strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import { colors, layout, metrics, radii, spacing } from '../../theme';
import { AppText, Artwork, IconButton } from '../ui';

interface PartyMembersProps {
  members: readonly PartyMember[];
  isHost?: boolean;
  locked?: boolean;
  onKick?: (member: PartyMember) => void;
  onTransferHost?: (member: PartyMember) => void;
}

/** Everyone in the Jam; marks host and guests, and lets the host transfer role or remove participants. */
export function PartyMembers({
  members,
  isHost = false,
  locked = false,
  onKick,
  onTransferHost,
}: PartyMembersProps) {
  return (
    <View testID="party-members" style={styles.members}>
      {members.map((member, index) => {
        const memberIsHost = member.is_host;
        const canKick = isHost && !memberIsHost && member.key !== '' && onKick !== undefined;
        const canTransfer =
          isHost
          && !memberIsHost
          && !member.is_guest
          && member.key !== ''
          && onTransferHost !== undefined;
        return (
          <View key={`${member.key || member.name}-${index}`} style={styles.member}>
            <Artwork uri={member.avatar_url ?? ''} size={layout.artwork.xs} shape="round" icon="account" />
            <AppText variant="body" numberOfLines={1} style={styles.memberName}>{member.name}</AppText>
            {memberIsHost ? (
              <AppText variant="micro" color="accent" style={styles.memberBadge}>
                {strings.party.hostBadge}
              </AppText>
            ) : null}
            {member.is_guest ? (
              <AppText variant="micro" color="muted" style={styles.memberBadge}>
                {strings.party.guestBadge}
              </AppText>
            ) : null}
            {canTransfer ? (
              <IconButton
                testID={`party-member-transfer-${member.key}`}
                icon="crown-outline"
                size="sm"
                accessibilityLabel={wave2Strings.party2.transferHost(member.name)}
                disabled={locked}
                onPress={() => onTransferHost(member)}
              />
            ) : null}
            {canKick ? (
              <IconButton
                testID={`party-member-kick-${member.key}`}
                icon="account-remove-outline"
                size="sm"
                accessibilityLabel={strings.party.kickMember(member.name)}
                disabled={locked}
                onPress={() => onKick(member)}
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  members: { paddingHorizontal: layout.pagePadding, gap: spacing.xs },
  member: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: metrics.minimumTouchTarget },
  memberName: { flex: 1, minWidth: 0 },
  memberBadge: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
    overflow: 'hidden',
  },
});
