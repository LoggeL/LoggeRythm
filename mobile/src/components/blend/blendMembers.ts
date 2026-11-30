import type { PlaylistBlendResult } from '../../api/types';
import { resolveServerUrl } from '../../api/url';
import { wave2Strings } from '../../localization/wave2Strings';
import { resolveBlendMembers } from '../PlaylistArtwork';
import type { BlendCoverMember } from '../ui';

/** Anyone with an id, a name and a (possibly server-relative) avatar: User, PublicProfile, ... */
export interface BlendPersonSource {
  id: number;
  display_name: string | null;
  avatar_url: string | null;
}

/** A person as a BlendCover member, avatar resolved against `apiBase`. No avatar stays null (initials). */
export function blendMemberFrom(person: BlendPersonSource, apiBase: string): BlendCoverMember {
  if (!Number.isSafeInteger(person.id) || person.id <= 0) {
    throw new Error(`Blend member needs a positive integer id, got ${String(person.id)}`);
  }
  return {
    id: person.id,
    display_name: person.display_name,
    avatar_url: person.avatar_url === null ? null : resolveServerUrl(person.avatar_url, apiBase),
  };
}

/**
 * The members of a freshly created blend, from its playlist's blend_members.
 * The blend endpoint always answers with a blend playlist; anything else is a
 * contract break and throws.
 */
export function blendResultMembers(
  result: PlaylistBlendResult,
  apiBase: string,
): BlendCoverMember[] {
  const members = resolveBlendMembers(result.playlist, apiBase);
  if (members === null) {
    throw new Error(
      `Taste Blend result playlist ${result.playlist.id} ("${result.playlist.name}") is not flagged is_blend`,
    );
  }
  return members;
}

/** The loud failure line shown inline and in the overlay: "<failed> (<detail>)". */
export function blendFailureText(detail: string): string {
  return `${wave2Strings.blend.failed} (${detail})`;
}

/** The message of a mutation failure, whatever was thrown. */
export function blendFailureDetail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
