import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { LyricHit } from '../../api/types';
import { resolveServerUrl } from '../../api/url';
import { getCurrentApiBase } from '../../config';
import { useActiveConnectSelector } from '../../connect/activeConnect';
import { strings } from '../../localization';
import { selectPartyFollowing, useActivePartySelector } from '../../party/activeParty';
import { formatSearchDuration } from '../../screens/searchModel';
import { colors, layout, radii, spacing } from '../../theme';
import { AppText, Artwork, PressableScale } from '../ui';

interface Props {
  hit: LyricHit;
  onPlay: (at?: number) => void;
}

export function LyricResultRow({ hit, onPlay }: Props) {
  const { track, excerpt, highlights, times, approximate } = hit;
  const remote = useActiveConnectSelector((snapshot) => snapshot.isControllingRemote);
  const following = useActivePartySelector(selectPartyFollowing);
  const s = strings.search;
  const [expanded, setExpanded] = useState(false);
  const visible = expanded || times.length <= 4 ? times : [times[0], times[1], times[times.length - 1]];
  const cover = track.cover.startsWith('/') ? resolveServerUrl(track.cover, getCurrentApiBase()) : track.cover;
  return (
    <View testID={'lyric-hit-' + track.id} style={styles.row}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={[track.title, track.artist, excerpt].join(', ')}
        onPress={() => onPlay()}
        style={styles.song}
      >
        <Artwork uri={cover} size={layout.artwork.sm} shape="square" icon="music" />
        <View style={styles.copy}>
          <AppText variant="label" numberOfLines={1}>
            {track.title} <AppText variant="callout" color="secondary">· {track.artist}</AppText>
          </AppText>
          <AppText variant="callout">
            {excerpt.split(' ').map((word, i) => highlights.includes(i)
              ? <AppText key={i} variant="label" color="accent">{word} </AppText>
              : word + ' ')}
          </AppText>
        </View>
      </PressableScale>
      <View style={styles.times}>
        {approximate ? <AppText variant="caption" color="muted">{s.lyricNear}</AppText> : null}
        {times.length === 0 || remote || following ? (
          <AppText variant="caption" color="muted">{times.length ? s.lyricLocal : s.lyricUntimed}</AppText>
        ) : visible.map(at => {
          const label = at === 0 ? '0:00' : formatSearchDuration(at)!;
          return (
            <PressableScale
              key={at}
              testID={'lyric-seek-' + track.id + '-' + at}
              accessibilityRole="button"
              accessibilityLabel={s.lyricJump(track.title, label)}
              onPress={() => onPlay(at)}
              style={styles.time}
            >
              <AppText variant="label" color="accent" style={styles.timeText}>{label}</AppText>
            </PressableScale>
          );
        })}
        {!remote && !following && times.length > 4 ? (
          <PressableScale accessibilityRole="button" accessibilityState={{ expanded }}
            testID={'lyric-times-' + track.id} onPress={() => setExpanded(!expanded)} style={styles.time}>
            <AppText variant="label">{s.lyricTimes(times.length, expanded)}</AppText>
          </PressableScale>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: layout.pagePadding, paddingVertical: spacing.sm, gap: spacing.sm },
  song: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  copy: { flex: 1, gap: spacing.xs },
  times: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center',
    paddingLeft: layout.artwork.sm + spacing.md },
  time: { backgroundColor: colors.surfaceElevated, borderRadius: radii.pill,
    paddingHorizontal: spacing.md, minHeight: 44, justifyContent: 'center' },
  timeText: { fontVariant: ['tabular-nums'] },
});
