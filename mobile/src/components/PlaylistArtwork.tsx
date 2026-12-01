import React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { PlaylistCollaboratorUser } from '../api/types';
import { resolveServerUrl } from '../api/url';
import type { radii } from '../theme';
import { Artwork, BlendCover, type BlendCoverMember } from './ui';

/** The fields of PlaylistSummary / Playlist that decide how its cover is drawn. */
export interface PlaylistArtworkSource {
  id: number;
  name: string;
  cover_url: string | null;
  is_blend: boolean;
  blend_members: readonly PlaylistCollaboratorUser[];
}

/**
 * The members of a blend with server-relative avatars resolved against
 * `apiBase`, or null for an ordinary playlist. Throws when the blend fields
 * are missing or contradict each other: the server contract always sends
 * them, so a gap is a real bug and must not quietly fall back to a cover.
 */
export function resolveBlendMembers(
  playlist: PlaylistArtworkSource,
  apiBase: string,
): BlendCoverMember[] | null {
  const label = `Playlist ${playlist.id} ("${playlist.name}")`;
  if (typeof playlist.is_blend !== 'boolean') {
    throw new Error(`${label} has no boolean is_blend flag (got ${String(playlist.is_blend)})`);
  }
  if (!Array.isArray(playlist.blend_members)) {
    throw new Error(`${label} has no blend_members list (got ${String(playlist.blend_members)})`);
  }
  if (!playlist.is_blend) {
    if (playlist.blend_members.length > 0) {
      throw new Error(
        `${label} is not a blend but carries ${playlist.blend_members.length} blend_members`,
      );
    }
    return null;
  }
  if (playlist.blend_members.length === 0 || playlist.blend_members.length > 2) {
    throw new Error(
      `${label} is a blend and needs one or two blend_members, got ${playlist.blend_members.length}`,
    );
  }
  return playlist.blend_members.map((member) => ({
    id: member.id,
    display_name: member.display_name,
    avatar_url: member.avatar_url === null ? null : resolveServerUrl(member.avatar_url, apiBase),
  }));
}

export interface PlaylistArtworkProps {
  playlist: PlaylistArtworkSource;
  apiBase: string;
  /** Edge length in dp (use layout.artwork.*). */
  size: number;
  radius?: keyof typeof radii;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/** A playlist's cover: the members' BlendCover for a blend, its cover Artwork otherwise. */
export function PlaylistArtwork({
  playlist,
  apiBase,
  size,
  radius,
  testID,
  style,
}: PlaylistArtworkProps) {
  const blendMembers = resolveBlendMembers(playlist, apiBase);
  if (blendMembers !== null) {
    return (
      <BlendCover
        members={blendMembers}
        size={size}
        radius={radius}
        testID={testID}
        style={style}
      />
    );
  }
  return (
    <Artwork
      uri={playlist.cover_url === null ? null : resolveServerUrl(playlist.cover_url, apiBase)}
      size={size}
      radius={radius}
      icon="playlist-music"
      testID={testID}
      style={style}
    />
  );
}
