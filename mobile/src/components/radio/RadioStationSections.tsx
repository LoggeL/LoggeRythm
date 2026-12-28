import React from 'react';
import {
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { trackArtistLabel } from '../../api/trackArtists';
import { strings } from '../../localization';
import { layout, spacing } from '../../theme';
import { AppText, IconButton, SectionHeader, Surface } from '../ui';
import { RadioOnAirStatus } from './RadioOnAirStatus';
import { RadioSection } from './RadioSection';
import { RadioStationCard } from './RadioStationCard';
import { useOnAirStation } from './useOnAirStation';
import { stationContextId } from '../../screens/radioModel';
import type { RadioShelf, RadioStations } from './useRadioStations';

/**
 * The radio shelves of the Entdecken screen: personal stations, mood stations
 * and genre radio. Navigation errors stay next to the relevant shelf.
 *
 * The on-air state (`useOnAirStation`, which follows every track change and
 * play/pause) is read here, inside the shelves and the on-air line, and not by
 * the Entdecken screen: player updates then re-render only the station rails,
 * never the catalog shelves between them.
 */
interface StationShelfProps {
  radio: RadioStations;
  /** Horizontal rail padding/gap; TV passes its own overscan-aware values. */
  railStyle: StyleProp<ViewStyle>;
  /** Horizontal page gutter for the shelf's navigation error banner. */
  gutterStyle: StyleProp<ViewStyle>;
  /** TV initial D-pad focus, applied to the shelf's first station. */
  entryFocus?: StationEntryFocus;
}

export interface StationEntryFocus {
  hasTVPreferredFocus?: boolean;
  onFocus: () => void;
}

function RadioNavigationErrorBanner({
  radio,
  shelf,
  style,
}: {
  radio: RadioStations;
  shelf: RadioShelf;
  style: StyleProp<ViewStyle>;
}) {
  if (radio.navigationError !== shelf) return null;
  return (
    <Surface
      testID="radio-error"
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={[style, styles.errorBanner]}
    >
      <View style={styles.errorText}>
        <AppText variant="callout" color="danger">{strings.radio.openFailed}</AppText>
      </View>
      <IconButton
        testID="radio-error-dismiss"
        icon="close"
        size="sm"
        accessibilityLabel={strings.radio.dismissError}
        onPress={radio.dismissNavigationError}
      />
    </Surface>
  );
}

/** The live "on air" line under the Entdecken title; subscribes to the player itself. */
export function OnAirStationStatus({ style }: { style: StyleProp<ViewStyle> }) {
  return <RadioOnAirStatus onAir={useOnAirStation()} style={style} />;
}

/** "Für dich gemacht": track radios seeded from the listener's recent plays. */
export function PersonalStationsSection({
  radio,
  railStyle,
  gutterStyle,
  entryFocus,
}: StationShelfProps) {
  const onAir = useOnAirStation();
  const onAirPlaying = onAir?.playing ?? false;
  return (
    <RadioSection
      id="personal"
      title={strings.radio.personalTitle}
      subtitle={strings.radio.personalSubtitle}
      state={radio.personalState}
      loadingText={strings.radio.personalLoading}
      emptyText={strings.radio.personalEmpty}
      busy={radio.personalBusy}
      onRetry={radio.retryPersonal}
      footer={<RadioNavigationErrorBanner radio={radio} shelf="personal" style={gutterStyle} />}
    >
      <ScrollView
        testID="radio-personal-list"
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={railStyle}
      >
        {radio.personal.map(({ id, track }, index) => (
          <RadioStationCard
            {...(index === 0 ? entryFocus : undefined)}
            key={id}
            testID={`radio-personal-${id}`}
            title={track.title}
            subtitle={trackArtistLabel(track)}
            cover={track.cover}
            variant="personal"
            onAir={onAir?.id === String(track.id)}
            onAirPlaying={onAirPlaying}
            onPress={() => radio.openPersonal(track)}
          />
        ))}
      </ScrollView>
    </RadioSection>
  );
}

/** "Stimmungs-Radios": fixed mood stations, resolved when the station page opens. */
export function MoodStationsSection({
  radio,
  railStyle,
  gutterStyle,
  entryFocus,
  compactWidth,
  titleStyle,
}: StationShelfProps & {
  /** Android TV: low cards of this width, all moods side by side. */
  compactWidth?: number;
  titleStyle?: TextStyle;
}) {
  const onAir = useOnAirStation();
  const onAirPlaying = onAir?.playing ?? false;
  return (
    <View testID="radio-section-moods" style={styles.section}>
      <SectionHeader title={strings.radio.moodsTitle} />
      <ScrollView
        testID="radio-mood-list"
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={railStyle}
      >
        {radio.moods.map((mood, index) => {
          const key = stationContextId({ kind: 'mood', stationId: mood.tag });
          return (
            <RadioStationCard
              {...(index === 0 ? entryFocus : undefined)}
              compactWidth={compactWidth}
              titleStyle={titleStyle}
              key={mood.tag}
              testID={`radio-mood-${mood.tag}`}
              title={strings.radio.moods[mood.tag].title}
              // Under "Stimmungs-Radios" the mood's name is enough and never breaks mid-word.
              compactLabel={strings.home.moods[mood.tag]}
              variant="mood"
              cover=""
              onAir={onAir?.id === key}
              onAirPlaying={onAirPlaying}
              onPress={() => radio.openMood(mood.tag)}
            />
          );
        })}
      </ScrollView>
      <RadioNavigationErrorBanner radio={radio} shelf="mood" style={gutterStyle} />
    </View>
  );
}

/** "Genre-Radios": one station per Deezer genre. */
export function GenreStationsSection({ radio, railStyle, gutterStyle }: StationShelfProps) {
  const onAir = useOnAirStation();
  const onAirPlaying = onAir?.playing ?? false;
  return (
    <RadioSection
      id="genres"
      title={strings.radio.genresTitle}
      state={radio.genreState}
      loadingText={strings.radio.genresLoading}
      emptyText={strings.radio.genresEmpty}
      busy={radio.genresBusy}
      onRetry={radio.retryGenres}
      footer={<RadioNavigationErrorBanner radio={radio} shelf="genre" style={gutterStyle} />}
    >
      <ScrollView
        testID="radio-genre-list"
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={railStyle}
      >
        {radio.genres.map((genre) => {
          const key = stationContextId({ kind: 'genre', stationId: genre.id });
          return (
            <RadioStationCard
              key={genre.id}
              testID={`radio-genre-${genre.id}`}
              title={strings.radio.genreRadio(genre.name)}
              cover={genre.picture}
              variant="genre"
              onAir={onAir?.id === key}
              onAirPlaying={onAirPlaying}
              onPress={() => radio.openGenre(genre.id)}
            />
          );
        })}
      </ScrollView>
    </RadioSection>
  );
}

const styles = StyleSheet.create({
  section: { gap: layout.headerGap },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.md,
    paddingVertical: spacing.xxs,
  },
  errorText: { flex: 1 },
});
