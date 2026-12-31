import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, NativeModules, ScrollView, StyleSheet, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { KaraokeData, KaraokeTurn } from '../../api/types';
import { getCurrentApiBase } from '../../config';
import { musicRepository } from '../../data/repositories';
import { useKaraokeCopy } from '../../party/karaokeCopy';
import {
  activeLine, lineParts, stageClock,
  type KaraokePort, type StageAction, type StageStatus,
} from '../../party/karaokeStage';
import { partyErrorDetail } from '../../party/partyErrors';
import Player from '../../player/player';
import { reportPlayerError } from '../../player/errors';
import { colors, radii, spacing } from '../../theme';
import { ActionButton, AppText } from '../ui';

interface StageProps {
  current: KaraokeTurn;
  next: KaraokeTurn | null;
  accountId: number;
  onClose: () => void;
}

let stageCounter = 0;
function native(): KaraokePort {
  const port = NativeModules.LoggeRythmKaraoke as KaraokePort | undefined;
  if (!port) throw new Error('LoggeRythmKaraoke native module is not installed');
  return port;
}

function Performance({ data, accountId }: { data: KaraokeData; accountId: number }) {
  const s = useKaraokeCopy();
  const [status, setStatus] = useState<StageStatus | null>(null);
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const control = useRef<((action: StageAction, seconds?: number) => void) | null>(null);
  const origin = getCurrentApiBase();
  const trackId = data.track_id;
  useEffect(() => {
    const handle = 'stage-' + (++stageCounter);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let latest = 0;
    function failed(error: unknown) {
      if (!active) return;
      control.current = null;
      setIssue(partyErrorDetail(error));
      if (timer !== null) clearTimeout(timer);
    }
    function send(action: StageAction, seconds = 0) {
      const sequence = ++latest;
      if (timer !== null) clearTimeout(timer);
      if (action === 'play') Player.pause();
      void native().control(handle, action, seconds).then(next => {
        if (!active || latest !== sequence) return;
        setStatus(next);
        if (!next.ended) {
          timer = setTimeout(() => send('state'), next.playing ? 120 : 400);
        }
      }, failed);
    }
    async function prepare() {
      const port = native();
      await port.open(handle, trackId, origin, 'user:' + accountId);
      if (!active) return;
      control.current = send;
      send('state');
    }
    void prepare().catch(failed);
    return () => {
      active = false;
      control.current = null;
      if (timer !== null) clearTimeout(timer);
      if (NativeModules.LoggeRythmKaraoke) {
        void native().close(handle).catch((cause: unknown) => reportPlayerError(s.failed, cause));
      }
    };
  }, [origin, trackId, accountId, attempt, s.failed]);

  if (issue) return (
    <View style={styles.center}>
      <AppText accessibilityRole="alert" color="danger">{s.failed} · {issue}</AppText>
      <ActionButton label={s.retry} onPress={() => { setIssue(''); setStatus(null); setAttempt(n => n + 1); }} />
    </View>
  );
  if (!status) return <ActivityIndicator style={styles.fill} accessibilityLabel={s.loading} color={colors.accent} />;
  const { position, playing, ended, buffering } = status;
  const { lines, synced } = data.lyrics;
  const index = activeLine(lines, position);
  const current = lines[index];
  return (
    <>
      <ScrollView style={styles.fill} contentContainerStyle={styles.center}>
        {!lines.length ? <AppText color="muted">{s.noLyrics}</AppText> : !synced ? (
          lines.map((line, i) => <AppText key={i} variant="title" align="center">{line.text}</AppText>)
        ) : (
          <>
            {index > 0 ? <AppText variant="section" align="center" color="muted">{lines[index - 1].text}</AppText> : null}
            {current ? (
              <AppText testID="karaoke-current-line" variant="hero" align="center">
                {lineParts(current, position).map((part, i) => (
                  <AppText key={i} variant="hero" color={part.sung ? 'accent' : 'primary'}>{part.text}</AppText>
                ))}
              </AppText>
            ) : <AppText variant="section" color="accent">{s.instrumental}</AppText>}
            {lines[index + 1] ? <AppText variant="title" color="secondary" align="center">{lines[index + 1].text}</AppText> : null}
          </>
        )}
        {ended ? <AppText variant="label" align="center" color="accent">{s.nextStep}</AppText> : null}
      </ScrollView>
      <View style={styles.bar}>
        <View style={[styles.elapsed, { width: (Math.min(position / data.duration_s, 1) * 100 + '%') as `${number}%` }]} />
      </View>
      <AppText variant="caption" align="center" color="secondary">{stageClock(position)} / {stageClock(data.duration_s)}</AppText>
      <View style={styles.controls}>
        <ActionButton label="−10" accessibilityLabel={s.seekBack} variant="secondary"
          onPress={() => control.current?.('seek', Math.max(0, position - 10))} />
        <ActionButton label={ended ? s.again : playing ? s.pause : s.play} variant="accent"
          testID="karaoke-play" busy={buffering && !playing} hasTVPreferredFocus
          onPress={() => control.current?.(playing ? 'pause' : 'play')} />
        <ActionButton label="+10" accessibilityLabel={s.seekForward} variant="secondary"
          onPress={() => control.current?.('seek', Math.min(data.duration_s, position + 10))} />
      </View>
    </>
  );
}

export function KaraokeStage({ current, next, accountId, onClose }: StageProps) {
  const s = useKaraokeCopy();
  useKeepAwake('KaraokeStage');
  const insets = useSafeAreaInsets();
  const id = current.song.track_id;
  const data = useQuery({
    queryKey: ['music', 'karaoke', getCurrentApiBase(), accountId, 'data', id],
    queryFn: ({ signal }) => musicRepository.getKaraokeData(id, signal),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} hardwareAccelerated>
      <View testID="karaoke-stage" style={[styles.stage, { paddingTop: insets.top + spacing.md, paddingBottom: insets.bottom + spacing.md }]}>
        <View style={styles.row}>
          <View style={styles.fill}>
            <AppText numberOfLines={1} variant="title" color="accent">{s.now} · {current.singer}</AppText>
            <AppText numberOfLines={1} variant="bodyStrong">{current.song.title} · {current.song.artist}</AppText>
            <AppText numberOfLines={1} color="secondary">{s.next} · {next?.singer ?? s.noNext}</AppText>
          </View>
          <ActionButton variant="secondary" label={s.close} onPress={onClose} />
        </View>
        {data.isPending ? <ActivityIndicator style={styles.fill} color={colors.accent} /> : null}
        {data.isError ? (
          <View style={styles.center}>
            <AppText color="danger" accessibilityRole="alert">{partyErrorDetail(data.error)}</AppText>
            <ActionButton label={s.retry} onPress={() => void data.refetch()} />
          </View>
        ) : null}
        {data.data ? <Performance key={current.id} data={data.data} accountId={accountId} /> : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, backgroundColor: colors.background, paddingHorizontal: spacing.md, gap: spacing.sm },
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  center: { flexGrow: 1, gap: spacing.lg, alignItems: 'center', justifyContent: 'center' },
  bar: { height: 5, borderRadius: radii.pill, backgroundColor: colors.surfacePressed, overflow: 'hidden' },
  elapsed: { height: 5, backgroundColor: colors.accent },
  controls: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.xs },
});
