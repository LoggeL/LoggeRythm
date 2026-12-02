import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { AppLocale } from '../../localization';
import { tx } from '../../localization/wrappedExhibitionStrings';
import { spacing } from '../../theme';
import type { GuessCandidate, Rect } from '../../wrapped/exhibitionModel';
import { AppText } from '../ui';

export interface GuessOverlayProps {
  locale: AppLocale;
  /** Candidate rects in dp, from `guessCandidateRects` scaled by the stage. */
  rects: readonly Rect[];
  candidates: readonly GuessCandidate[];
  /** Track titles per candidate (hidden in abstrakt mode). */
  titles: readonly string[];
  abstrakt: boolean;
  ink: string;
  muted: string;
  /** Top of the skip action in dp: just above the Werkschild, clear of the painted type. */
  skipTop: number;
  onGuess: (candidate: GuessCandidate) => void;
  onSkip: () => void;
}

/**
 * Three transparent touch targets exactly over the painted guess-board candidates (§6.2), plus a
 * „Überspringen“ action. The board never auto-advances; only a guess or the skip leaves it.
 */
export function GuessOverlay({
  locale,
  rects,
  candidates,
  titles,
  abstrakt,
  ink,
  muted,
  skipTop,
  onGuess,
  onSkip,
}: GuessOverlayProps) {
  if (rects.length !== candidates.length || titles.length !== candidates.length) {
    throw new Error(`Guess board needs matching rects/candidates/titles (${rects.length}/${candidates.length}/${titles.length})`);
  }
  return (
    <View testID="guess-overlay" style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {candidates.map((candidate, i) => {
        const rect = rects[i];
        const label = abstrakt
          ? tx('chrome.guessOptionAbstract', { label: candidate.label }, locale)
          : tx('chrome.guessOption', { label: candidate.label, title: titles[i] }, locale);
        return (
          <Pressable
            key={candidate.label}
            testID={`guess-option-${candidate.label}`}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={() => onGuess(candidate)}
            style={({ pressed }) => [
              styles.target,
              { left: rect.x, top: rect.y, width: rect.w, height: rect.h },
              pressed ? { borderColor: ink } : null,
            ]}
          />
        );
      })}
      <Pressable
        testID="guess-skip"
        accessibilityRole="button"
        accessibilityLabel={tx('chrome.skip', {}, locale)}
        onPress={onSkip}
        style={({ pressed }) => [styles.skip, { top: skipTop, borderColor: muted }, pressed ? { borderColor: ink } : null]}
      >
        <AppText variant="label" style={[styles.mono, { color: ink }]}>
          {tx('chrome.skip', {}, locale).toUpperCase()}
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  target: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  skip: {
    position: 'absolute',
    alignSelf: 'center',
    minHeight: 48,
    paddingHorizontal: spacing.xl,
    justifyContent: 'center',
    borderWidth: 1,
  },
  mono: {
    fontFamily: 'monospace',
    letterSpacing: 1.6,
  },
});
