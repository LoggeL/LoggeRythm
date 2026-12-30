import type { PlaylistSummary } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { discoverStrings } from "./discoverStrings";

/** One card of the Discover playlists row. */
export interface DiscoverPlaylist {
  playlist: PlaylistSummary;
  /** The signed-in user owns it, so the card says "By you" instead of naming an owner. */
  own: boolean;
}

/** The slice of a TanStack query the playlists row reads from each of its two sources. */
export interface PlaylistsSource<T = PlaylistSummary[]> {
  data: T | undefined;
  error: Error | null;
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

function assertUniqueIds(playlists: readonly PlaylistSummary[], source: string): void {
  const seen = new Set<string>();
  for (const playlist of playlists) {
    const id = String(playlist.id);
    if (seen.has(id)) throw new Error(discoverStrings.duplicate(source, id));
    seen.add(id);
  }
}

/**
 * The Discover playlists row: the user's library playlists (owned and
 * collaborated) first, then the community's public ones. A playlist both lists
 * carry appears once, preserving whether the user owns it (`own: true`) or
 * collaborates on someone else's (`own: false`).
 */
export function mergeDiscoverPlaylists(own: readonly PlaylistSummary[], community: readonly PlaylistSummary[]): DiscoverPlaylist[] {
  assertUniqueIds(own, discoverStrings.ownPlaylists);
  assertUniqueIds(community, discoverStrings.communityPlaylists);
  const libraryIds = new Set(own.map((playlist) => String(playlist.id)));
  return [
    ...own.map((playlist) => ({
      playlist,
      own: typeof playlist.is_owner === "boolean" ? playlist.is_owner : !playlist.is_collaborator,
    })),
    ...community.filter((playlist) => !libraryIds.has(String(playlist.id))).map((playlist) => ({ playlist, own: false })),
  ];
}

export function discoverPlaylistsQuery(own: PlaylistsSource, community: PlaylistsSource): PlaylistsSource<DiscoverPlaylist[]> {
  const sources = [
    { label: discoverStrings.ownPlaylists, query: own },
    { label: discoverStrings.communityPlaylists, query: community },
  ];
  const failed = sources.filter(({ query }) => query.isError);
  for (const { label, query } of failed) {
    if (!query.error) throw new Error(discoverStrings.noCause(label));
  }
  const rows = mergeDiscoverPlaylists(own.data ?? [], community.data ?? []);
  const complete = own.data !== undefined && community.data !== undefined;
  const hasRows = rows.length > 0 || complete;
  return {
    data: hasRows ? rows : undefined,
    error:
      failed.length === 0
        ? null
        : failed.length === 1
          ? failed[0].query.error
          : new Error(failed.map(({ label, query }) => `${label}: ${userMessage(query.error)}`).join(" · ")),
    isError: failed.length > 0,
    isLoading: !hasRows && (own.isLoading || community.isLoading),
    isFetching: own.isFetching || community.isFetching,
    refetch: () => Promise.all((failed.length > 0 ? failed : sources).map(({ query }) => query.refetch())),
  };
}
