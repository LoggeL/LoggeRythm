import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, layout, metrics, opacity, radii, spacing } from '../../theme';
import type { TvEnvironment } from '../../tv';
import AppIcon, { type AppIconName } from '../AppIcon';
import type { OfflinePlaylistControlState } from '../offline/OfflinePlaylistControl';
import {
  AppText,
  Artwork,
  BlendCover,
  IconButton,
  PlayButton,
  type BlendCoverMember,
} from '../ui';

/** "48 Min." / "1 Std. 12 Min." for a positive whole duration, null when nothing is known. */
export function playlistDurationLabel(totalSeconds: number): string | null {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return null;
  const totalMinutes = Math.max(1, Math.round(totalSeconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours === 0
    ? libraryStrings.playlist.durationMinutes(minutes)
    : libraryStrings.playlist.durationHours(hours, minutes);
}

export interface PlaylistHeroDownload {
  kind: OfflinePlaylistControlState['kind'];
  /** Label of the quick action, e.g. "Download" or "Open download status". */
  accessibilityLabel: string;
  disabled: boolean;
  onPress: () => void;
}

const downloadLook: Record<
  OfflinePlaylistControlState['kind'],
  { icon: AppIconName; color: string | undefined }
> = {
  unavailable: { icon: 'cloud-off-outline', color: colors.textMuted },
  idle: { icon: 'download-circle-outline', color: undefined },
  downloading: { icon: 'download-circle-outline', color: undefined },
  removing: { icon: 'download-circle-outline', color: undefined },
  partial: { icon: 'alert-circle-outline', color: colors.warning },
  error: { icon: 'alert-circle-outline', color: colors.danger },
  downloaded: { icon: 'check-circle', color: colors.success },
};

export interface PlaylistHeroCollaboratorPerson {
  key: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface PlaylistHeroCollaborators {
  owner: PlaylistHeroCollaboratorPerson;
  members: readonly PlaylistHeroCollaboratorPerson[];
  onPress?: () => void;
}

export interface PlaylistHeroProps {
  title: string;
  /** Absolute cover URL; null shows the placeholder. */
  coverUrl: string | null;
  /** A blend's members (avatars already absolute): draws the BlendCover instead of coverUrl. */
  blendMembers?: readonly BlendCoverMember[] | null;
  /** The liked-tracks collection gets its accent heart tile instead of a cover. */
  liked: boolean;
  ownerName: string | null;
  /** Opens the playlist owner's public profile when available. */
  onOpenOwner?: () => void;
  /** Number of tracks in the playlist; null omits the count while unknown. */
  trackCount: number | null;
  /** Sum of the listed tracks' durations in seconds. */
  durationSeconds: number;
  /** Owner-only visibility badge; null hides it. */
  visibility: 'public' | 'private' | null;
  /** Shows the collaborative badge when true. */
  collaborative?: boolean;
  /** Collaborator avatar stack & trigger; null hides it. */
  collaborators?: PlaylistHeroCollaborators | null;
  description: string | null;
  /** Shows the play + shuffle controls (there is something playable). */
  playable: boolean;
  onPlay: () => void;
  onShuffle: () => void;
  /** Long-press on Shuffle starts Smart Shuffle; undefined keeps a plain Shuffle button. */
  onSmartShuffle?: () => void;
  download: PlaylistHeroDownload | null;
  /** Opens the overflow sheet; undefined hides the button. */
  onOpenActions?: () => void;
  /** Liked songs and TV have no overflow menu. */
  radio?: { label: string; onPress: () => void };
  /** The pin toggle (Lieblingstitel), placed before the overflow button. */
  pinAction?: React.ReactNode;
  /** Request initial TV D-Pad focus on PlayButton (strictly pass only on TV). */
  preferredPlayFocus?: boolean;
  /**
   * With `tv.isTv` the hero is for playing only and fits the narrow left column
   * of the 16:9 split: cover, title, owner and length, Play and Shuffle, then
   * the description. Download, pin, menu, owner link, badges and collaborators
   * are left out.
   */
  tv?: TvEnvironment;
}

/**
 * The top of the playlist screen: one large cover, the title, a single
 * metadata line and one action row that starts with the PlayButton.
 */
export function PlaylistHero({
  title,
  coverUrl,
  blendMembers = null,
  liked,
  ownerName,
  onOpenOwner,
  trackCount,
  durationSeconds,
  visibility,
  collaborative = false,
  collaborators = null,
  description,
  playable,
  onPlay,
  onShuffle,
  onSmartShuffle,
  download,
  onOpenActions,
  radio,
  pinAction = null,
  preferredPlayFocus = false,
  tv,
}: PlaylistHeroProps) {
  const duration = playlistDurationLabel(durationSeconds);
  const showCollaborators =
    collaborators !== null && (collaborative || collaborators.members.length > 0);
  const avatarPeople = showCollaborators
    ? [collaborators.owner, ...collaborators.members]
    : [];
  const visibleAvatars = avatarPeople.slice(0, 5);
  const overflowAvatars = Math.max(0, avatarPeople.length - visibleAvatars.length);
  const collaboratorLabel =
    collaborators !== null && collaborators.members.length > 0
      ? libraryStrings.playlist.collaboratorCount(collaborators.members.length)
      : libraryStrings.playlist.collaborators;
  const collaboratorRowInner = showCollaborators ? (
    <>
      <View testID="playlist-collaborator-avatars" style={styles.avatarStack}>
        {visibleAvatars.map((person, index) => (
          <View
            key={person.key}
            style={[styles.avatarRing, index > 0 ? styles.avatarOverlap : null]}
          >
            <Artwork uri={person.avatarUrl} size={28} shape="round" icon="account" />
          </View>
        ))}
        {overflowAvatars > 0 ? (
          <View style={[styles.avatarRing, styles.avatarOverlap, styles.avatarOverflow]}>
            <AppText variant="micro" color="secondary">{`+${overflowAvatars}`}</AppText>
          </View>
        ) : null}
      </View>
      <AppText variant="callout" color="accent" numberOfLines={1}>
        {collaboratorLabel}
      </AppText>
      {collaborators.onPress !== undefined ? (
        <AppIcon name="chevron-right" color={colors.accentSoft} size={18} />
      ) : null}
    </>
  ) : null;
  const coverSize = tv?.isTv ? tv.heroArtworkSize : layout.artwork.hero;
  const cover = liked ? (
    <View style={[styles.likedCover, tv?.isTv ? { width: coverSize, height: coverSize } : null]}>
      <AppIcon
        name="heart"
        color={colors.onAccent}
        size={tv?.isTv ? layout.artwork.md : layout.artwork.lg}
      />
    </View>
  ) : blendMembers !== null ? (
    <BlendCover members={blendMembers} size={coverSize} testID="playlist-blend-cover" />
  ) : (
    <Artwork uri={coverUrl} size={coverSize} icon="playlist-music" />
  );
  const trackCountText = trackCount === null ? null : (
    <AppText testID="playlist-track-count" variant="callout" color="secondary">
      {libraryStrings.common.tracks(trackCount)}
    </AppText>
  );
  const durationText = duration === null ? null : (
    <AppText testID="playlist-duration" variant="callout" color="secondary">
      {duration}
    </AppText>
  );
  const descriptionText = description ? (
    <AppText
      testID="playlist-description"
      variant="callout"
      color="muted"
      align="center"
      numberOfLines={3}
    >
      {description}
    </AppText>
  ) : null;
  const radioButton = radio === undefined ? null : (
    <IconButton
      testID="playlist-open-radio"
      icon="radio-tower"
      variant="tonal"
      accessibilityLabel={radio.label}
      onPress={radio.onPress}
    />
  );
  const playControls = playable ? (
    <>
      <PlayButton
        testID="playlist-play-all"
        size="lg"
        accessibilityLabel={libraryStrings.playlist.playAll}
        hasTVPreferredFocus={preferredPlayFocus || undefined}
        onPress={onPlay}
      />
      <IconButton
        testID="playlist-shuffle"
        icon="shuffle-variant"
        variant="tonal"
        accessibilityLabel={libraryStrings.playlist.shuffle}
        accessibilityHint={
          onSmartShuffle === undefined ? undefined : libraryStrings.playlist.shuffleHint
        }
        onPress={onShuffle}
        onLongPress={onSmartShuffle}
      />
    </>
  ) : null;

  if (tv?.isTv) {
    return (
      <View style={[styles.hero, styles.tvHero]}>
        {cover}
        <View style={styles.identity}>
          <AppText
            testID="playlist-title"
            accessibilityRole="header"
            variant="title"
            align="center"
            numberOfLines={2}
          >
            {title}
          </AppText>
          <View style={styles.meta}>
            {ownerName ? (
              <AppText variant="callout" color="secondary" numberOfLines={1} style={styles.owner}>
                {libraryStrings.playlist.byOwner(ownerName)}
              </AppText>
            ) : null}
            {trackCountText}
            {durationText}
          </View>
        </View>
        {playControls === null ? null : (
          <View testID="playlist-action-row" style={styles.tvActions}>
            {playControls}
            {radioButton}
          </View>
        )}
        {descriptionText}
      </View>
    );
  }

  return (
    <View style={styles.hero}>
      {cover}

      <View style={styles.identity}>
        <AppText
          testID="playlist-title"
          accessibilityRole="header"
          variant="hero"
          align="center"
          numberOfLines={3}
        >
          {title}
        </AppText>
        <View style={styles.meta}>
          {ownerName ? (
            onOpenOwner !== undefined ? (
              <Pressable
                testID="playlist-owner-link"
                focusable
                accessibilityRole="button"
                accessibilityLabel={libraryStrings.playlist.byOwner(ownerName)}
                onPress={onOpenOwner}
                style={({ pressed }) => [styles.ownerButton, pressed ? styles.pressed : null]}
              >
                <AppText variant="callout" color="accent" numberOfLines={1} style={styles.owner}>
                  {libraryStrings.playlist.byOwner(ownerName)}
                </AppText>
              </Pressable>
            ) : (
              <AppText variant="callout" color="secondary" numberOfLines={1} style={styles.owner}>
                {libraryStrings.playlist.byOwner(ownerName)}
              </AppText>
            )
          ) : null}
          {trackCountText}
          {durationText}
          {visibility === null ? null : (
            <View testID="playlist-visibility-badge" style={styles.badge}>
              <AppIcon
                name={visibility === 'public' ? 'earth' : 'lock-outline'}
                color={colors.textSecondary}
                size={14}
              />
              <AppText variant="micro" color="secondary">
                {visibility === 'public'
                  ? libraryStrings.playlist.public
                  : libraryStrings.playlist.private}
              </AppText>
            </View>
          )}
          {collaborative ? (
            <View testID="playlist-collaborative-badge" style={[styles.badge, styles.collabBadge]}>
              <AppIcon
                name="account-multiple-outline"
                color={colors.accentSoft}
                size={14}
              />
              <AppText variant="micro" color="accent">
                {libraryStrings.playlist.collaborativeBadge}
              </AppText>
            </View>
          ) : null}
        </View>
        {showCollaborators ? (
          collaborators.onPress !== undefined ? (
            <Pressable
              testID="playlist-collaborators-trigger"
              focusable
              accessibilityRole="button"
              accessibilityLabel={libraryStrings.playlist.openCollaborators}
              onPress={collaborators.onPress}
              style={({ pressed }) => [
                styles.collaboratorsRow,
                pressed ? styles.pressed : null,
              ]}
            >
              {collaboratorRowInner}
            </Pressable>
          ) : (
            <View testID="playlist-collaborators-summary" style={styles.collaboratorsRow}>
              {collaboratorRowInner}
            </View>
          )
        ) : null}
        {descriptionText}
      </View>

      <View testID="playlist-action-row" style={styles.actions}>
        {playControls}
        {download === null ? null : (
          <IconButton
            testID="playlist-download"
            icon={downloadLook[download.kind].icon}
            color={downloadLook[download.kind].color}
            variant="tonal"
            busy={download.kind === 'downloading' || download.kind === 'removing'}
            disabled={download.disabled}
            accessibilityLabel={download.accessibilityLabel}
            onPress={download.onPress}
          />
        )}
        {radioButton}
        {pinAction}
        {onOpenActions === undefined ? null : (
          <IconButton
            testID="playlist-actions"
            icon="dots-horizontal"
            variant="tonal"
            accessibilityLabel={libraryStrings.playlist.openMenu}
            onPress={onOpenActions}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: spacing.lg },
  likedCover: {
    width: layout.artwork.hero,
    height: layout.artwork.hero,
    borderRadius: radii.card,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  identity: { alignSelf: 'stretch', alignItems: 'center', gap: spacing.xs },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: spacing.sm,
    rowGap: spacing.xxs,
  },
  owner: { flexShrink: 1 },
  ownerButton: {
    minHeight: metrics.minimumTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xxs / 2,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
  },
  collabBadge: {
    backgroundColor: colors.accentSubtle,
  },
  collaboratorsRow: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
  },
  avatarStack: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarRing: {
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.background,
    overflow: 'hidden',
  },
  avatarOverlap: { marginLeft: -spacing.xs },
  avatarOverflow: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceElevated,
  },
  pressed: { opacity: opacity.pressed },
  actions: {
    minHeight: layout.rowHeight,
    flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  tvHero: { gap: spacing.sm },
  tvActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
