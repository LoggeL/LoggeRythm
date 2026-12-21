import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import type { WrappedExhibition } from '../../api/wrappedExhibitionTypes';
import type { AppLocale } from '../../localization';
import { tx } from '../../localization/wrappedExhibitionStrings';
import { colors, opacity, radii, spacing } from '../../theme';
import { availableExhibitCount, editionLabel } from '../../wrapped/exhibitionModel';
import { wave2Strings } from '../../localization/wave2Strings';
import { AppText, ErrorDetail } from '../ui';

/** Why the Hörjahr of the selected year cannot be shown (409 is an answer, not a failure). */
export type HoerjahrHeroProblem = { kind: 'no_plays' } | { kind: 'error'; detail: string };

export interface HoerjahrHeroProps {
  locale: AppLocale;
  /** Years with plays, newest first; null while they load. */
  years: readonly number[] | null;
  selectedYear: number;
  exhibition: WrappedExhibition | undefined;
  pending: boolean;
  problem: HoerjahrHeroProblem | null;
  onSelectYear: (year: number) => void;
  onOpen: () => void;
  onOpenStudio: () => void;
  onRetry: () => void;
}

const MONO = 'monospace';

/**
 * Year chips, newest first. The selected year is always among them even before it has plays
 * (the current year in early January), so the row never hides the way back to a finished year.
 */
export function hoerjahrChipYears(years: readonly number[], selectedYear: number): number[] {
  const all = years.includes(selectedYear) ? [...years] : [...years, selectedYear];
  return all.sort((a, b) => b - a);
}

/**
 * The Insights entry to the Hörjahr exhibition: a gallery invitation on the exhibition's own wall
 * colour with the five pigments of the year, the edition label and a year row (§6.2).
 */
export function HoerjahrHero({
  locale,
  years,
  selectedYear,
  exhibition,
  pending,
  problem,
  onSelectYear,
  onOpen,
  onOpenStudio,
  onRetry,
}: HoerjahrHeroProps) {
  const t = (key: string, values: Record<string, string | number> = {}) => tx(key, values, locale);
  const wall = exhibition === undefined ? undefined : exhibition.palette.walls[exhibition.palette.default_wall];
  const chipYears = years === null ? null : hoerjahrChipYears(years, selectedYear);
  const ready = exhibition !== undefined && problem === null;
  const cardStyle = [styles.card, wall ? { backgroundColor: wall.bg, borderColor: wall.muted } : null];
  const ink = wall?.ink ?? colors.textPrimary;
  const muted = wall?.muted ?? colors.textSecondary;
  // „STAND …“ only while the year is still running; the finished year edition shows no label.
  const edition = ready ? editionLabel(exhibition, locale) : null;

  return (
    <View testID="hoerjahr-hero" style={cardStyle}>
      <View style={styles.headerRow}>
        <AppText variant="micro" style={[styles.mono, { color: muted }]}>
          {t('chrome.heroEyebrow')}
        </AppText>
        {edition !== null ? (
          <AppText testID="hoerjahr-hero-edition" variant="micro" style={[styles.mono, { color: muted }]} numberOfLines={1}>
            {edition}
          </AppText>
        ) : null}
      </View>

      <AppText variant="hero" style={{ color: ink }} accessibilityRole="header">
        {t('chrome.heroTitle', { year: selectedYear })}
      </AppText>

      {ready ? (
        <>
          <View testID="hoerjahr-hero-pigments" style={styles.pigmentRow} accessible={false}>
            {exhibition.palette.pigments.map((pigment) => (
              <View key={pigment.idx} style={styles.pigment}>
                <View style={[styles.pigmentChip, { backgroundColor: pigment.on_wall[exhibition.palette.default_wall] }]} />
                <AppText variant="micro" style={[styles.mono, { color: muted }]} numberOfLines={1}>
                  {`${pigment.share_pct}%`}
                </AppText>
              </View>
            ))}
          </View>
          <AppText variant="callout" style={{ color: ink }}>
            {t('chrome.heroBody')}
          </AppText>
          <AppText testID="hoerjahr-hero-count" variant="micro" style={[styles.mono, { color: muted }]}>
            {t('chrome.heroCount', { count: availableExhibitCount(exhibition) })}
          </AppText>
          <View style={styles.actions}>
            <Pressable
              testID="hoerjahr-hero-open"
              accessibilityRole="button"
              accessibilityLabel={t('chrome.open')}
              onPress={onOpen}
              style={({ pressed }) => [styles.primary, { backgroundColor: ink }, pressed ? styles.pressed : null]}
            >
              <AppText variant="label" style={{ color: wall?.bg ?? colors.onLight }}>
                {t('chrome.open')}
              </AppText>
            </Pressable>
            <Pressable
              testID="hoerjahr-hero-studio"
              accessibilityRole="button"
              accessibilityLabel={t('chrome.studio')}
              onPress={onOpenStudio}
              style={({ pressed }) => [styles.secondary, { borderColor: muted }, pressed ? styles.pressed : null]}
            >
              <AppText variant="label" style={{ color: ink }}>
                {t('chrome.studio')}
              </AppText>
            </Pressable>
          </View>
        </>
      ) : problem?.kind === 'no_plays' ? (
        <AppText testID="hoerjahr-hero-no-plays" variant="callout" color="secondary">
          {t('chrome.noPlays', { year: selectedYear })}
        </AppText>
      ) : problem?.kind === 'error' ? (
        <View testID="hoerjahr-hero-error" style={styles.errorBox}>
          <AppText variant="callout" color="danger">
            {wave2Strings.insights.yearLoadFailed(selectedYear)}
          </AppText>
          <ErrorDetail testID="hoerjahr-hero-error-detail" detail={problem.detail} />
          <Pressable
            testID="hoerjahr-hero-retry"
            accessibilityRole="button"
            accessibilityLabel={t('chrome.retry')}
            onPress={onRetry}
            style={({ pressed }) => [styles.secondary, { borderColor: colors.border }, pressed ? styles.pressed : null]}
          >
            <AppText variant="label">{t('chrome.retry')}</AppText>
          </Pressable>
        </View>
      ) : (
        <View testID="hoerjahr-hero-loading" style={styles.loadingRow}>
          {pending ? <ActivityIndicator accessible={false} color={colors.textSecondary} size="small" /> : null}
          <AppText variant="callout" color="secondary">
            {t('chrome.loadingYear')}
          </AppText>
        </View>
      )}

      {chipYears !== null && chipYears.length > 1 ? (
        <View
          testID="hoerjahr-hero-years"
          style={styles.yearRow}
          accessibilityRole="radiogroup"
          accessibilityLabel={t('chrome.yearsLabel')}
        >
          {chipYears.map((year) => {
            const selected = year === selectedYear;
            return (
              <Pressable
                key={year}
                testID={`hoerjahr-hero-year-${year}`}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={t('chrome.yearChip', { year })}
                onPress={() => onSelectYear(year)}
                style={({ pressed }) => [
                  styles.yearChip,
                  { borderColor: selected ? ink : muted },
                  selected ? { backgroundColor: ink } : null,
                  pressed ? styles.pressed : null,
                ]}
              >
                <AppText variant="micro" style={[styles.mono, { color: selected ? (wall?.bg ?? colors.onLight) : ink }]}>
                  {String(year)}
                </AppText>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
    padding: spacing.lg,
    borderRadius: radii.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.backdrop,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  mono: {
    fontFamily: MONO,
    letterSpacing: 1.2,
  },
  pigmentRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.xxs,
  },
  pigment: {
    flex: 1,
    gap: spacing.xxs,
  },
  pigmentChip: {
    height: 28,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  primary: {
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    justifyContent: 'center',
    borderRadius: radii.xs,
  },
  secondary: {
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    justifyContent: 'center',
    borderRadius: radii.xs,
    borderWidth: 1,
  },
  pressed: {
    opacity: opacity.pressed,
  },
  errorBox: {
    gap: spacing.sm,
    alignItems: 'flex-start',
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 48,
  },
  yearRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  yearChip: {
    minHeight: 48,
    minWidth: 64,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radii.xs,
  },
});
