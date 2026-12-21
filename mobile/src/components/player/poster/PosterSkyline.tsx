import Slider from '@react-native-community/slider';
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useEffectiveProgress } from '../../../connect/effectivePlaybackState';
import { strings } from '../../../localization';
import type { PosterTheme } from '../../../screens/posterModel';
import {
  sampleWaveformPeaks,
  unexpectedAudioMetaFailure,
  useTrackAudioMeta,
} from '../WaveformScrubber';

const BAR_COUNT = 110;
const BAR_HEIGHT = 30;
/** One D-Pad press on the slider. */
const SEEK_STEP_SEC = 5;
/** A D-Pad press never ends a "sliding" gesture, so seek once the presses stop. */
const SEEK_IDLE_MS = 600;
/** Show the chosen spot until the player reports it, at most this long. */
const SEEK_SETTLE_MS = 2_000;

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  return `${Math.floor(safe / 60)}:${Math.floor(safe % 60).toString().padStart(2, '0')}`;
}

export interface PosterSkylineProps {
  trackId: string;
  theme: PosterTheme;
  onSeek: (seconds: number) => void;
}

/** The track's loudness as a skyline, printed solid up to the playhead, with the D-Pad seek bar. */
export const PosterSkyline = React.memo(function PosterSkyline({ trackId, theme, onSeek }: PosterSkylineProps) {
  const { position, duration } = useEffectiveProgress(0.5);
  const meta = useTrackAudioMeta(trackId);
  const metaFailure = unexpectedAudioMetaFailure(meta.error);
  // The TV poster has no room for an expander: the line names the cause itself.
  const metaDefect = metaFailure?.detail !== undefined;
  const metaError = metaFailure === null
    ? null
    : metaFailure.detail === undefined
      ? metaFailure.message
      : `${metaFailure.message} (${metaFailure.detail})`;
  const [chosen, setChosen] = useState<{ trackId: string; seconds: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (metaDefect) {
      console.error(`[LoggeRythm] Unexpected waveform audio-meta failure for track ${trackId}:`, meta.error);
    }
  }, [meta.error, metaDefect, trackId]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [trackId],
  );

  const choose = (seconds: number) => {
    setChosen({ trackId, seconds });
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      onSeek(seconds);
      timer.current = setTimeout(() => setChosen(null), SEEK_SETTLE_MS);
    }, SEEK_IDLE_MS);
  };

  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const shown = chosen?.trackId === trackId ? chosen.seconds : position;
  const clamped = Math.max(0, Math.min(Number.isFinite(shown) ? shown : 0, length));
  const bars = sampleWaveformPeaks(meta.data?.peaks ?? [], BAR_COUNT);
  const played = length > 0 ? Math.round((clamped / length) * bars.length) : 0;

  return (
    <View testID="poster-skyline">
      {bars.length > 0 ? (
        <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.skyline}>
          {bars.map((peak, index) => (
            <View
              key={index}
              style={[
                styles.bar,
                { height: Math.round(peak * BAR_HEIGHT), backgroundColor: index < played ? theme.fg : theme.faint },
              ]}
            />
          ))}
        </View>
      ) : metaError !== null ? (
        <Text accessibilityRole="alert" allowFontScaling={false} numberOfLines={2} style={[styles.error, { color: theme.soft }]}>
          {metaError}
        </Text>
      ) : null}
      <View style={styles.seekRow}>
        <Text allowFontScaling={false} style={[styles.time, { color: theme.fg }]}>
          {formatTime(clamped)}
        </Text>
        <Slider
          testID="poster-seek"
          accessibilityLabel={strings.player.playbackPosition}
          accessibilityValue={{ min: 0, max: Math.max(length, 1), now: clamped }}
          disabled={length === 0}
          style={styles.slider}
          minimumValue={0}
          maximumValue={Math.max(length, 1)}
          step={SEEK_STEP_SEC}
          value={clamped}
          minimumTrackTintColor={theme.fg}
          maximumTrackTintColor={theme.faint}
          thumbTintColor={theme.fg}
          onValueChange={choose}
        />
        <Text allowFontScaling={false} style={[styles.time, styles.total, { color: theme.fg }]}>
          {formatTime(length)}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  skyline: {
    height: BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginHorizontal: 56,
  },
  bar: { width: 3 },
  error: { fontFamily: 'monospace', fontSize: 11, marginHorizontal: 56 },
  seekRow: { height: 28, flexDirection: 'row', alignItems: 'center' },
  time: { width: 40, fontFamily: 'monospace', fontSize: 12 },
  total: { textAlign: 'right' },
  slider: { flex: 1, height: 28 },
});
