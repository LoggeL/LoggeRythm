"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import Cover from "@/components/ui/Cover";
import { karaokeJamStrings } from "@/components/party/karaokeJamStrings";
import { useMe } from "@/hooks/useAuth";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { KARAOKE_LIBRARY_QUERY_KEY, fetchKaraokeLibrary } from "@/lib/karaoke/library";
import { userMessage } from "@/lib/userMessage";
import { usePartyStore } from "@/store/party";

export default function KaraokeJamSetup() {
  const s = useStrings(karaokeJamStrings);
  const router = useRouter();
  const active = usePartyStore(state => state.active ? state.code : null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const ownerId = useMe().data?.id;
  const owner = useRef<string | number | null>(null);
  useEffect(() => {
    owner.current = ownerId ?? null;
    return () => { owner.current = null; };
  }, [ownerId]);
  const library = useQuery({
    queryKey: KARAOKE_LIBRARY_QUERY_KEY,
    queryFn: ({ signal }) => fetchKaraokeLibrary(signal),
    enabled: !active,
    staleTime: 0,
  });
  const songs = useMemo(() => library.data?.tracks.map(entry => entry.track) ?? [], [library.data]);
  const ids = songs.filter(t => picked.has(t.id)).map(t => t.id);
  const shown = songs.filter(t => (t.title + " " + t.artist).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const all = songs.length === ids.length;
  async function create() {
    if (submitting.current || !ids.length || ownerId == null) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const room = await api.createKaraokeJam(ids);
      if (owner.current !== ownerId) return;
      if (!room.karaoke || !room.is_host || room.viewer_key !== "u:" + ownerId || room.tracks.length) {
        throw new Error(s.notSupported);
      }
      usePartyStore.getState().setActiveCode(room.code);
      usePartyStore.getState().applyPartyState(room);
      router.replace("/party/" + encodeURIComponent(room.code));
    } catch (cause) {
      submitting.current = false;
      setBusy(false);
      setError(userMessage(cause));
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-12">
      <Link href="/karaoke" className="page-eyebrow text-accent">{s.prepare}</Link>
      <h1 className="page-title">{s.title}</h1>
      {active ? (
        <Link className="action-primary" href={"/party/" + encodeURIComponent(active)}>{s.go}</Link>
      ) : (
        <>
          <p className="max-w-xl text-pretty leading-relaxed text-muted">{s.intro}</p>
          {library.isPending && <p role="status">{s.loading}</p>}
          {(error || library.error) && (
            <p role="alert" className="text-danger">
              {error || userMessage(library.error)}
              <button type="button" className="ml-3 underline" onClick={() => void library.refetch()}>{s.refresh}</button>
            </p>
          )}
          {library.isSuccess && (!songs.length ? (
            <div className="rounded-2xl border border-hairline p-5">
              <p>{s.empty}</p>
              <Link href="/karaoke" className="action-secondary mt-4">{s.prepare}</Link>
            </div>
          ) : (
            <>
              <div className="sticky top-0 z-10 space-y-3 rounded-xl border border-hairline bg-panel p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-lg font-bold">{s.choose} · {ids.length}/{songs.length}</h2>
                  <button type="button" className="action-primary" disabled={busy || !ids.length || ownerId == null || library.isFetching}
                    onClick={() => void create()}>{busy ? s.loading : s.create}</button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <input type="search" className="min-w-32 flex-1 rounded-full border border-border bg-background px-4 py-2"
                    value={query} aria-label={s.filter} placeholder={s.filter} onChange={e => setQuery(e.target.value)} />
                  <button type="button" className="min-h-10 text-sm font-semibold text-accent" disabled={busy}
                    onClick={() => setPicked(new Set(all || ids.length === 200 ? [] : songs.slice(0, 200).map(t => t.id)))}>
                    {all || ids.length === 200 ? s.none : s.selectAll}
                  </button>
                </div>
                {songs.length > 200 && <p className="text-sm text-muted">{s.limit}</p>}
              </div>
              <ul className="divide-y divide-hairline">
                {shown.map(track => (
                  <li key={track.id}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-3 hover:bg-panel">
                      <input type="checkbox" className="size-5 shrink-0 accent-[var(--accent)]" checked={picked.has(track.id)}
                        disabled={busy || (ids.length >= 200 && !picked.has(track.id))}
                        onChange={() => {
                          const next = new Set(picked);
                          if (next.has(track.id)) next.delete(track.id);
                          else next.add(track.id);
                          setPicked(next);
                        }} />
                      <Cover src={track.cover} className="size-11 shrink-0 rounded-md" />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{track.title}</span>
                        <span className="block truncate text-sm text-muted">{track.artist}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {!shown.length && <p className="text-muted">{s.noMatches}</p>}
            </>
          ))}
        </>
      )}
    </div>
  );
}
