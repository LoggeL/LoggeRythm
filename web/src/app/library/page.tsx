"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMe } from "@/hooks/useAuth";
import { useLikes, usePlaylists } from "@/hooks/useLibrary";
import { useFollowing } from "@/hooks/useFollows";
import { useStrings } from "@/hooks/useStrings";
import { RowListSkeleton } from "@/components/Skeleton";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import { useActiveTabScroll } from "@/components/ui/useActiveTabScroll";
import { LibraryIcon, PlusIcon } from "@/components/icons";
import CreatePlaylistDialog from "./CreatePlaylistDialog";
import { libraryStrings } from "./libraryStrings";
import { libraryTabFromParam, libraryTabHref, type LibraryTab } from "./navigation";
import PlaylistsTab from "./_tabs/PlaylistsTab";
import PlaylistInvitations from "./_tabs/PlaylistInvitations";
import LikedTab from "./_tabs/LikedTab";
import FollowingTab from "./_tabs/FollowingTab";
import RecentTab from "./_tabs/RecentTab";
import DownloadsTab from "./_tabs/DownloadsTab";

const TABS: LibraryTab[] = ["playlists", "liked", "following", "recent", "downloads"];

function LibraryLoading() {
  const s = useStrings(libraryStrings);
  return (
    <div role="status" aria-label={s.loading}>
      <RowListSkeleton />
    </div>
  );
}

function LibraryContent() {
  const s = useStrings(libraryStrings);
  const searchParams = useSearchParams();
  const tab = libraryTabFromParam(searchParams.get("tab"));
  const tabHref = (next: LibraryTab) => libraryTabHref(searchParams.toString(), next);
  const meQuery = useMe();
  const { data: me } = meQuery;
  // Each collection is requested only while its tab is open.
  const likesQuery = useLikes(!!me && tab === "liked");
  const playlistsQuery = usePlaylists(!!me && tab === "playlists");
  const followingQuery = useFollowing(!!me && tab === "following");
  const tabStrip = useActiveTabScroll(tab);
  const [creating, setCreating] = useState(false);

  if (meQuery.isLoading) return <LibraryLoading />;
  if (meQuery.isError && !me) return <QueryError label={s.accountLabel} query={meQuery} />;
  if (!me) {
    return (
      <div className="flex flex-col gap-7">
        <h1 className="page-title">{s.title}</h1>
        <EmptyState
          icon={<LibraryIcon width={24} height={24} />}
          title={s.signedOutTitle}
          action={
            <Link href="/login" className="action-primary">
              {s.signIn}
            </Link>
          }
        >
          {s.signedOutBody}
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-col gap-5">
        <div className="flex items-center justify-between gap-4 sm:items-end">
          <h1 className="page-title">{s.title}</h1>
          <button type="button" aria-label={s.createPlaylist} title={s.createPlaylist} className="action-primary shrink-0 max-sm:w-11 max-sm:px-0" onClick={() => setCreating(true)}>
            <PlusIcon width={18} height={18} />
            <span className="max-sm:hidden">{s.createPlaylist}</span>
          </button>
        </div>
        <QueryError label={s.accountLabel} query={meQuery} />
        <nav ref={tabStrip} aria-label={s.sections} className="no-scrollbar motion-safe:scroll-smooth -mx-1 flex gap-2 overflow-x-auto px-1 py-1">
          {TABS.map((item) => (
            <Link
              key={item}
              data-tab={item}
              href={tabHref(item)}
              scroll={false}
              aria-current={tab === item ? "page" : undefined}
              className="filter-chip shrink-0 max-sm:min-h-11"
            >
              {s.tabs[item]}
            </Link>
          ))}
        </nav>
      </header>

      {tab === "playlists" && <PlaylistInvitations />}
      {tab === "playlists" && <PlaylistsTab query={playlistsQuery} likedHref={tabHref("liked")} onCreate={() => setCreating(true)} />}
      {tab === "liked" && <LikedTab query={likesQuery} />}
      {tab === "following" && <FollowingTab query={followingQuery} />}
      {tab === "recent" && <RecentTab />}
      {tab === "downloads" && <DownloadsTab playlistsHref={tabHref("playlists")} />}

      <CreatePlaylistDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

export default function LibraryPage() {
  return (
    <Suspense fallback={<LibraryLoading />}>
      <LibraryContent />
    </Suspense>
  );
}
