import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { GuestKaraokeAction, GuestPartySession } from '../../api/guestParty';
import type { PartyState } from '../../api/types';
import { useLiveStream } from '../../hooks/useLiveStream';
import { useKaraokeCopy } from '../../party/karaokeCopy';
import { partyAccessNotice, partyErrorDetail } from '../../party/partyErrors';
import { openPartyStream } from '../../party/partyStream';
import { colors, radii, spacing } from '../../theme';
import { AppText } from '../ui';
import { KaraokeRequests, KaraokeSingers } from './KaraokeRequests';

interface Props {
  testID: string;
  session: GuestPartySession;
  party: PartyState;
  blocked: boolean;
  onState: (party: PartyState) => void;
  onLost: (notice: string) => void;
  onAction: (action: GuestKaraokeAction, target: string) => void;
}

/** Signed-out guests have their own cookie, independent of the account player. */
export function GuestKaraoke({ testID, session, party, blocked, onState, onLost, onAction }: Props) {
  const s = useKaraokeCopy();
  const [issue, setIssue] = useState('');
  useLiveStream<PartyState>(true, JSON.stringify([session.origin, session.code, party.viewer_key]), {
    open: handlers => openPartyStream(session.code, {
      onState: handlers.onMessage,
      onClosed: handlers.onClosed,
      onRenew: handlers.onRenew,
      onActivity() { /* Progress and heartbeats carry no stage state. */ },
    }, {
      apiBase: async () => session.origin,
      headersFor: async () => ({ Cookie: session.cookieHeader }),
      createRequest: () => new XMLHttpRequest(),
    }),
    onMessage(state) {
      if (state.code !== session.code || (!state.ended && (!state.karaoke
        || !state.viewer_is_guest || state.is_host || state.viewer_key !== party.viewer_key))) {
        setIssue(s.notSupported);
        return;
      }
      setIssue('');
      onState(state);
    },
    onFailure(error) {
      const notice = partyAccessNotice(error, 'guest');
      if (notice !== null) {
        onLost(notice);
        return 'stop';
      }
      setIssue(partyErrorDetail(error));
      return 'retry';
    },
  });
  if (!party.karaoke || party.is_host || !party.viewer_is_guest) throw new Error(s.notSupported);
  return (
    <>
      {issue ? <AppText accessibilityRole="alert" color="danger">{s.failed} · {issue}</AppText> : null}
      <View style={styles.panel} testID={testID}>
        <AppText color="secondary">{s.performer} {party.viewer_name}</AppText>
        <KaraokeSingers room={party.karaoke} />
      </View>
      <KaraokeRequests party={party} blocked={blocked} act={onAction} />
    </>
  );
}

const styles = StyleSheet.create({
  panel: { padding: spacing.md, gap: spacing.sm, backgroundColor: colors.surface, borderRadius: radii.panel },
});
