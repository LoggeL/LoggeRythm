"use client";

import { useRef, useState } from "react";
import dynamic from "next/dynamic";
import { QRCodeSVG } from "qrcode.react";
import { useQuery } from "@tanstack/react-query";
import ConfirmDialog from "@/components/ConfirmDialog";
import { karaokeJamStrings } from "@/components/party/karaokeJamStrings";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { fetchKaraokeLibrary, KARAOKE_LIBRARY_QUERY_KEY } from "@/lib/karaoke/library";
import { userMessage } from "@/lib/userMessage";
import { usePartyStore } from "@/store/party";
import type { KaraokeAction, KaraokeTurn, PartyState } from "@/types";
import MembersCard from "./MembersCard";
import { useShareLink } from "./useShareLink";

const Stage = dynamic(() => import("@/components/karaoke/KaraokeFullscreenStage"), { ssr: false });

type Props = {
  party: PartyState;
  locked: boolean;
  onExit: () => void;
  onRetry: () => void;
  onKick?: (key: string, name: string) => void;
  issue?: string | null;
  receive?: (state: PartyState) => void;
};

function TurnLabel({ turn, label, empty }: { turn: KaraokeTurn | null; label: string; empty: string }) {
  return (
    <div className="min-w-0">
      <p className="page-eyebrow text-accent">{label}</p>
      <p className="my-1 truncate font-display text-2xl font-bold tracking-tight md:text-4xl">{turn?.singer ?? empty}</p>
      {turn && <p className="truncate text-sm text-muted sm:text-base">{turn.song.title} · {turn.song.artist}</p>}
    </div>
  );
}

export default function KaraokeRoom({ party, locked, onExit, onKick, issue, onRetry, receive }: Props) {
  const s = useStrings(karaokeJamStrings);
  const room = party.karaoke;
  const host = party.is_host;
  const share = useShareLink(party.code);
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<string | null>(null);
  const showStage = host && !!room?.current && opened === room.current.id;
  const library = useQuery({
    queryKey: KARAOKE_LIBRARY_QUERY_KEY,
    queryFn: ({ signal }) => fetchKaraokeLibrary(signal),
    enabled: showStage,
    staleTime: 0,
  });

  if (!room) throw new Error(s.notSupported);
  const current = room.current;
  const next = room.queue[0] ?? null;
  const myPlace = room.queue.findIndex(turn => turn.singer_key === party.viewer_key) + 1;
  const stageTrack = showStage && library.data?.tracks.find(e => e.track.id === current?.song.track_id)?.track;
  const exitLabel = host ? s.end : s.leave;
  const blocked = pending || locked;
  const mine = new Set([current, ...room.queue].filter(t => t?.singer_key === party.viewer_key).map(t => t!.song.track_id));
  const shown = room.songs.filter(t => (t.title + " " + t.artist).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  async function act(action: KaraokeAction, target: string) {
    if (submitting.current || locked) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const updated = await api.karaokeTurn(party.code, action, target);
      if (!updated.karaoke || updated.code !== party.code || updated.viewer_key !== party.viewer_key) {
        throw new Error(s.failed);
      }
      if (receive) receive(updated);
      else {
        const store = usePartyStore.getState();
        if (store.code !== party.code || store.exitingCode === party.code) return;
        store.applyPartyState(updated);
      }
      if (action === "start" && updated.karaoke.current?.id === target) setOpened(target);
      if (action === "finish") setOpened(null);
    } catch (cause) {
      setError(userMessage(cause));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-12" data-testid="karaoke-jam">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="page-eyebrow">{s.title} · {party.code}</p>
          <h1 className="mt-1 font-display text-2xl font-bold">{s.performer} {party.viewer_name}</h1>
        </div>
        <button type="button" className="action-secondary" disabled={blocked} onClick={() => setConfirm(true)}>
          {exitLabel}
        </button>
      </header>
      {(issue || error) && (
        <div className="error-panel flex flex-wrap items-center justify-between gap-2">
          <p role="alert">{error || issue}</p>
          <button type="button" onClick={() => { setError(""); onRetry(); }} className="action-secondary">{s.refresh}</button>
        </div>
      )}
      <section className="flex flex-col gap-5 rounded-3xl border border-hairline bg-panel p-5 md:flex-row md:items-center md:p-7">
        <div className="min-w-0 flex-1 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2" aria-live="polite">
            <TurnLabel label={s.current} turn={current} empty={s.noOne} />
            <TurnLabel label={s.next} turn={next} empty={s.noNext} />
          </div>
          <p className="text-sm text-muted">{s.wait}</p>
          {host && (
            <div className="flex flex-wrap gap-2">
              {current ? (
                <>
                  <button type="button" className="action-primary" disabled={blocked} onClick={() => setOpened(current.id)}>{s.stage}</button>
                  <button type="button" className="action-secondary" disabled={blocked} onClick={() => void act("finish", current.id)}>{s.finish}</button>
                </>
              ) : (
                <button type="button" className="action-primary" disabled={blocked || !next}
                  onClick={() => { if (next) void act("start", next.id); }}>{s.start}</button>
              )}
              <button type="button" className="action-secondary" onClick={share.copy}>{share.copied ? s.copied : s.copy}</button>
            </div>
          )}
          {showStage && !stageTrack && (
            <div role="status">
              {library.isPending ? s.loading : (
                <>
                  {library.error ? userMessage(library.error) : s.notReady}
                  <button type="button" className="ml-3 underline" onClick={() => void library.refetch()}>{s.retry}</button>
                </>
              )}
            </div>
          )}
        </div>
        {host && share.shareUrl && (
          <aside className="flex items-center gap-3 md:w-44 md:flex-col md:text-center">
            <div className="w-32 shrink-0 rounded-xl bg-white p-3 md:w-44">
              <QRCodeSVG value={share.shareUrl} level="M" className="h-auto w-full" title={s.invite} />
            </div>
            <p className="text-sm text-muted">{s.join}</p>
          </aside>
        )}
      </section>

      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <section id="karaoke-songs" className="min-w-0 scroll-mt-24">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <h2 className="text-xl font-bold">{s.ready} · {room.songs.length}</h2>
            <a href="#karaoke-queue" className="inline-flex min-h-11 items-center text-sm font-medium text-accent lg:hidden">
              {myPlace ? s.yourPosition + " " + myPlace : s.line + " · " + room.queue.length} ↓
            </a>
          </div>
          <input type="search" value={query} aria-label={s.filter} placeholder={s.filter}
            className="my-4 min-h-11 w-full rounded-full border border-border bg-panel px-4" onChange={e => setQuery(e.target.value)} />
          {!shown.length && <p className="text-muted">{s.noMatches}</p>}
          <ul className="divide-y divide-hairline">
            {shown.map(song => (
              <li key={song.track_id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{song.title}</p>
                  <p className="truncate text-sm text-muted">{song.artist}</p>
                </div>
                <button type="button" className="action-secondary min-h-11 shrink-0 px-3 text-sm"
                  disabled={blocked || mine.has(song.track_id)} aria-label={(mine.has(song.track_id) ? s.added : s.wish) + " " + song.title}
                  onClick={() => void act("request", song.track_id)}>{mine.has(song.track_id) ? s.added : s.wish}</button>
              </li>
            ))}
          </ul>
        </section>

        <aside className="min-w-0 space-y-7">
          <section id="karaoke-queue" className="scroll-mt-24" aria-live="polite">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3">
              <h2 className="text-xl font-bold">{s.line} · {room.queue.length}</h2>
              <a href="#karaoke-songs" className="inline-flex min-h-11 items-center text-sm font-medium text-accent lg:hidden">
                {s.ready} ↑
              </a>
            </div>
            {!room.queue.length && <p className="text-sm text-muted">{s.noNext}</p>}
            <ol className="divide-y divide-hairline" data-testid="singing-order">
              {room.queue.map((turn, i) => (
                <li className="flex items-center gap-3 py-3" key={turn.id}>
                  <span className="text-accent tabular-nums">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold">{turn.singer}</p>
                    <p className="truncate text-sm text-muted">{turn.song.title} · {turn.song.artist}</p>
                  </div>
                  {(host || turn.singer_key === party.viewer_key) && (
                    <button type="button" className="min-h-11 shrink-0 text-sm font-medium text-muted hover:text-foreground"
                      disabled={blocked} onClick={() => void act("remove", turn.id)}>
                      {turn.singer_key === party.viewer_key ? s.withdraw : s.remove}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </section>
          <MembersCard members={party.members} hostName={party.host_name} isHost={host} locked={blocked} onKick={onKick} />
        </aside>
      </div>

      {stageTrack && current && (
        <Stage key={current.id} jam={{
          track: stageTrack,
          onClose: () => setOpened(null),
          banner: (
            <div className="min-w-0 flex-1 text-right text-xs sm:text-lg" aria-live="polite">
              <div className="truncate font-bold text-accent">{s.now} · {current.singer}</div>
              <div className="truncate text-muted">{s.next} · {next?.singer ?? s.noNext}</div>
            </div>
          ),
        }} />
      )}
      <ConfirmDialog open={confirm} title={exitLabel} confirmLabel={exitLabel} busy={blocked} destructive
        onConfirm={() => { setConfirm(false); onExit(); }} onCancel={() => setConfirm(false)}>
        {host ? s.endAsk : s.leaveAsk}
      </ConfirmDialog>
    </div>
  );
}
