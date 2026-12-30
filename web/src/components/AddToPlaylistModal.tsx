"use client";

import { useState, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAddToPlaylistStore } from "@/store/addToPlaylist";
import {
  usePlaylists,
  useAddToPlaylist,
  useCreatePlaylist,
} from "@/hooks/useLibrary";
import { useMe } from "@/hooks/useAuth";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { canEditPlaylistTracks, isOwnedLibraryPlaylist } from "@/lib/playlistPermissions";
import { playlistStrings } from "@/lib/playlistStrings";
import { isSameRecording } from "@/lib/trackIdentity";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import { CheckIcon, PlusIcon, UsersIcon } from "@/components/icons";
import Cover from "@/components/ui/Cover";
import QueryError from "@/components/ui/QueryError";
import Modal from "@/components/Modal";
import type { Playlist } from "@/types";
import { addToPlaylistStrings } from "./addToPlaylistStrings";

const FILTER_THRESHOLD = 4;

export default function AddToPlaylistModal() {
  const s = useStrings(addToPlaylistStrings);
  const track = useAddToPlaylistStore((s) => s.track);
  const session = useAddToPlaylistStore((s) => s.session);
  const close = useAddToPlaylistStore((s) => s.close);
  const { data: me } = useMe();
  const qc = useQueryClient();
  const playlistQuery = usePlaylists(!!me && !!track);
  const addToPlaylist = useAddToPlaylist();
  const createPlaylist = useCreatePlaylist();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCollaborative, setNewCollaborative] = useState(false);
  const [filter, setFilter] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [savingBatch, setSavingBatch] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // Only the current selection may be submitted. A check authorizes duplicates
  // for specific destinations until the next edit, including edits mid-request.
  const [duplicateIds, setDuplicateIds] = useState<string[]>([]);
  const selectionVersion = useRef(0);
  const submitting = useRef(false);
  const saving = createPlaylist.isPending || addToPlaylist.isPending || savingBatch;
  const busy = saving || checking;

  const [lastSession, setLastSession] = useState(session);
  if (session !== lastSession) {
    setLastSession(session);
    setCreating(false);
    setNewName("");
    setNewCollaborative(false);
    setFilter("");
    setSelectedIds([]);
    setSavingBatch(false);
    setActionError(null);
    setChecking(false);
    setDuplicateIds([]);
  }

  if (!track) return null;

  function isTrackInCachedPlaylist(playlistId: string): boolean {
    const cached = qc.getQueryData<Playlist>(["playlist", playlistId]);
    if (!cached?.tracks) return false;
    return cached.tracks.some((entry) => isSameRecording(entry, track!));
  }

  function select(ids: string[]) {
    selectionVersion.current++;
    setChecking(false);
    setActionError(null);
    setDuplicateIds([]);
    setSelectedIds(ids);
  }

  function toggleSelected(id: string) {
    select(selectedIds.includes(id) ? selectedIds.filter((item) => item !== id) : [...selectedIds, id]);
  }

  // Ask the server (same rules as "Duplikate suchen") before adding; warn on a hit.
  async function checkThenAdd(ids: string[]) {
    if (submitting.current || busy || ids.length === 0) return;
    const submittedTrack = track!;
    select(ids);
    const version = selectionVersion.current;
    const current = () =>
      useAddToPlaylistStore.getState().session === session && selectionVersion.current === version;
    setChecking(true);
    try {
      const checks = await Promise.all(
        ids.map((id) => api.checkPlaylistAddDuplicates(id, [submittedTrack])),
      );
      if (!current()) return;
      const duplicates = ids.filter((id, index) => {
        const check = checks[index];
        if (String(check?.playlist_id) !== id || check.checked !== 1 || ![0, 1].includes(check.duplicate_count)) {
          throw new Error(addToPlaylistStrings.invalidCheck(id));
        }
        return check.duplicate_count === 1;
      });
      if (duplicates.length > 0) {
        setDuplicateIds(duplicates);
        return;
      }
    } catch (error) {
      if (current()) {
        setActionError(addToPlaylistStrings.checkFailed(userMessage(error)));
      }
      return;
    } finally {
      if (current()) setChecking(false);
    }
    addToTargets(ids, []);
  }

  function addToTargets(ids: string[], confirmed: string[]) {
    if (ids.length === 1) {
      const target = editable?.find((p) => String(p.id) === ids[0]);
      if (!target) throw new Error(addToPlaylistStrings.notEditable(ids[0]));
      addTo(ids[0], target.name, confirmed.includes(ids[0]));
    } else {
      void addToSelected(ids, confirmed);
    }
  }

  function addTo(id: string, name: string, allowDuplicates: boolean) {
    if (submitting.current) return;
    const submittedTrack = track!;
    setActionError(null);
    submitting.current = true;
    addToPlaylist.mutate({ id, track: submittedTrack, allowDuplicates }, {
      onSuccess: () => {
        toast.success(addToPlaylistStrings.addedTo(name));
        if (useAddToPlaylistStore.getState().session === session) close();
      },
      onError: (error) => {
        if (useAddToPlaylistStore.getState().session === session) setActionError(userMessage(error));
      },
      onSettled: () => { submitting.current = false; },
    });
  }

  async function addToSelected(targets: string[], confirmed: string[]) {
    if (submitting.current || targets.length === 0) return;
    const submittedTrack = track!;
    setActionError(null);
    submitting.current = true;
    setSavingBatch(true);
    try {
      const results = await Promise.allSettled(
        targets.map((id) =>
          addToPlaylist.mutateAsync({ id, track: submittedTrack, allowDuplicates: confirmed.includes(id) }),
        ),
      );
      const failures = results.filter((res): res is PromiseRejectedResult => res.status === "rejected");
      const succeeded = results.length - failures.length;
      if (failures.length > 0) {
        const msg = failures
          .map((f) => (userMessage(f.reason)))
          .join("; ");
        if (useAddToPlaylistStore.getState().session === session) {
          select(targets.filter((_, index) => results[index].status === "rejected"));
          setActionError(addToPlaylistStrings.partlyFailed(failures.length, targets.length, msg));
        }
        return;
      }
      toast.success(addToPlaylistStrings.addedToCount(succeeded));
      if (useAddToPlaylistStore.getState().session === session) close();
    } finally {
      submitting.current = false;
      setSavingBatch(false);
    }
  }

  async function createAndAdd(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name || submitting.current || busy) return;
    const submittedTrack = track!;
    setActionError(null);
    submitting.current = true;
    createPlaylist.mutate({ name, is_collaborative: newCollaborative }, {
      onSuccess: (playlist) => {
        if (useAddToPlaylistStore.getState().session === session) setCreating(false);
        addToPlaylist.mutate({ id: String(playlist.id), track: submittedTrack }, {
          onSuccess: () => {
            toast.success(addToPlaylistStrings.addedTo(playlist.name));
            if (useAddToPlaylistStore.getState().session === session) close();
          },
          onError: (error) => {
            if (useAddToPlaylistStore.getState().session === session) setActionError(userMessage(error));
          },
          onSettled: () => { submitting.current = false; },
        });
      },
      onError: (error) => {
        if (useAddToPlaylistStore.getState().session === session) setActionError(userMessage(error));
        submitting.current = false;
      },
    });
  }

  const list = playlistQuery.data;
  const editable = list?.filter(canEditPlaylistTracks);
  const selected = editable?.filter((p) => selectedIds.includes(String(p.id)));
  const selectionUnavailable = selectedIds.length > 0 && selected?.length !== selectedIds.length;
  const needle = filter.trim().toLowerCase();
  const visible =
    editable && needle
      ? editable.filter(
          (p) =>
            p.name.toLowerCase().includes(needle) ||
            (p.owner_name ?? "").toLowerCase().includes(needle),
        )
      : editable;

  return (
    <Modal
      open
      onClose={close}
      title={s.title}
      description={<span className="block truncate">{track.title} · {track.artist}</span>}
      footer={
        selectedIds.length > 0 && duplicateIds.length === 0 && !selectionUnavailable ? (
          <>
            <button type="button" onClick={() => select([])} disabled={saving} className="action-secondary">
              {s.clearSelection}
            </button>
            <button
              type="button"
              onClick={() => void checkThenAdd(selectedIds)}
              disabled={busy}
              className="action-primary"
            >
              {checking
                ? s.checking
                : saving
                  ? s.saving
                  : s.addTo(selectedIds.length)}
            </button>
          </>
        ) : undefined
      }
    >
      <div aria-busy={busy} className="flex flex-col">
        {creating ? (
          <form onSubmit={createAndAdd} className="flex flex-col gap-3 border-y border-hairline py-3">
            <label htmlFor="add-to-playlist-name" className="label-mono">
              {s.newPlaylist}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="add-to-playlist-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={s.newPlaylistName}
                aria-label={s.newPlaylistName}
                maxLength={120}
                disabled={busy}
                autoFocus
                required
                className="field-input min-w-0 flex-1"
              />
              <button type="submit" disabled={busy || !newName.trim()} className="action-primary shrink-0">
                {busy ? s.saving : s.create}
              </button>
            </div>
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={newCollaborative}
                onChange={(e) => setNewCollaborative(e.target.checked)}
                disabled={busy}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <span>{s.createCollaborative}</span>
            </label>
          </form>
        ) : (
          <div className="border-y border-hairline py-1">
            <button type="button" onClick={() => { select([]); setCreating(true); }} disabled={busy} className={ROW}>
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-art border border-dashed border-border text-muted transition-colors group-hover:border-foreground/40 group-hover:text-foreground">
                <PlusIcon width={18} height={18} />
              </span>
              <span className="font-display text-[15px] font-bold tracking-tight">{s.newPlaylist}</span>
            </button>
          </div>
        )}

        {selectionUnavailable && (
          <div role="alert" className="error-panel mt-3">
            {s.selectionUnavailable}
            <button type="button" onClick={() => select([])} className="action-secondary">{s.clearSelection}</button>
          </div>
        )}
        {duplicateIds.length > 0 && !selectionUnavailable && (
          <div role="alertdialog" aria-labelledby="duplicate-add-title" className="mt-3 flex flex-col gap-3 rounded-[var(--radius-control)] border border-hairline p-3">
            <p id="duplicate-add-title" className="font-display text-[15px] font-bold tracking-tight">
              {s.duplicate(track.title)}
            </p>
            <ul aria-label={s.selected} className="space-y-2 text-sm">
              {selected?.map((p) => (
                <li key={p.id} className="flex flex-wrap justify-between gap-x-3">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {p.name}{p.is_collaborative && <span className="text-muted"> · {playlistStrings.collaborative}</span>}
                  </span>
                  <span className="text-muted">
                    {duplicateIds.includes(String(p.id)) ? s.addAgain : s.addNew}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => select([])} disabled={saving} className="mr-auto text-sm text-muted hover:text-foreground">
                {s.clearSelection}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => setDuplicateIds([])}
                disabled={busy}
                className="action-primary"
              >
                {s.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDuplicateIds([]);
                  addToTargets(selectedIds, duplicateIds);
                }}
                disabled={busy}
                className="action-secondary"
              >
                {s.addAnyway}
              </button>
            </div>
          </div>
        )}
        {actionError && (
          <p role="alert" className="error-panel mt-3">
            {s.failed(actionError)}
          </p>
        )}
        <QueryError label={s.playlists} query={playlistQuery} className="mt-3" />
        {playlistQuery.isPending && (
          <div role="status" aria-label={s.loading} className="pt-2">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="flex items-center gap-3 py-2">
                <span className="skeleton h-11 w-11 shrink-0 rounded-art" />
                <span className="flex min-w-0 flex-1 flex-col gap-2">
                  <span className="skeleton h-3.5 w-1/2 rounded" />
                  <span className="skeleton h-3 w-1/4 rounded" />
                </span>
              </div>
            ))}
          </div>
        )}
        {editable && !playlistQuery.isError && editable.length === 0 && (
          <p className="py-8 text-center text-sm leading-relaxed text-muted">
            {list && list.length > 0
              ? s.noneEditable
              : s.none}
          </p>
        )}
        {editable && !playlistQuery.isError && editable.length > 0 && (
          <>
            {editable.length > FILTER_THRESHOLD && (
              <input
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={s.filterPlaceholder}
                aria-label={s.filter}
                className="field-input mt-3 min-h-10 text-sm"
              />
            )}
            <p className="label-mono flex items-center justify-between pb-1 pt-4">
              <span>{s.yourPlaylists}</span>
              <span className="tabular-nums">{visible?.length ?? 0}</span>
            </p>
            {visible && visible.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">
                {s.noMatch(filter.trim())}
              </p>
            ) : (
              visible?.map((p) => {
                const pid = String(p.id);
                const owned = isOwnedLibraryPlaylist(p);
                const checked = selectedIds.includes(pid);
                const alreadyIn = isTrackInCachedPlaylist(pid);
                const sublabel = !owned
                  ? p.owner_name
                    ? `${playlistStrings.collaborative} · ${playlistStrings.by(p.owner_name)}`
                    : playlistStrings.collaborative
                  : p.is_collaborative
                    ? playlistStrings.collaborative
                    : null;
                return (
                  <div key={p.id} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={saving}
                      onChange={() => toggleSelected(pid)}
                      aria-label={s.select(p.name)}
                      className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        selectedIds.length > 0
                          ? toggleSelected(pid)
                          : void checkThenAdd([pid])
                      }
                      disabled={saving}
                      className={ROW}
                    >
                      <Cover src={p.cover_url} className="h-11 w-11 rounded-art" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[15px] font-medium">{p.name}</span>
                          {p.is_collaborative && (
                            <UsersIcon width={14} height={14} aria-label={playlistStrings.collaborativePlaylist} className="shrink-0 text-accent" />
                          )}
                          {alreadyIn && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-success/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-success">
                              <CheckIcon width={10} height={10} aria-hidden="true" />
                              {s.contained}
                            </span>
                          )}
                        </span>
                        {sublabel && (
                          <span className="mt-0.5 block truncate text-xs text-muted">{sublabel}</span>
                        )}
                      </span>
                      <span className="label-mono shrink-0 tabular-nums">{playlistStrings.tracks(p.track_count)}</span>
                    </button>
                  </div>
                );
              })
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

const ROW = "group flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-control)] px-2 py-1.5 text-left transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] disabled:opacity-50 disabled:hover:bg-transparent";
