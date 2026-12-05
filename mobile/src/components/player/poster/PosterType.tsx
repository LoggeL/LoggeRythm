import React, { useState } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { fitPosterRows, MEASURE_SIZE, type PosterTheme } from '../../../screens/posterModel';

/** Android's condensed system face stands in for the web's Bricolage poster cut. */
export const POSTER_FONT: TextStyle = {
  fontFamily: 'sans-serif-condensed',
  fontWeight: '900',
  includeFontPadding: false,
  textTransform: 'uppercase',
};

/** Row pitch as a multiple of the size; capitals leave little between rows. */
const PITCH = 0.98;
/** Line box high enough for the dots of Ä, Ö and Ü; rows overlap by the difference. */
const LINE_BOX = 1.15;
/** Two probes whose difference is the width of one space. */
const SPACED_PROBE = 'H H';
const CLOSED_PROBE = 'HH';

/** Word widths at MEASURE_SIZE. Words never contain spaces, so the probes cannot collide. */
const widthCache = new Map<string, number>();

export interface PosterTypeWord {
  text: string;
  /** Sung share of the word, 0–1. */
  progress: number;
}

export interface PosterTypeProps {
  testID?: string;
  words: readonly PosterTypeWord[];
  /** Words of the next line, measured early so it appears without a blank frame. */
  ahead?: readonly string[];
  width: number;
  height: number;
  theme: PosterTheme;
  maxRows?: number;
  maxSize: number;
}

const Glyphs = React.memo(function Glyphs({
  text,
  size,
  width,
  progress,
  fg,
  faint,
}: {
  text: string;
  size: number;
  width: number;
  progress: number;
  fg: string;
  faint: string;
}) {
  const type = [POSTER_FONT, { fontSize: size, lineHeight: size * LINE_BOX }];
  const set = (color: string) => (
    <Text allowFontScaling={false} numberOfLines={1} style={[type, { color }]}>
      {text}
    </Text>
  );
  if (progress <= 0) return set(faint);
  if (progress >= 1) return set(fg);
  return (
    <View>
      {set(faint)}
      <View style={[styles.sung, { width: width * progress }]}>
        <Text
          allowFontScaling={false}
          numberOfLines={1}
          style={[type, { color: fg, width: width + size * 0.2 }]}
        >
          {text}
        </Text>
      </View>
    </View>
  );
});

/**
 * Sets the words row by row so the block fills the box, like a letterpress gig
 * poster. Widths are measured once per word with hidden texts.
 */
export function PosterType({
  testID,
  words,
  ahead = [],
  width,
  height,
  theme,
  maxRows = 4,
  maxSize,
}: PosterTypeProps) {
  const [, setMeasured] = useState(0);
  const keys = words.map((word) => word.text.toLocaleUpperCase());
  const wanted = [...keys, ...ahead.map((word) => word.toLocaleUpperCase()), SPACED_PROBE, CLOSED_PROBE];
  const missing = [...new Set(wanted)].filter((key) => !widthCache.has(key));

  const record = (key: string) => (event: LayoutChangeEvent) => {
    widthCache.set(key, event.nativeEvent.layout.width);
    setMeasured((count) => count + 1);
  };

  const measurer = missing.length > 0 ? (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.measurer}
    >
      {missing.map((key) => (
        <Text
          key={key}
          allowFontScaling={false}
          numberOfLines={1}
          onLayout={record(key)}
          style={[POSTER_FONT, styles.probe]}
        >
          {key}
        </Text>
      ))}
    </View>
  ) : null;

  let rows: React.ReactNode = null;
  const ready = [...keys, SPACED_PROBE, CLOSED_PROBE].every((key) => widthCache.has(key));
  if (ready && width > 0 && height > 0) {
    const widths = keys.map((key) => widthCache.get(key) as number);
    const space = (widthCache.get(SPACED_PROBE) as number) - (widthCache.get(CLOSED_PROBE) as number);
    rows = fitPosterRows(widths, space, { width: width * 0.97, height: height * 0.94 }, {
      lineHeight: PITCH,
      maxRows,
      maxSize,
    }).map((row) => (
      <View
        key={row.from}
        style={[
          styles.row,
          { height: row.size * PITCH, columnGap: (space * row.size) / MEASURE_SIZE },
        ]}
      >
        {words.slice(row.from, row.to).map((word, offset) => (
          <Glyphs
            key={row.from + offset}
            text={word.text}
            size={row.size}
            width={(widths[row.from + offset] * row.size) / MEASURE_SIZE}
            progress={word.progress}
            fg={theme.fg}
            faint={theme.faint}
          />
        ))}
      </View>
    ));
  }

  return (
    <View
      testID={testID}
      // Not `accessible`: on a TV that would make the print a D-pad stop that does nothing.
      accessibilityLabel={words.map((word) => word.text).join(' ')}
      // As tall as its rows, so whatever precedes it stays on top of the print.
      style={{ width }}
    >
      {measurer}
      {rows}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end' },
  sung: { position: 'absolute', top: 0, bottom: 0, left: 0, overflow: 'hidden' },
  // Wide enough that no word at MEASURE_SIZE wraps while being measured.
  measurer: { position: 'absolute', top: 0, left: 0, width: 4000, opacity: 0 },
  probe: { alignSelf: 'flex-start', fontSize: MEASURE_SIZE },
});
