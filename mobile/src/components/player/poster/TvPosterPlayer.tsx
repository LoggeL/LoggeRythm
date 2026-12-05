import React, { useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import type { ArtistRef, Track } from '../../../api/types';
import { trackArtistCredits, trackArtistLabel } from '../../../api/trackArtists';
import { useArtworkPalette } from '../../../hooks/useArtworkPalette';
import { strings } from '../../../localization';
import { posterStrings } from '../../../localization/posterStrings';
import { trackAlbumRoute, trackArtistRoute } from '../../../navigationLinks';
import { RepeatMode } from '../../../player/player';
import { usePrivateSession } from '../../../player/privateSession';
import type { AlbumRouteParams, ArtistRouteParams } from '../../../screens/catalogModel';
import { posterColorFromPalette, posterInks, posterTheme, type PosterTheme } from '../../../screens/posterModel';
import { QueueSurface } from '../../../screens/QueueScreen';
import { colors } from '../../../theme';
import { TvFocusable, useTvEnvironment } from '../../../tv';
import AppIcon, { type AppIconName } from '../../AppIcon';
import TrackLikeButton from '../../TrackLikeButton';
import { usableHiResCover } from '../coverUrl';
import { LiveLyricsPanel } from '../LyricsPanel';
import type { NowPlayingTab } from '../NowPlayingTabs';
import { NowPlayingToolsBar } from '../NowPlayingToolsBar';
import PrivateSessionMarker from '../PrivateSessionMarker';
import SimilarPanel from '../SimilarPanel';
import { PosterButton } from './PosterButton';
import { usePosterNight, useUpNext } from './posterHooks';
import { PosterSkyline } from './PosterSkyline';
import { PosterSleeve } from './PosterSleeve';
import { PosterStage } from './PosterStage';
import { POSTER_FONT } from './PosterType';

const TABS: readonly NowPlayingTab[] = ['playing', 'lyrics', 'queue', 'similar'];
/** The sleeve takes at most this share of the stage, as on the web poster. */
const SLEEVE_HEIGHT_SHARE = 0.87;
const SLEEVE_WIDTH_SHARE = 0.43;

export interface TvPosterPlayerProps {
  track: Track;
  /** The same track with complete artist credits. */
  displayTrack: Track;
  playing: boolean;
  buffering: boolean;
  isFocused: boolean;
  tab: NowPlayingTab;
  onSelectTab: (tab: NowPlayingTab) => void;
  eyebrow: string;
  contextLabel: string | null;
  shuffle: boolean;
  shuffleBusy: boolean;
  onToggleShuffle: () => void;
  repeatMode: RepeatMode;
  repeatLabel: string;
  onCycleRepeat: () => void;
  devices: { label: string; accessibilityLabel: string; icon: AppIconName; remote: boolean };
  onOpenDevices: () => void;
  party: { name: string; onOpen: () => void } | null;
  playFocusKey: string;
  /** Player error and notice banners. */
  banners: React.ReactNode;
  onClose: () => void;
  onSeek: (seconds: number) => void;
  onPrevious: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onOpenAlbum: () => void;
  onOpenArtist: (artist: ArtistRef) => void;
  onOpenCatalogAlbum: (params: AlbumRouteParams) => void;
  onOpenCatalogArtist: (params: ArtistRouteParams) => void;
  onOpenParty: (code: string) => void;
}

/**
 * The Android TV fullscreen player: the web's "Plakat". A two-ink print in the
 * cover's colours with the sung line as its type, the cover as a record sleeve
 * and every control reachable with the remote.
 */
export default function TvPosterPlayer(props: TvPosterPlayerProps) {
  const { track, displayTrack, tab, playing, buffering } = props;
  const tv = useTvEnvironment();
  const [night, toggleNight] = usePosterNight();
  const ambience = useArtworkPalette(usableHiResCover(track.cover, 480));
  const inks = posterInks(ambience === null ? null : posterColorFromPalette(ambience.palette));
  const theme = posterTheme(inks, night);
  const privateSession = usePrivateSession();
  const [stage, setStage] = useState({ width: 0, height: 0 });

  const onStageLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width !== stage.width || height !== stage.height) setStage({ width, height });
  };
  const sleeveSize = Math.floor(
    Math.min(stage.height * SLEEVE_HEIGHT_SHARE, stage.width * SLEEVE_WIDTH_SHARE),
  );

  const header = (
    <View style={styles.header}>
      <PosterButton
        testID="now-playing-close"
        theme={theme}
        size="sm"
        icon="chevron-down"
        accessibilityLabel={strings.player.closeNowPlaying}
        onPress={props.onClose}
      />
      <View style={styles.context}>
        <Text
          testID="now-playing-context-eyebrow"
          accessibilityRole="header"
          allowFontScaling={false}
          numberOfLines={1}
          style={[styles.eyebrow, { color: theme.soft }]}
        >
          {props.eyebrow}
        </Text>
        {props.contextLabel !== null ? (
          <Text
            testID="now-playing-context-label"
            allowFontScaling={false}
            numberOfLines={1}
            style={[styles.contextLabel, { color: theme.fg }]}
          >
            {props.contextLabel}
          </Text>
        ) : null}
      </View>
      {privateSession.remainingMs !== null ? (
        <View style={[styles.privateChip, { backgroundColor: theme.dark }]}>
          <PrivateSessionMarker testID="now-playing-private-session" />
        </View>
      ) : null}
      <View accessibilityRole="tablist" accessibilityLabel={posterStrings.tabList} style={styles.tabs}>
        {TABS.map((key) => (
          <PosterButton
            key={key}
            testID={`now-playing-tab-${key}`}
            theme={theme}
            size="sm"
            accessibilityRole="tab"
            label={posterStrings.tabs[key]}
            accessibilityLabel={posterStrings.tabs[key]}
            selected={tab === key}
            filled={tab === key}
            onPress={() => props.onSelectTab(key)}
          />
        ))}
      </View>
      <PosterButton
        testID="poster-night"
        theme={theme}
        size="sm"
        accessibilityRole="switch"
        checked={night}
        icon={night ? 'white-balance-sunny' : 'weather-night'}
        accessibilityLabel={night ? posterStrings.lightsOn : posterStrings.lightsOff}
        onPress={toggleNight}
      />
    </View>
  );

  const controls = (
    <View style={styles.controls}>
      <View style={styles.outputs}>
        <PosterChip
          testID="now-playing-devices"
          theme={theme}
          icon={props.devices.icon}
          label={props.devices.label}
          accessibilityLabel={props.devices.accessibilityLabel}
          active={props.devices.remote}
          onPress={props.onOpenDevices}
        />
        {props.party !== null ? (
          <PosterChip
            testID="now-playing-jam"
            theme={theme}
            icon="account-group-outline"
            label={props.party.name}
            accessibilityLabel={strings.party.openParty}
            active
            onPress={props.party.onOpen}
          />
        ) : null}
      </View>
      <View testID="now-playing-transport" style={styles.transport}>
        <PosterButton
          testID="now-playing-shuffle"
          theme={theme}
          accessibilityRole="switch"
          icon="shuffle-variant"
          checked={props.shuffle}
          busy={props.shuffleBusy}
          accessibilityLabel={props.shuffle ? strings.player.disableShuffle : strings.player.enableShuffle}
          onPress={props.onToggleShuffle}
        />
        <PosterButton
          testID="now-playing-previous"
          theme={theme}
          icon="skip-previous"
          accessibilityLabel={strings.common.previousTrack}
          onPress={props.onPrevious}
        />
        <View>
          <PosterButton
            testID="now-playing-play-pause"
            theme={theme}
            size="lg"
            filled
            focusKey={props.playFocusKey}
            preferredFocus={props.isFocused}
            icon={playing ? 'pause' : 'play'}
            accessibilityLabel={playing ? strings.common.pause : strings.common.play}
            onPress={props.onTogglePlay}
          />
          {buffering ? (
            <View pointerEvents="none" style={styles.buffering}>
              <ActivityIndicator
                testID="now-playing-buffering"
                accessibilityRole="progressbar"
                accessibilityLabel={strings.player.buffering}
                color={theme.fg}
                size={74}
              />
            </View>
          ) : null}
        </View>
        <PosterButton
          testID="now-playing-next"
          theme={theme}
          icon="skip-next"
          accessibilityLabel={strings.common.nextTrack}
          onPress={props.onNext}
        />
        <PosterButton
          testID="now-playing-repeat"
          theme={theme}
          icon={props.repeatMode === RepeatMode.One ? 'repeat-once' : 'repeat'}
          checked={props.repeatMode !== RepeatMode.Off}
          accessibilityLabel={props.repeatLabel}
          onPress={props.onCycleRepeat}
        />
      </View>
      <View style={styles.tools}>
        <View style={[styles.toolsChip, { backgroundColor: theme.dark }]}>
          <NowPlayingToolsBar tv track={track} style={styles.toolsBar} />
        </View>
      </View>
    </View>
  );

  return (
    <View
      testID="now-playing-poster"
      style={[
        styles.root,
        {
          backgroundColor: theme.bg,
          paddingTop: tv.overscan.top,
          paddingBottom: tv.overscan.bottom,
          paddingLeft: tv.overscan.left,
          paddingRight: tv.overscan.right,
        },
      ]}
    >
      {header}
      {props.banners}
      {tab === 'playing' ? (
        <>
          <View style={styles.stageRow} onLayout={onStageLayout}>
            <PosterStage track={track} displayTrack={displayTrack} playing={playing} theme={theme} />
            <PosterSleeve coverUri={track.cover} size={sleeveSize} playing={playing} outline={theme.fg} />
          </View>
          <PosterMeta
            track={displayTrack}
            theme={theme}
            onOpenAlbum={props.onOpenAlbum}
            onOpenArtist={props.onOpenArtist}
          />
          <PosterSkyline trackId={track.id} theme={theme} onSeek={props.onSeek} />
        </>
      ) : (
        <View testID="now-playing-tv-panel" style={styles.panel}>
          {tab === 'lyrics' ? (
            <LiveLyricsPanel key={track.id} track={track} onSeek={props.onSeek} />
          ) : tab === 'similar' ? (
            <SimilarPanel
              seed={track}
              onOpenAlbum={props.onOpenCatalogAlbum}
              onOpenArtist={props.onOpenCatalogArtist}
            />
          ) : (
            <QueueSurface
              embedded
              onOpenAlbum={props.onOpenCatalogAlbum}
              onOpenArtist={props.onOpenCatalogArtist}
              onOpenParty={props.onOpenParty}
            />
          )}
        </View>
      )}
      {controls}
    </View>
  );
}

/** A text control on the dark ink, for the output device and a running Jam. */
function PosterChip({
  testID,
  theme,
  icon,
  label,
  accessibilityLabel,
  active,
  onPress,
}: {
  testID: string;
  theme: PosterTheme;
  icon: AppIconName;
  label: string;
  accessibilityLabel: string;
  active: boolean;
  onPress: () => void;
}) {
  const color = active ? colors.accent : colors.textPrimary;
  return (
    <TvFocusable
      testID={testID}
      showFocusRing={false}
      showFocusHighlight={false}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ focused }) => [styles.chipRing, { borderColor: focused ? theme.fg : 'transparent' }]}
    >
      <View style={[styles.chip, { backgroundColor: theme.dark }]}>
        <AppIcon name={icon} size={18} color={color} />
        <Text allowFontScaling={false} numberOfLines={1} style={[styles.chipLabel, { color }]}>
          {label}
        </Text>
      </View>
    </TvFocusable>
  );
}

/** A title or artist name that opens its page. */
function PosterLink({
  testID,
  theme,
  accessibilityLabel,
  onPress,
  children,
}: {
  testID?: string;
  theme: PosterTheme;
  accessibilityLabel: string;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <TvFocusable
      testID={testID}
      showFocusRing={false}
      showFocusHighlight={false}
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ focused }) => [styles.link, { backgroundColor: focused ? theme.wash : 'transparent', borderColor: focused ? theme.fg : 'transparent' }]}
    >
      {children}
    </TvFocusable>
  );
}

function PosterMeta({
  track,
  theme,
  onOpenAlbum,
  onOpenArtist,
}: {
  track: Track;
  theme: PosterTheme;
  onOpenAlbum: () => void;
  onOpenArtist: (artist: ArtistRef) => void;
}) {
  const next = useUpNext();
  const nextCover = next === null ? null : usableHiResCover(next.cover, 120);
  const title = (
    <Text allowFontScaling={false} numberOfLines={1} style={[POSTER_FONT, styles.title, { color: theme.fg }]}>
      {track.title}
    </Text>
  );
  return (
    <View testID="now-playing-metadata" style={styles.meta}>
      <View style={[styles.likeChip, { backgroundColor: theme.dark }]}>
        <TrackLikeButton track={track} testID="now-playing-like" style={styles.like} />
      </View>
      <View style={styles.names}>
        {trackAlbumRoute(track) !== null ? (
          <PosterLink
            testID="now-playing-open-album"
            theme={theme}
            accessibilityLabel={strings.trackActions.openAlbum(track.album || track.title)}
            onPress={onOpenAlbum}
          >
            {title}
          </PosterLink>
        ) : (
          <View style={styles.link}>{title}</View>
        )}
        <View style={styles.artists}>
          {trackArtistCredits(track).map((artist, index) => {
            const name = (
              <Text allowFontScaling={false} numberOfLines={1} style={[styles.artist, { color: theme.soft }]}>
                {artist.name}
              </Text>
            );
            const key = `${artist.id}:${index}`;
            return trackArtistRoute({ artist_id: artist.id, artist: artist.name }) !== null ? (
              <PosterLink
                key={key}
                testID={`now-playing-open-artist-${index}`}
                theme={theme}
                accessibilityLabel={strings.trackActions.openArtist(artist.name)}
                onPress={() => onOpenArtist(artist)}
              >
                {name}
              </PosterLink>
            ) : (
              <View key={key} style={styles.link}>{name}</View>
            );
          })}
        </View>
      </View>
      {next !== null ? (
        <View
          testID="poster-up-next"
          accessibilityLabel={posterStrings.nextUp(next.title, trackArtistLabel(next))}
          style={styles.upNext}
        >
          <View style={styles.upNextCopy}>
            <Text allowFontScaling={false} style={[styles.eyebrow, { color: theme.soft }]}>
              {posterStrings.upNext}
            </Text>
            <Text allowFontScaling={false} numberOfLines={1} style={[styles.contextLabel, { color: theme.fg }]}>
              {next.title}
            </Text>
          </View>
          {nextCover !== null ? (
            <Image source={{ uri: nextCover }} resizeMethod="resize" fadeDuration={0} style={[styles.upNextCover, { borderColor: theme.fg }]} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 6 },
  header: { height: 40, flexDirection: 'row', alignItems: 'center', gap: 10 },
  context: { flex: 1, minWidth: 0 },
  eyebrow: { fontFamily: 'monospace', fontSize: 11, lineHeight: 14, textTransform: 'uppercase' },
  contextLabel: { fontSize: 14, lineHeight: 18, fontWeight: '700' },
  tabs: { flexDirection: 'row', alignItems: 'center' },
  privateChip: { borderRadius: 999 },
  stageRow: { flex: 1, minHeight: 0, flexDirection: 'row', alignItems: 'center', gap: 24 },
  meta: { height: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
  likeChip: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  like: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  names: { flex: 1, minWidth: 0 },
  link: { alignSelf: 'flex-start', flexShrink: 1, maxWidth: '100%', borderWidth: 2, borderRadius: 6, borderColor: 'transparent', paddingHorizontal: 4 },
  title: { fontSize: 20, lineHeight: 24 },
  artists: { flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  artist: { fontSize: 13, lineHeight: 17 },
  upNext: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 240 },
  upNextCopy: { flexShrink: 1, alignItems: 'flex-end' },
  upNextCover: { width: 40, height: 40, borderWidth: 2 },
  panel: {
    flex: 1,
    minHeight: 0,
    borderRadius: 16,
    padding: 12,
    backgroundColor: colors.background,
  },
  controls: { height: 62, flexDirection: 'row', alignItems: 'center', gap: 8 },
  outputs: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 },
  chipRing: { flexShrink: 1, minWidth: 0, borderWidth: 3, borderRadius: 999, padding: 2 },
  chip: { height: 36, borderRadius: 999, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  chipLabel: { flexShrink: 1, fontSize: 13, fontWeight: '600' },
  transport: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  buffering: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  tools: { flex: 1, alignItems: 'flex-end' },
  toolsChip: { borderRadius: 999, paddingHorizontal: 4 },
  toolsBar: { marginTop: 0 },
});
