import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { KaraokeAction, PartyMember, PartyState } from '../../api/types';
import { getCurrentApiBase } from '../../config';
import { musicRepository } from '../../data/repositories';
import { useKaraokeCopy } from '../../party/karaokeCopy';
import { partyErrorDetail } from '../../party/partyErrors';
import { partyInviteUrl } from '../../party/partyModel';
import { partySession } from '../../party/partyRuntime';
import { colors, layout, radii, spacing } from '../../theme';
import { ActionButton, AppText } from '../ui';
import { InviteCode } from './InviteCode';
import { KaraokeRequests, KaraokeSingers } from './KaraokeRequests';
import { KaraokeStage } from './KaraokeStage';
import { PartyMembers } from './PartyMembers';

interface Props {
  party: PartyState;
  accountId: number;
  bottomInset: number;
  locked: boolean;
  onShare: () => void;
  onExit: () => void;
  onKick: (member: PartyMember) => void;
  onRetry: () => void;
  issue: string | null;
  focused: boolean;
  tv: boolean;
}

export function KaraokeRoom({
  party, accountId, bottomInset, locked, onShare, onExit, onKick, onRetry, issue, focused, tv,
}: Props) {
  const s = useKaraokeCopy();
  const [stageId, setStageId] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(true);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const guard = useRef(false);
  const room = party.karaoke;
  if (!room) throw new Error(s.notSupported);
  const { current, queue } = room;
  const next = queue[0] ?? null;
  const host = party.is_host;
  const blocked = pending || locked;
  const invite = partyInviteUrl(getCurrentApiBase(), party.code);

  async function act(action: KaraokeAction, target: string) {
    if (guard.current || locked) return;
    guard.current = true;
    setPending(true);
    setFailure('');
    try {
      const updated = await musicRepository.karaokeTurn(party.code, action, target);
      partySession().receiveKaraoke(updated);
      if (action === 'start' && updated.karaoke?.current?.id === target) setStageId(target);
      if (action === 'finish') setStageId(null);
    } catch (error) {
      setFailure(partyErrorDetail(error));
    } finally {
      guard.current = false;
      setPending(false);
    }
  }

  return (
    <ScrollView testID="karaoke-room" style={styles.root} contentContainerStyle={[styles.content, { paddingBottom: bottomInset + spacing.xl }]}
      keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <View style={styles.flex}>
          <AppText accessibilityRole="header" variant="title">{s.title}</AppText>
          <AppText variant="label" color="accent" testID="karaoke-code">{party.code}</AppText>
          <AppText color="secondary" variant="callout">{s.performer} {party.viewer_name}</AppText>
        </View>
        <ActionButton variant="ghost" testID="karaoke-exit" label={host ? s.end : s.leave} disabled={blocked} onPress={onExit} />
      </View>
      {failure || issue ? (
        <View style={styles.header}>
          <AppText color="danger" accessibilityRole="alert" style={styles.flex}>{failure || issue}</AppText>
          <ActionButton label={s.refresh} variant="secondary" onPress={() => { setFailure(''); onRetry(); }} />
        </View>
      ) : null}
      <View style={[styles.panel, tv && styles.television]}>
        <View style={[styles.details, tv && styles.flex]}>
          <KaraokeSingers room={room} tv={tv} />
          {host && current ? (
            <View style={styles.actions}>
              <ActionButton variant="accent" label={s.stage} testID="karaoke-open-stage" disabled={blocked} onPress={() => setStageId(current.id)} />
              <ActionButton variant="secondary" label={s.finish} testID="karaoke-finish" disabled={blocked}
                onPress={() => void act('finish', current.id)} />
            </View>
          ) : host ? (
            <ActionButton variant="accent" testID="karaoke-start" label={s.start} disabled={blocked || !next}
              onPress={() => { if (next) void act('start', next.id); }} />
          ) : null}
        </View>
        {host ? (
          <View style={[styles.details, tv && styles.invite]}>
            <View style={styles.actions}>
              <ActionButton variant="secondary" label={showCode ? s.hideCode : s.showCode} onPress={() => setShowCode(!showCode)} />
              {!tv ? <ActionButton label={s.invite} variant="ghost" testID="karaoke-share" onPress={onShare} /> : null}
            </View>
            {showCode ? (
              <>
                <InviteCode url={invite} size={tv ? 255 : 194} />
                <AppText variant="callout" color="secondary" align="center">{s.join}</AppText>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
      <KaraokeRequests party={party} blocked={blocked} act={act} />
      <PartyMembers members={party.members} isHost={host} locked={blocked} onKick={host ? onKick : undefined} />
      {focused && host && current && stageId === current.id ? (
        <KaraokeStage key={current.id} accountId={accountId} current={current} next={next} onClose={() => setStageId(null)} />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  content: { padding: layout.pagePadding, gap: spacing.xl },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
  panel: { padding: spacing.md, gap: spacing.md, backgroundColor: colors.surface, borderRadius: radii.panel },
  details: { gap: spacing.sm },
  actions: { flexDirection: 'row', gap: spacing.xs, flexWrap: 'wrap', justifyContent: 'center' },
  television: { flexDirection: 'row', alignItems: 'center', padding: spacing.xl },
  invite: { width: 270 },
});
