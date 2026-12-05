import React from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ArtistSummary, PlaylistFolder, PlaylistSummary } from '../../api/types';
import type { SavedAlbum } from '../../data/savedAlbums';
import { folderStrings } from '../../localization/folderStrings';
import {
  libraryFollowArtistRoute,
  libraryTestIdSegment,
  type LibraryAlbumRouteParams,
  type LibraryArtistRouteParams,
  type LibraryPlaylistRouteParams,
} from '../../screens/libraryModel';
import { libraryStrings } from '../../screens/libraryStrings';
import { strings } from '../../localization';
import { colors, layout, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { PlaylistArtwork } from '../PlaylistArtwork';
import { LibraryPinnedGlyph, type LibraryEntryFocusProps } from './LibraryPins';
import {
  AppText,
  Artwork,
  createFocusRingController,
  FocusRingOverlay,
  PressableScale,
} from '../ui';

const CHEVRON_SIZE = 22;

interface LibraryRowProps extends LibraryEntryFocusProps {
  testID: string;
  accessibilityLabel: string;
  onPress: () => void;
  artwork: React.ReactNode;
  title: string;
  subtitle?: React.ReactNode;
  trailing?: React.ReactNode;
  /** Shows the small pin glyph: the item is also in „Angeheftet“. */
  pinned?: boolean;
  /** A bordered surface card (a cell of the TV grid) instead of a flat list row. */
  card?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * The one navigational row of the Library (playlists, downloads, artists):
 * artwork, a truncating title/subtitle pair and a trailing affordance.
 */
export function LibraryRow({
  testID,
  accessibilityLabel,
  onPress,
  artwork,
  title,
  subtitle,
  trailing,
  pinned = false,
  card = false,
  style,
  hasTVPreferredFocus,
  onFocus,
}: LibraryRowProps) {
  const focusController = createFocusRingController();
  return (
    <Pressable
      testID={testID}
      focusable
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onFocus={() => {
        focusController.setFocused(true);
        onFocus?.();
      }}
      onBlur={() => focusController.setFocused(false)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        card ? styles.card : null,
        style,
        pressed ? styles.pressed : null,
      ]}
    >
      {artwork}
      <View style={styles.copy}>
        <AppText variant="bodyStrong" numberOfLines={1}>{title}</AppText>
        {typeof subtitle === 'string' ? (
          <AppText variant="callout" color="secondary" numberOfLines={1}>{subtitle}</AppText>
        ) : (
          subtitle
        )}
      </View>
      {pinned ? <LibraryPinnedGlyph testID={`${testID}-pinned`} /> : null}
      {trailing ?? (
        <AppIcon name="chevron-right" color={colors.textMuted} size={CHEVRON_SIZE} />
      )}
      <FocusRingOverlay
        controller={focusController}
        borderRadius={card ? radii.panel : radii.md}
      />
    </Pressable>
  );
}

export interface LibraryPlaylistRowProps extends LibraryEntryFocusProps {
  playlist: PlaylistSummary;
  apiBase: string;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
  /** Replaces the chevron/badge (e.g. a drag handle while reordering). */
  trailing?: React.ReactNode;
  pinned?: boolean;
  card?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function LibraryPlaylistRow({
  playlist,
  apiBase,
  onOpenPlaylist,
  trailing,
  pinned,
  card,
  style,
  hasTVPreferredFocus,
  onFocus,
}: LibraryPlaylistRowProps) {
  const description = playlist.description?.trim();
  const count = libraryStrings.common.tracks(playlist.track_count);
  const sharedOwner = !playlist.is_owner ? playlist.owner_name?.trim() || null : null;
  const parts: string[] = [];
  if (sharedOwner !== null) parts.push(libraryStrings.library.sharedBy(sharedOwner));
  parts.push(count);
  if (description) parts.push(description);
  const subtitleText = parts.join(' · ');
  const accessibilityLabel = sharedOwner !== null
    ? libraryStrings.library.openSharedPlaylist(playlist.name, sharedOwner, playlist.track_count)
    : libraryStrings.library.openPlaylist(playlist.name, playlist.track_count);
  return (
    <LibraryRow
      testID={`library-playlist-${playlist.id}`}
      accessibilityLabel={accessibilityLabel}
      onPress={() =>
        onOpenPlaylist({ kind: 'playlist', playlistId: playlist.id, name: playlist.name })
      }
      artwork={
        <PlaylistArtwork
          playlist={playlist}
          apiBase={apiBase}
          size={layout.artwork.md}
          testID={`library-playlist-${playlist.id}-cover`}
        />
      }
      title={playlist.name}
      subtitle={subtitleText}
      trailing={
        trailing ?? (playlist.is_collaborative ? (
          <View style={styles.playlistTrailing}>
            <View testID={`library-playlist-${playlist.id}-collab`} style={styles.collabBadge}>
              <AppIcon name="account-multiple-outline" color={colors.accentSoft} size={14} />
              <AppText variant="micro" color="accent">
                {libraryStrings.library.collaborative}
              </AppText>
            </View>
            <AppIcon name="chevron-right" color={colors.textMuted} size={CHEVRON_SIZE} />
          </View>
        ) : undefined)
      }
      pinned={pinned}
      card={card}
      style={style}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
    />
  );
}

export interface LibraryFolderRowProps extends LibraryEntryFocusProps {
  folder: PlaylistFolder;
  /** Playlists of the folder that are in the loaded library list. */
  playlistCount: number;
  onOpenFolder: (folder: PlaylistFolder) => void;
  /** Replaces the chevron (e.g. a drag handle while reordering). */
  trailing?: React.ReactNode;
  pinned?: boolean;
  card?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** A playlist folder in the Library's playlists section; opens the folder screen. */
export function LibraryFolderRow({
  folder,
  playlistCount,
  onOpenFolder,
  trailing,
  pinned,
  card,
  style,
  hasTVPreferredFocus,
  onFocus,
}: LibraryFolderRowProps) {
  return (
    <LibraryRow
      testID={`library-folder-${folder.id}`}
      accessibilityLabel={folderStrings.openFolder(folder.name, playlistCount)}
      onPress={() => onOpenFolder(folder)}
      artwork={
        <View style={styles.folderGlyph}>
          <AppIcon name="folder-outline" color={colors.textPrimary} size={28} />
        </View>
      }
      title={folder.name}
      subtitle={folderStrings.playlistCount(playlistCount)}
      trailing={trailing}
      pinned={pinned}
      card={card}
      style={style}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
    />
  );
}

export interface LibraryLikedCollectionCardProps extends LibraryEntryFocusProps {
  count: number;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
  pinned?: boolean;
}

/** The accent-tinted entry into the complete liked-tracks collection. */
export function LibraryLikedCollectionCard({
  count,
  onOpenPlaylist,
  pinned = false,
  hasTVPreferredFocus,
  onFocus,
}: LibraryLikedCollectionCardProps) {
  return (
    <PressableScale
      testID="library-open-liked"
      focusable
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
      accessibilityRole="button"
      accessibilityLabel={libraryStrings.library.openLiked(count)}
      onPress={() => onOpenPlaylist({ kind: 'liked', name: libraryStrings.library.likedTracks })}
      scaleTo={0.98}
      style={styles.likedCard}
    >
      <View style={styles.likedGlyph}>
        <AppIcon name="heart" color={colors.onAccent} size={26} />
      </View>
      <View style={styles.copy}>
        <AppText variant="bodyStrong" numberOfLines={1}>
          {libraryStrings.library.likedTracks}
        </AppText>
        <AppText variant="callout" color="accent" numberOfLines={1}>
          {libraryStrings.common.tracks(count)}
        </AppText>
      </View>
      {pinned ? <LibraryPinnedGlyph testID="library-open-liked-pinned" /> : null}
      <AppIcon name="chevron-right" color={colors.accentSoft} size={CHEVRON_SIZE} />
    </PressableScale>
  );
}

export interface LibraryFollowingRowProps extends LibraryEntryFocusProps {
  artist: ArtistSummary;
  onOpenArtist: (params: LibraryArtistRouteParams) => void;
  pinned?: boolean;
  card?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function LibraryFollowingRow({
  artist,
  onOpenArtist,
  pinned,
  card,
  style,
  hasTVPreferredFocus,
  onFocus,
}: LibraryFollowingRowProps) {
  return (
    <LibraryRow
      testID={`library-following-${libraryTestIdSegment(artist.id)}`}
      accessibilityLabel={libraryStrings.library.openArtist(artist.name)}
      onPress={() => onOpenArtist(libraryFollowArtistRoute(artist))}
      artwork={
        <Artwork
          uri={artist.picture || null}
          size={layout.artwork.md}
          shape="round"
          icon="account-music"
        />
      }
      title={artist.name}
      pinned={pinned}
      card={card}
      style={style}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
    />
  );
}

export interface LibrarySavedAlbumRowProps extends LibraryEntryFocusProps {
  album: SavedAlbum;
  onOpenAlbum: (params: LibraryAlbumRouteParams) => void;
  pinned?: boolean;
  card?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** One saved album ("Gespeicherte Alben"); tapping opens the album page. */
export function LibrarySavedAlbumRow({
  album,
  onOpenAlbum,
  pinned,
  card,
  style,
  hasTVPreferredFocus,
  onFocus,
}: LibrarySavedAlbumRowProps) {
  return (
    <LibraryRow
      testID={`library-album-${libraryTestIdSegment(album.id)}`}
      accessibilityLabel={libraryStrings.library.openAlbum(album.title, album.artist)}
      onPress={() => onOpenAlbum({ albumId: album.id, title: album.title })}
      artwork={
        <Artwork
          uri={album.cover || null}
          size={layout.artwork.md}
          shape="square"
          icon="album"
        />
      }
      title={album.title}
      subtitle={libraryStrings.library.savedAlbumSubtitle(album.artist, album.track_count)}
      pinned={pinned}
      card={card}
      style={style}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
    />
  );
}

export interface LibraryShowAllRowProps {
  /** Section id, used for the `library-section-<id>-show-all` test id. */
  sectionId: string;
  /** Section title, named in the screen-reader label. */
  title: string;
  /** Number of entries the focused section lists. */
  total: number;
  onPress: () => void;
}

/** Closes an overview preview: "Alle anzeigen" focuses the complete section. */
export function LibraryShowAllRow({ sectionId, title, total, onPress }: LibraryShowAllRowProps) {
  const focusController = createFocusRingController();
  return (
    <Pressable
      testID={`library-section-${sectionId}-show-all`}
      focusable
      accessibilityRole="button"
      accessibilityLabel={libraryStrings.library.showSection(title)}
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={onPress}
      style={({ pressed }) => [styles.showAll, pressed ? styles.pressed : null]}
    >
      <View style={styles.copy}>
        <AppText variant="label" color="secondary" numberOfLines={1}>
          {strings.common.showAll}
        </AppText>
      </View>
      <AppText variant="caption" color="muted">{String(total)}</AppText>
      <AppIcon name="chevron-right" color={colors.textMuted} size={CHEVRON_SIZE} />
      <FocusRingOverlay controller={focusController} borderRadius={radii.md} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  showAll: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.pagePadding,
    paddingVertical: spacing.xs,
  },
  row: {
    minHeight: layout.rowHeight + spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.pagePadding,
    paddingVertical: spacing.xs,
  },
  card: {
    borderRadius: radii.panel,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.sm,
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
  likedCard: {
    minHeight: layout.rowHeight + spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: layout.pagePadding,
    marginBottom: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.panel,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.accentSubtle,
  },
  likedGlyph: {
    width: layout.artwork.md,
    height: layout.artwork.md,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  pressed: { opacity: opacity.pressed },
  folderGlyph: {
    width: layout.artwork.md,
    height: layout.artwork.md,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fill,
  },
  playlistTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  collabBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs / 2,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xxs / 2,
    borderRadius: radii.pill,
    backgroundColor: colors.accentSubtle,
  },
});
