import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { LyricsVariant } from '../../../api/endpoints';
import type { LyricsResponse } from '../../../api/types';
import { strings } from '../../../localization';
import { wave2Strings } from '../../../localization/wave2Strings';
import { lyricsSourceKind } from '../../../screens/lyricsModel';
import { colors, metrics, opacity, radii, spacing } from '../../../theme';
import AppIcon, { type AppIconName } from '../../AppIcon';
import { AppText, createFocusRingController, FocusRingOverlay } from '../../ui';

/** Visible pill height; the switch itself stays 48dp tall. */
const PILL_HEIGHT = 32;

function Badge({ testID, label }: { testID: string; label: string }) {
  return (
    <View testID={testID} style={styles.badge}>
      <AppText variant="micro" color="secondary">{label}</AppText>
    </View>
  );
}

interface HeaderToggleProps {
  testID: string;
  checked: boolean;
  icon: AppIconName;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}

function HeaderToggle({ testID, checked, icon, label, accessibilityLabel, onPress }: HeaderToggleProps) {
  const focusController = createFocusRingController();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked }}
      accessibilityLabel={accessibilityLabel}
      focusable
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={onPress}
      style={({ pressed }) => [styles.toggle, pressed ? styles.pressed : null]}
    >
      <View style={[styles.pill, checked ? styles.pillActive : null]}>
        <AppIcon name={icon} size={16} color={checked ? colors.accentSoft : colors.textSecondary} />
        <AppText variant="caption" color={checked ? 'accent' : 'secondary'} numberOfLines={1}>
          {label}
        </AppText>
        <FocusRingOverlay controller={focusController} borderRadius={radii.pill} />
      </View>
    </Pressable>
  );
}

export interface LyricsHeaderProps {
  response: LyricsResponse | undefined;
  variant: LyricsVariant;
  onToggleVariant?: () => void;
  translationOn: boolean;
  onToggleTranslation?: () => void;
}

/**
 * Title, the two switches and only the marks that change how to read the text:
 * lines that do not follow the song, and words written down by an AI. Where
 * the text comes from stands below it, see LyricsSourceLine.
 */
export function LyricsHeader({
  response,
  variant,
  onToggleVariant,
  translationOn,
  onToggleTranslation,
}: LyricsHeaderProps) {
  const hasLines = (response?.lines?.length ?? 0) > 0;
  return (
    <View style={styles.header}>
      <View style={styles.heading}>
        <AppText accessibilityRole="header" variant="overline" color="secondary">
          {strings.player.lyrics.title}
        </AppText>
        {hasLines && response?.synced !== true ? (
          <Badge testID="lyrics-unsynced" label={strings.player.lyrics.notSynchronized} />
        ) : null}
        {response?.ai_generated ? (
          <Badge testID="lyrics-ai-generated" label={strings.player.lyrics.aiGenerated} />
        ) : null}
      </View>
      <View style={styles.toggles}>
        {onToggleVariant !== undefined ? (
          <HeaderToggle
            testID="lyrics-variant-toggle"
            checked={variant === 'ai'}
            icon="auto-fix"
            label={strings.player.lyrics.aiVariant}
            accessibilityLabel={strings.player.lyrics.showAiVariant}
            onPress={onToggleVariant}
          />
        ) : null}
        {onToggleTranslation !== undefined ? (
          <HeaderToggle
            testID="lyrics-translate-toggle"
            checked={translationOn}
            icon="translate"
            label={strings.player.lyrics.translate}
            accessibilityLabel={strings.player.lyrics.showTranslation}
            onPress={onToggleTranslation}
          />
        ) : null}
      </View>
    </View>
  );
}

function sourceLabel(response: LyricsResponse): string | null {
  const { source, sources } = strings.player.lyrics;
  switch (lyricsSourceKind(response.source)) {
    case 'lrclib':
      return source(sources.lrclib);
    case 'loggerythm-ai':
      return source(sources.loggerythmAi);
    case 'external':
      return source(sources.external);
    case null:
      return null;
  }
}

/** How much of a server-timed text follows word by word; null when all of it does. */
function timingLabel(response: LyricsResponse): string | null {
  const alignment = response.synced ? response.word_alignment : undefined;
  if (alignment === undefined || alignment.aligned_lines >= alignment.text_lines) return null;
  const hasWords = (response.lines ?? []).some((line) => (line.words?.length ?? 0) > 0);
  return hasWords
    ? wave2Strings.lyrics.wordLines(alignment.aligned_lines, alignment.text_lines)
    : wave2Strings.lyrics.lineByLine;
}

/** Quiet line at the end of the text: its source and how it is timed. */
export function LyricsSourceLine({ response }: { response: LyricsResponse }) {
  const facts = [sourceLabel(response), timingLabel(response)].filter((fact) => fact !== null);
  if (facts.length === 0) return null;
  return (
    <AppText testID="lyrics-source" variant="caption" color="muted" style={styles.source}>
      {facts.join(' · ')}
    </AppText>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: spacing.sm,
    minHeight: metrics.minimumTouchTarget,
  },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  badge: {
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
  },
  toggles: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginLeft: 'auto' },
  toggle: { minHeight: metrics.minimumTouchTarget, justifyContent: 'center' },
  pill: {
    height: PILL_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
  },
  pillActive: { backgroundColor: colors.accentSubtle },
  pressed: { opacity: opacity.pressed },
  source: { paddingTop: spacing.lg, paddingHorizontal: spacing.xxs },
});
