"use client";

import { useId, useState, type MouseEvent } from "react";
import Link from "next/link";
import QueryState, { type StatefulQuery } from "@/components/browse/QueryState";
import ContextMenu from "@/components/ContextMenu";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import { CardGridSkeleton } from "@/components/Skeleton";
import { Morph, useMorphSource } from "@/components/motion/Morph";
import {
  ChevronDownIcon,
  EditIcon,
  FolderIcon,
  HeartIcon,
  LibraryIcon,
  MoreIcon,
  PlusIcon,
  TrashIcon,
  UsersIcon,
} from "@/components/icons";
import { usePlaylistFolders } from "@/hooks/usePlaylistFolders";
import { useStrings } from "@/hooks/useStrings";
import { localeTag } from "@/lib/i18n";
import {
  folderCountLabel,
  layoutPlaylistFolders,
  type PlaylistFolderGroup,
  type PlaylistFolderLayout,
} from "@/lib/playlistFolders";
import {
  isOwnedLibraryPlaylist,
  libraryPlaylistSubtitle,
} from "@/lib/playlistPermissions";
import { playlistStrings } from "@/lib/playlistStrings";
import { playlistPath } from "@/lib/slugs";
import { userMessage } from "@/lib/userMessage";
import type { PlaylistFolder, PlaylistSummary } from "@/types";
import { libraryStrings } from "../libraryStrings";
import ListFilter, { NoFilterMatch } from "./ListFilter";
import { DeleteFolderDialog, FolderNameDialog } from "./PlaylistFolderDialogs";
import TabHeader from "./TabHeader";
import { FILTER_THRESHOLD, matchesFilter } from "./filter";

const GRID = "grid grid-cols-2 gap-1 sm:grid-cols-3 sm:gap-2 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6";
const CARD = "music-card group block w-full min-w-0 p-2.5 text-left sm:p-3";

type SortKey = "recent" | "name";
const SCOPES = ["all", "owned", "shared"] as const;
type ScopeKey = (typeof SCOPES)[number];
type FolderDialog = { kind: "create" } | { kind: "rename" | "delete"; folder: PlaylistFolder } | null;

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, localeTag());

/** One playlist; its cover and name travel into the header of the playlist page. */
function PlaylistTile({ playlist }: { playlist: PlaylistSummary }) {
  const s = useStrings(playlistStrings);
  const href = playlistPath(playlist);
  const subtitle = libraryPlaylistSubtitle(playlist);
  const morph = useMorphSource(href, { title: playlist.name, cover: playlist.cover_url, subtitle });
  const sharedOrCollaborative = Boolean(
    playlist.is_collaborative || playlist.is_collaborator,
  );
  return (
    <Link href={href} onClick={morph.arm} transitionTypes={morph.types} className={CARD}>
      <span className="relative mb-3 block">
        <Morph name={morph.art} part="art">
          <Cover src={playlist.cover_url} className="aspect-square w-full rounded-xl" />
        </Morph>
        {sharedOrCollaborative && (
          <span
            title={
              playlist.is_collaborative
                ? s.collaborativePlaylist
                : s.sharedPlaylist
            }
            className="pointer-events-none absolute bottom-2 right-2 inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-backdrop/85 text-foreground backdrop-blur-sm"
          >
            <UsersIcon
              width={14}
              height={14}
              aria-hidden="true"
              className={playlist.is_collaborative ? "text-accent" : "text-muted"}
            />
          </span>
        )}
      </span>
      <Morph name={morph.title} part="title">
        <span className="block truncate text-sm font-semibold">{playlist.name}</span>
      </Morph>
      <Morph name={morph.meta} part="meta">
        <span className="mt-1 block truncate text-xs text-muted">{subtitle}</span>
      </Morph>
    </Link>
  );
}

/** A folder row that expands inline to its playlists; rename/delete sit in its menu. */
function FolderRow({
  group,
  expanded,
  onToggle,
  onRename,
  onDelete,
}: {
  group: PlaylistFolderGroup;
  expanded: boolean;
  onToggle: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const s = useStrings(libraryStrings).folders;
  const panelId = useId();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { folder, playlists } = group;
  const menuLabel = s.options(folder.name);

  function openMenu(event: MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.right - 264, y: rect.bottom + 6 });
  }

  return (
    <li>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-control)] px-2.5 py-2 text-left transition-colors hover:bg-foreground/[0.05]"
        >
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-foreground/[0.06] text-muted">
            <FolderIcon width={22} height={22} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{folder.name}</span>
            <span className="mt-0.5 block truncate text-xs text-muted">{folderCountLabel(playlists.length)}</span>
          </span>
          <ChevronDownIcon
            width={18}
            height={18}
            aria-hidden="true"
            className={`shrink-0 text-muted transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`}
          />
        </button>
        <button
          type="button"
          onClick={openMenu}
          aria-label={menuLabel}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          title={menuLabel}
          className="action-icon h-10 w-10 shrink-0"
        >
          <MoreIcon width={20} height={20} />
        </button>
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            onClose={() => setMenu(null)}
            items={[
              { label: s.rename, icon: <EditIcon />, onClick: onRename },
              { label: s.delete, icon: <TrashIcon />, danger: true, separated: true, onClick: onDelete },
            ]}
          />
        )}
      </div>
      {expanded && (
        <div id={panelId} className="pb-3 pt-1">
          {playlists.length === 0 ? (
            <p className="px-2.5 text-sm text-muted">
              {s.empty}
            </p>
          ) : (
            <ul className={GRID}>
              {playlists.map((playlist) => (
                <li key={String(playlist.id)}>
                  <PlaylistTile playlist={playlist} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function FolderMismatch({ message, onRetry }: { message: string; onRetry: () => void }) {
  const s = useStrings(libraryStrings).playlists;
  return (
    <div role="alert" className="error-panel flex flex-wrap items-center justify-between gap-3">
      <span>{s.mismatch(message)}</span>
      <button type="button" className="action-secondary" onClick={onRetry}>
        {s.reload}
      </button>
    </div>
  );
}

export default function PlaylistsTab({ query, likedHref, onCreate }: { query: StatefulQuery<PlaylistSummary[]>; likedHref: string; onCreate: () => void }) {
  const s = useStrings(libraryStrings);
  const foldersQuery = usePlaylistFolders();
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<SortKey>("recent");
  const [scope, setScope] = useState<ScopeKey>("all");
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [folderDialog, setFolderDialog] = useState<FolderDialog>(null);
  const count = query.data?.length;
  const folderCount = foldersQuery.data?.length ?? 0;
  const meta =
    count === undefined
      ? undefined
      : s.playlists.count(count, folderCount);

  function toggleFolder(id: number) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <section aria-labelledby="playlist-heading">
      <TabHeader id="playlist-heading" title={s.playlists.title} meta={meta} />
      <QueryState
        query={query}
        label={s.playlists.title}
        skeleton={<CardGridSkeleton count={5} />}
        empty={
          <EmptyState
            icon={<LibraryIcon width={24} height={24} />}
            title={s.playlists.empty}
            action={
              <button type="button" className="action-secondary" onClick={onCreate}>
                {s.createPlaylist}
              </button>
            }
          >
            {s.playlists.emptyBody}
          </EmptyState>
        }
      >
        {(playlists) => (
          <QueryState
            query={foldersQuery}
            label={s.playlists.foldersLabel}
            skeleton={<CardGridSkeleton count={5} />}
            empty={null}
            isEmpty={() => false}
          >
            {(folders) => {
              const hasShared = playlists.some(
                (playlist) => !isOwnedLibraryPlaylist(playlist),
              );
              const scoped =
                scope === "owned"
                  ? playlists.filter((playlist) => isOwnedLibraryPlaylist(playlist))
                  : scope === "shared"
                    ? playlists.filter(
                        (playlist) => !isOwnedLibraryPlaylist(playlist),
                      )
                    : playlists;
              const filtered = scoped.filter((playlist) =>
                matchesFilter(term, playlist.name, playlist.description, playlist.owner_name ?? undefined),
              );
              const sorted = sort === "name" ? [...filtered].sort(byName) : filtered;
              // Filtering searches every playlist, folders included, as one flat list.
              const filtering = term.trim().length > 0 || scope !== "all";
              let layout: PlaylistFolderLayout;
              try {
                layout = filtering
                  ? { groups: [], topLevel: sorted }
                  : layoutPlaylistFolders(sorted, sort === "name" ? [...folders].sort(byName) : folders);
              } catch (error) {
                // Both lists refetch after a change elsewhere; judge them once neither is in flight.
                if (query.isFetching || foldersQuery.isFetching) return <CardGridSkeleton count={5} />;
                return (
                  <FolderMismatch
                    message={userMessage(error)}
                    onRetry={() => {
                      void query.refetch();
                      void foldersQuery.refetch();
                    }}
                  />
                );
              }
              return (
                <>
                  {(hasShared || playlists.length > FILTER_THRESHOLD) && (
                    <div className="mb-4 flex flex-wrap items-center gap-2">
                      {hasShared && (
                        <div role="group" aria-label={s.playlists.scopeLabel} className="flex items-center gap-1.5">
                          {SCOPES.map((key) => (
                            <button
                              key={key}
                              type="button"
                              aria-pressed={scope === key}
                              onClick={() => setScope(key)}
                              className="filter-chip"
                            >
                              {s.playlists.scope[key]}
                            </button>
                          ))}
                        </div>
                      )}
                      {playlists.length > FILTER_THRESHOLD && (
                        <>
                          <ListFilter label={s.playlists.filter} value={term} onChange={setTerm} className="flex-1 sm:max-w-64" />
                          <select
                            aria-label={s.playlists.sortBy}
                            value={sort}
                            onChange={(event) => setSort(event.target.value as SortKey)}
                            className="field-input w-auto shrink-0 rounded-full py-2 pl-4 pr-3 text-xs font-semibold sm:min-h-10"
                          >
                            <option value="recent">{s.playlists.sort.recent}</option>
                            <option value="name">{s.playlists.sort.name}</option>
                          </select>
                        </>
                      )}
                    </div>
                  )}
                  {filtering && layout.topLevel.length === 0 ? (
                    term.trim().length > 0 ? (
                      <NoFilterMatch term={term} onReset={() => setTerm("")} />
                    ) : (
                      <EmptyState
                        title={s.playlists.noneInView}
                        action={
                          <button type="button" className="action-secondary" onClick={() => setScope("all")}>
                            {s.playlists.showAll}
                          </button>
                        }
                      />
                    )
                  ) : (
                    <>
                      {layout.groups.length > 0 && (
                        <ul aria-label={s.folders.list} className="mb-3 flex flex-col gap-0.5">
                          {layout.groups.map((group) => (
                            <FolderRow
                              key={group.folder.id}
                              group={group}
                              expanded={expanded.has(group.folder.id)}
                              onToggle={() => toggleFolder(group.folder.id)}
                              onRename={() => setFolderDialog({ kind: "rename", folder: group.folder })}
                              onDelete={() => setFolderDialog({ kind: "delete", folder: group.folder })}
                            />
                          ))}
                        </ul>
                      )}
                      <ul className={GRID}>
                        {!filtering && (
                          <li>
                            <Link href={likedHref} scroll={false} className={CARD}>
                              <span className="mb-3 grid aspect-square w-full place-items-center rounded-xl bg-gradient-to-br from-brand to-like text-on-light">
                                <HeartIcon filled width={44} height={44} />
                              </span>
                              <span className="block truncate text-sm font-semibold">{s.likedSongs}</span>
                            </Link>
                          </li>
                        )}
                        {layout.topLevel.map((playlist) => (
                          <li key={String(playlist.id)}>
                            <PlaylistTile playlist={playlist} />
                          </li>
                        ))}
                        {!filtering && (
                          <li>
                            <button type="button" onClick={onCreate} className={CARD}>
                              <span className="mb-3 grid aspect-square w-full place-items-center rounded-xl border border-dashed border-border text-muted transition-colors group-hover:border-muted group-hover:text-foreground">
                                <PlusIcon width={36} height={36} />
                              </span>
                              <span className="block truncate text-sm font-semibold">{s.playlists.newPlaylist}</span>
                            </button>
                          </li>
                        )}
                        {!filtering && (
                          <li>
                            <button type="button" onClick={() => setFolderDialog({ kind: "create" })} className={CARD}>
                              <span className="mb-3 grid aspect-square w-full place-items-center rounded-xl border border-dashed border-border text-muted transition-colors group-hover:border-muted group-hover:text-foreground">
                                <FolderIcon width={36} height={36} />
                              </span>
                              <span className="block truncate text-sm font-semibold">{s.folders.newFolder}</span>
                            </button>
                          </li>
                        )}
                      </ul>
                    </>
                  )}
                </>
              );
            }}
          </QueryState>
        )}
      </QueryState>
      {folderDialog?.kind === "create" && <FolderNameDialog onClose={() => setFolderDialog(null)} />}
      {folderDialog?.kind === "rename" && <FolderNameDialog folder={folderDialog.folder} onClose={() => setFolderDialog(null)} />}
      {folderDialog?.kind === "delete" && <DeleteFolderDialog folder={folderDialog.folder} onClose={() => setFolderDialog(null)} />}
    </section>
  );
}
