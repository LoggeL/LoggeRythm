import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { LyricsResponse, Track } from '../../../api/types';
import { trackArtistLabel } from '../../../api/trackArtists';
import { useEffectiveProgress } from '../../../connect/effectivePlaybackState';
import { getConnectivitySnapshot, subscribeConnectivity } from '../../../connectivity/store';
import { musicQueries } from '../../../data';
import { posterStrings } from '../../../localization/posterStrings';
import { activeLyricIndex, needsWordTimings } from '../../../screens/lyricsModel';
import { recognitionState } from '../lyrics/recognition';
import {
  countInDots,
  posterWords,
  sungUntil,
  wordProgress,
  type PosterTheme,
} from '../../../screens/posterModel';
import { PosterButton } from './PosterButton';
import { useSmoothPosition } from './posterHooks';
import { POSTER_FONT, PosterType, type PosterTypeWord } from './PosterType';

/** Word times and queries exist for Deezer tracks only. */
const DEEZER_TRACK_ID = /^\d+$/;
/** A word starts to fill this much before its timestamp, like the lyrics panel. */
const WORD_LEAD_SEC = 0.12;
const MAX_LINE_SIZE = 128;
const NOTE_ROW_HEIGHT = 40;

interface StageLyrics {
  response: LyricsResponse | undefined;
  loading: boolean;
  status: string | null;
  canRetry: boolean;
  retry: () => void;
}

/** The same queries as the lyrics panel, so both share one cache. */
function useStageLyrics(track: Track): StageLyrics {
  const lookup = { album: track.album, durationSec: track.duration_sec };
  const standard = useQuery(musicQueries.lyrics(track.artist, track.title, track.id, 'default', lookup));
  const connectivity = useSyncExternalStore(
    subscribeConnectivity,
    getConnectivitySnapshot,
    getConnectivitySnapshot,
  );
  const wantWords = DEEZER_TRACK_ID.test(track.id) && needsWordTimings(standard.data);
  const words = useQuery({
    ...musicQueries.lyrics(track.artist, track.title, track.id, 'words', lookup),
    enabled: wantWords && connectivity.status !== 'offline',
  });
  const task = wantWords ? words : standard;
  const offline = connectivity.status === 'offline' || task.fetchStatus === 'paused';
  const { recognition, taskError } = recognitionState(task, offline);
  const error = !task.isFetching && taskError ? String(taskError) : null;
  useEffect(() => {
    if (error !== null) {
      console.error(`[LoggeRythm] Poster lyrics for track ${track.id} failed: ${error}`);
    }
  }, [track.id, error]);
  const response = wantWords && words.data?.lines?.length ? words.data : standard.data;
  const readable = !!response?.lines?.length || !!response?.instrumental;
  const status = (() => {
    if (offline) return readable ? null : posterStrings.offline;
    if (error !== null) {
      if (wantWords) return posterStrings.wordsFailed;
      return readable ? posterStrings.updateFailed : posterStrings.lyricsFailed;
    }
    return recognition;
  })();
  return {
    response,
    status,
    loading: !readable && (standard.isPending || standard.isFetching),
    canRetry: !offline && error !== null,
    retry: () => void task.refetch(),
  };
}

export interface PosterStageProps {
  track: Track;
  /** The track with complete credits, for the title print. */
  displayTrack: Track;
  playing: boolean;
  theme: PosterTheme;
}

/**
 * The poster's type: the line being sung fills the column and its words fill as
 * they are sung. Without timed lyrics the title is the print.
 */
export function PosterStage({ track, displayTrack, playing, theme }: PosterStageProps) {
  const lyrics = useStageLyrics(track);
  const { position } = useEffectiveProgress(0.25);
  const time = useSmoothPosition(position, playing);
  const [box, setBox] = useState({ width: 0, height: 0 });

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width !== box.width || height !== box.height) setBox({ width, height });
  };

  const { response } = lyrics;
  const timed = response?.synced === true && response.instrumental !== true;
  const lines = timed ? response.lines ?? [] : [];
  const active = activeLyricIndex(lines, time);
  const line = active >= 0 ? lines[active] : null;
  const next = lines[active + 1] ?? null;

  const titleWords: PosterTypeWord[] = posterWords({ t: 0, text: displayTrack.title })
    .map(({ text }) => ({ text, progress: 1 }));
  const words: PosterTypeWord[] = line === null
    ? titleWords
    : posterWords(line).map(({ text, timing }) => ({
      text,
      progress: timing === null ? 1 : wordProgress(timing, time + WORD_LEAD_SEC),
    }));
  const dots = timed ? countInDots(time, next?.t ?? null, sungUntil(line)) : null;

  const note = (() => {
    if (lyrics.status !== null) return lyrics.status;
    if (lyrics.loading) return posterStrings.lyricsLoading;
    if (response === undefined) return posterStrings.noLyrics;
    if (response.instrumental === true) return posterStrings.instrumental;
    if (!response.lines?.length) return posterStrings.noLyrics;
    if (!response.synced) return posterStrings.unsynced;
    return response.ai_generated ? posterStrings.aiHeard : null;
  })();

  return (
    <View testID="poster-stage" style={styles.stage} onLayout={onLayout}>
      {line === null ? (
        <Text allowFontScaling={false} numberOfLines={1} style={[POSTER_FONT, styles.byline, { color: theme.soft }]}>
          {trackArtistLabel(displayTrack)}
        </Text>
      ) : null}
      <PosterType
        testID={line === null ? 'poster-title' : 'poster-line'}
        words={words}
        ahead={next === null ? [] : posterWords(next).map((word) => word.text)}
        width={box.width}
        height={Math.max(0, box.height - NOTE_ROW_HEIGHT - (line === null ? styles.byline.lineHeight : 0))}
        maxSize={MAX_LINE_SIZE}
        theme={theme}
      />
      <View style={styles.noteRow}>
        {dots !== null ? (
          <View accessibilityLabel={posterStrings.countIn(dots)} style={styles.dots}>
            {[1, 2, 3].map((beat) => (
              <View
                key={beat}
                style={[styles.dot, { backgroundColor: beat <= dots ? theme.fg : theme.faint }]}
              />
            ))}
          </View>
        ) : null}
        <View style={styles.noteTexts}>
          {next !== null ? (
            <Text allowFontScaling={false} numberOfLines={1} style={[POSTER_FONT, styles.next, { color: theme.soft }]}>
              {next.text.trim() || '♪'}
            </Text>
          ) : null}
          {note !== null ? (
            <Text
              testID="poster-note"
              accessibilityLiveRegion="polite"
              allowFontScaling={false}
              numberOfLines={next === null ? 2 : 1}
              style={[styles.note, { color: theme.soft }]}
            >
              {note}
            </Text>
          ) : null}
        </View>
        {lyrics.canRetry ? (
          <PosterButton
            testID="poster-lyrics-retry"
            theme={theme}
            size="sm"
            label={posterStrings.retry}
            accessibilityLabel={posterStrings.retry}
            onPress={lyrics.retry}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Stretches to the row, so the measured box is the room the type may fill.
  stage: { flex: 1, minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-end' },
  byline: { fontSize: 22, lineHeight: 28 },
  noteRow: { height: NOTE_ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 12 },
  noteTexts: { flex: 1, minWidth: 0 },
  next: { fontSize: 17, lineHeight: 21 },
  note: { fontFamily: 'monospace', fontSize: 11, lineHeight: 15 },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { width: 12, height: 12, borderRadius: 6 },
});
