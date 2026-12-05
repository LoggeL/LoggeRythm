import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import {
  resolveRemoteVisualState,
  type RemoteFetchStatus,
} from '../../data/remoteState';
import { strings } from '../../localization';
import { colors, layout, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import {
  AppText,
  CardRailSkeleton,
  ErrorState,
  RetryButton,
  SectionHeader,
  type CardRailSkeletonVariant,
} from '../ui';
import { HomeTvNotice } from './HomeTvNotice';

/** The remote state of one Home section, straight from its query. */
export interface HomeSectionState {
  /** A successful response exists, including a successful empty one. */
  hasData: boolean;
  pending: boolean;
  fetching: boolean;
  fetchStatus: RemoteFetchStatus;
  stale: boolean;
  error: unknown;
  onRetry: () => void;
}

/** What a section-shaped loading placeholder receives from HomeSection. */
export interface HomeSectionSkeletonProps {
  testID: string;
  accessibilityLabel: string;
}

/** A link in the section header's trailing slot (e.g. „Mix beschreiben" on „Für dich"). */
export interface HomeSectionHeaderAction {
  label: string;
  accessibilityLabel: string;
  testID: string;
  onPress: () => void;
}

export interface HomeSectionProps extends HomeSectionState {
  onLayout?: (event: LayoutChangeEvent) => void;
  id: string;
  title: string;
  subtitle?: string;
  /** Optional header link; the refresh/stale marker sits beside it. */
  headerAction?: HomeSectionHeaderAction;
  /** The successful response has nothing to show; the section then renders nothing. */
  empty: boolean;
  /** Placeholder shaped like the content. Defaults to a card rail. */
  skeleton?: (props: HomeSectionSkeletonProps) => React.ReactElement;
  /** CardRailSkeleton shape variant matching the actual shelf cards (prevents jumps). */
  skeletonVariant?: CardRailSkeletonVariant;
  /** Optional card size override for CardRailSkeleton (e.g. TV card sizing). */
  skeletonCardSize?: number;
  /** Optional genre/landscape card height override for CardRailSkeleton. */
  skeletonCardHeight?: number;
  /** Optional horizontal padding override for 16:9 TV layout. */
  paddingHorizontal?: number;
  /**
   * Android TV: decorative status markers stay non-accessible so Fabric never
   * makes them D-Pad focusable, and failures use the low TV notice.
   */
  tvMode?: boolean;
  children: React.ReactNode;
}

function railSkeleton(
  props: HomeSectionSkeletonProps,
  variant?: CardRailSkeletonVariant,
  size?: number,
  cardHeight?: number,
  paddingHorizontal?: number,
) {
  return (
    <CardRailSkeleton
      {...props}
      {...(variant !== undefined ? { variant } : {})}
      {...(size !== undefined ? { size } : {})}
      {...(cardHeight !== undefined ? { cardHeight } : {})}
      {...(paddingHorizontal !== undefined ? { style: { paddingHorizontal } } : {})}
    />
  );
}

/**
 * One titled block of the Home feed. It owns the whole remote-state contract
 * (`resolveRemoteVisualState`): a content-shaped skeleton, an offline or hard
 * error with the shared retry, and the cached-content notices. A section whose
 * data loaded successfully but is empty renders nothing — Home is the personal
 * page and an empty shelf is no information. Loading and failures always stay
 * visible: an empty cached response whose refresh failed (or that is offline)
 * keeps its header and the notice with the retry. Refreshing and stale are
 * quiet markers in the header's trailing slot, so a background refetch never
 * moves the feed.
 */
export function HomeSection({
  id,
  onLayout,
  title,
  subtitle,
  hasData,
  pending,
  fetching,
  fetchStatus,
  stale,
  error,
  empty,
  onRetry,
  skeleton,
  skeletonVariant,
  skeletonCardSize,
  skeletonCardHeight,
  paddingHorizontal,
  tvMode = false,
  headerAction,
  children,
}: HomeSectionProps): React.ReactElement | null {
  const visual = resolveRemoteVisualState({
    hasData,
    empty,
    pending,
    fetching,
    stale,
    fetchStatus,
    error,
  });
  const retryBusy = fetchStatus === 'fetching';
  const retryLabel = strings.home.retrySection(title);
  const retryTestID = `home-section-${id}-retry`;
  const gutterStyle =
    paddingHorizontal === undefined ? styles.gutter : { marginHorizontal: paddingHorizontal };
  const cachedNoticeStyle =
    paddingHorizontal === undefined
      ? styles.cachedNotice
      : [styles.cachedNotice, { paddingHorizontal }];
  const headerStyle =
    paddingHorizontal === undefined ? undefined : { paddingHorizontal };

  const marker =
    visual.notice === 'refreshing' ? (
      <View
        testID={`home-section-${id}-refreshing`}
        accessible={!tvMode}
        focusable={false}
        importantForAccessibility={tvMode ? 'no-hide-descendants' : undefined}
        accessibilityRole="progressbar"
        accessibilityLabel={`${title}. ${strings.home.sectionRefreshing}`}
        accessibilityLiveRegion="polite"
        style={styles.marker}
      >
        <ActivityIndicator accessible={false} color={colors.textMuted} size="small" />
      </View>
    ) : visual.notice === 'stale' ? (
      <View
        testID={`home-section-${id}-stale`}
        accessible={!tvMode}
        focusable={false}
        importantForAccessibility={tvMode ? 'no-hide-descendants' : undefined}
        accessibilityLabel={`${title}. ${strings.home.sectionStale}`}
        accessibilityLiveRegion="polite"
        style={styles.marker}
      >
        <AppIcon name="history" color={colors.textMuted} size={20} />
      </View>
    ) : undefined;

  const cachedNotice =
    visual.notice === 'cached-offline'
      ? {
          kind: 'cached-offline' as const,
          testID: `home-section-${id}-cached-offline`,
          text: strings.home.cachedOffline,
          icon: 'wifi-off' as const,
        }
      : visual.notice === 'cached-refresh-error'
        ? {
            kind: 'cached-error' as const,
            testID: `home-section-${id}-cached-error`,
            text: strings.home.cachedRefreshFailed,
            icon: 'alert-circle-outline' as const,
          }
        : null;

  // Successful and empty: nothing to show and nothing to act on.
  if (visual.body === 'empty' && cachedNotice === null) return null;

  const loadingProps: HomeSectionSkeletonProps = {
    testID: `home-section-${id}-loading`,
    accessibilityLabel: strings.home.sectionLoading(title),
  };
  const failure =
    visual.body === 'offline'
      ? {
          kind: 'offline' as const,
          testID: `home-section-${id}-offline`,
          message: strings.home.sectionOffline,
        }
      : visual.body === 'hard-error'
        ? {
            kind: 'error' as const,
            testID: `home-section-${id}-error`,
            message: strings.home.sectionLoadFailed,
          }
        : null;

  return (
    <View testID={`home-section-${id}`} style={styles.section} onLayout={onLayout}>
      <SectionHeader
        title={title}
        subtitle={subtitle}
        trailing={
          headerAction === undefined ? marker : (
            <View style={styles.trailing}>
              {marker}
              <Pressable
                testID={headerAction.testID}
                accessibilityRole="button"
                accessibilityLabel={headerAction.accessibilityLabel}
                onPress={headerAction.onPress}
                hitSlop={spacing.xs}
                style={({ pressed }) => [styles.headerAction, pressed ? styles.pressed : null]}
              >
                <AppIcon name="creation" color={colors.accent} size={18} />
                <AppText variant="callout" color="accent">{headerAction.label}</AppText>
              </Pressable>
            </View>
          )
        }
        style={headerStyle}
      />
      {visual.body === 'loading'
        ? skeleton !== undefined
          ? skeleton(loadingProps)
          : railSkeleton(
              loadingProps,
              skeletonVariant,
              skeletonCardSize,
              skeletonCardHeight,
              paddingHorizontal,
            )
        : null}
      {failure === null ? null : tvMode ? (
        <HomeTvNotice
          {...failure}
          onRetry={onRetry}
          retryBusy={retryBusy}
          retryAccessibilityLabel={retryLabel}
          retryTestID={retryTestID}
          style={gutterStyle}
        />
      ) : (
        <ErrorState
          {...failure}
          onRetry={onRetry}
          retryBusy={retryBusy}
          retryAccessibilityLabel={retryLabel}
          retryTestID={retryTestID}
          style={gutterStyle}
        />
      )}
      {visual.body === 'content' ? children : null}
      {cachedNotice === null ? null : tvMode ? (
        <HomeTvNotice
          testID={cachedNotice.testID}
          kind={cachedNotice.kind}
          message={cachedNotice.text}
          onRetry={onRetry}
          retryBusy={retryBusy}
          retryAccessibilityLabel={retryLabel}
          retryTestID={retryTestID}
          style={gutterStyle}
        />
      ) : (
        <View
          testID={cachedNotice.testID}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={cachedNoticeStyle}
        >
          <View style={styles.cachedCopy}>
            <AppIcon name={cachedNotice.icon} color={colors.warning} size={20} />
            <AppText variant="callout" color="warning" style={styles.cachedText}>
              {cachedNotice.text}
            </AppText>
          </View>
          <RetryButton
            testID={retryTestID}
            onRetry={onRetry}
            busy={retryBusy}
            accessibilityLabel={retryLabel}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: layout.headerGap },
  gutter: { marginHorizontal: layout.pagePadding },
  marker: {
    width: spacing.xl,
    height: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cachedNotice: { gap: spacing.xs, paddingHorizontal: layout.pagePadding },
  cachedCopy: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  cachedText: { flex: 1 },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  headerAction: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, minHeight: 32 },
  pressed: { opacity: 0.6 },
});
