import React from 'react';
import type { TextStyle } from 'react-native';
import { StyleSheet } from 'react-native';
import type { HomeShelf } from '../../api/types';
import { isRemoteOffline } from '../../data/remoteState';
import { strings } from '../../localization';
import { daypartMixStrings } from '../../localization/daypartMixStrings';
import { promptMixStrings } from '../../localization/promptMixStrings';
import { wave2Strings } from '../../localization/wave2Strings';
import type { HomeFeedSection } from '../../screens/useHomeFeed';
import { layout } from '../../theme';
import { ErrorState } from '../ui';
import { mergeForYouSources, withOfflineMixSource } from './forYouMixes';
import { HomeShelfRail } from './HomeRails';
import { HomeSection } from './HomeSection';

export interface ForYouHomeSectionProps {
  /** `GET /api/home/daypart-mix` as rail shelves (`daypartRailShelves`): „Dein Freitagabend“. */
  daypartMix: HomeFeedSection<readonly HomeShelf[]>;
  /** `GET /api/home/personal-mixes`: Auf Dauerschleife, Wiederentdeckt, Unheard Cuts. */
  personalMixes: HomeFeedSection<readonly HomeShelf[]>;
  /** The other Home mixes. */
  mixes: HomeFeedSection<readonly HomeShelf[]>;
  /** "Mixe offline halten": kept mixes (downloaded tracks only), shown when both sources are offline. */
  offlineMixes?: readonly HomeShelf[];
  cardSize?: number;
  paddingHorizontal?: number;
  gap?: number;
  tvMode?: boolean;
  titleStyle?: TextStyle;
  subtitleStyle?: TextStyle;
  onCardFocus?: (focusKey: string) => void;
  onOpenMix: (shelf: HomeShelf) => void;
  /** „Mix beschreiben" link in the rail header. */
  onOpenPromptMix: () => void;
}

/**
 * The one "Für dich" rail on Home: the Tagesmix first (its own source, so a
 * Deezer failure gets its own notice), then the personal mixes, then the other
 * mixes, de-duplicated. The server leaves out a history playlist when there is
 * too little listening history, so it simply gets no card here. A source that
 * failed while the other one has cards keeps its own notice and retry below
 * the rail.
 */
export function ForYouHomeSection({
  daypartMix,
  personalMixes,
  mixes,
  offlineMixes = [],
  cardSize,
  paddingHorizontal,
  gap,
  tvMode,
  titleStyle,
  subtitleStyle,
  onCardFocus,
  onOpenMix,
  onOpenPromptMix,
}: ForYouHomeSectionProps) {
  const rail = mergeForYouSources(withOfflineMixSource(
    [
      { id: 'daypart-mix', label: daypartMixStrings.source, section: daypartMix },
      { id: 'personal-mixes', label: wave2Strings.homeMixes.personalSource, section: personalMixes },
      { id: 'mixes', label: wave2Strings.homeMixes.mixesSource, section: mixes },
    ],
    offlineMixes,
    strings.home.offlineMixesSource,
  ));
  const noticeStyle =
    paddingHorizontal === undefined ? styles.gutter : { marginHorizontal: paddingHorizontal };

  return (
    <HomeSection
      id="mixes"
      title={strings.home.mixes}
      headerAction={{
        label: promptMixStrings.title,
        accessibilityLabel: promptMixStrings.entryAccessibility,
        testID: 'home-section-mixes-prompt-mix',
        onPress: onOpenPromptMix,
      }}
      {...rail.state}
      skeletonVariant="card"
      skeletonCardSize={cardSize}
      paddingHorizontal={paddingHorizontal}
      tvMode={tvMode}
      empty={rail.empty}
    >
      {rail.shelves.length > 0 ? (
        <HomeShelfRail
          id="mixes"
          testIdPrefix="home-shelf-card-mixes"
          shelves={rail.shelves}
          action="open"
          cardSize={cardSize}
          paddingHorizontal={paddingHorizontal}
          gap={gap}
          titleStyle={titleStyle}
          subtitleStyle={subtitleStyle}
          onCardFocus={onCardFocus}
          onPress={onOpenMix}
        />
      ) : null}
      {rail.failed.map((source) => {
        const { error, fetchStatus, onRetry } = source.section.state;
        const offline = isRemoteOffline(error, fetchStatus);
        return (
          <ErrorState
            key={source.id}
            kind={offline ? 'offline' : 'error'}
            testID={`home-section-mixes-${source.id}-${offline ? 'offline' : 'error'}`}
            title={source.label}
            message={offline ? strings.home.sectionOffline : strings.home.sectionLoadFailed}
            onRetry={onRetry}
            retryBusy={fetchStatus === 'fetching'}
            retryAccessibilityLabel={strings.home.retrySection(source.label)}
            retryTestID={`home-section-mixes-${source.id}-retry`}
            style={noticeStyle}
          />
        );
      })}
    </HomeSection>
  );
}

const styles = StyleSheet.create({
  gutter: { marginHorizontal: layout.pagePadding },
});
