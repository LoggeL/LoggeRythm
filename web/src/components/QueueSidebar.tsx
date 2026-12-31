"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { QUEUE_DOCK_QUERY, usePlayerStore } from "@/store/player";
import { usePartyStore } from "@/store/party";
import { openSaveAsPlaylist } from "@/store/saveAsPlaylist";
import { api } from "@/lib/api";
import { partyStrings } from "@/lib/partyStrings";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import { CloseIcon, SavePlaylistIcon, UsersIcon } from "@/components/icons";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useStrings } from "@/hooks/useStrings";
import QueueList, { useUpcomingQueue } from "@/components/queue/QueueList";
import { queueStrings } from "@/components/queue/queueStrings";
import { useClearQueueWithUndo } from "@/components/queue/useClearQueueWithUndo";

/** Longer than the panel's closing transition below. */
const CLOSED_AFTER_MS = 300;
function subscribeDock(listener: () => void) {
  const media = window.matchMedia(QUEUE_DOCK_QUERY);
  const resize = () => {
    // When the dock loses its column, never turn it into a modal. Restore
    // the desktop preference when the column fits again.
    usePlayerStore.setState((s) => ({ queueOpen: media.matches && s.queueDockOpen }));
    listener();
  };
  media.addEventListener("change", resize);
  return () => media.removeEventListener("change", resize);
}
const dockSnapshot = () => window.matchMedia(QUEUE_DOCK_QUERY).matches;
const serverDockSnapshot = () => false;

/**
 * Queue panel: docked beside the main panel from 1280px, a slide-over sheet
 * below that. It stays mounted while closed (and `inert`) so opening and
 * closing can animate. Its list does not: a queue of a thousand songs would
 * otherwise be rendered again, unseen, on every song change.
 */
export default function QueueSidebar({ offlineOnly = false }: { offlineOnly?: boolean }) {
  const strings = useStrings(queueStrings);
  const open = usePlayerStore((s) => s.queueOpen);
  const setOpen = usePlayerStore((s) => s.setQueueOpen);
  const queue = usePlayerStore((s) => s.queue);
  const queueContext = usePlayerStore((s) => s.queueContext);
  const autoRadioLoading = usePlayerStore((s) => s.autoRadioLoading);
  const partyActive = usePartyStore((s) => s.active);
  const partyCode = usePartyStore((s) => s.code);
  const partyName = usePartyStore((s) => s.name);
  const { upcoming } = useUpcomingQueue();
  const clearing = useClearQueueWithUndo();

  const router = useRouter();
  const [startingParty, setStartingParty] = useState(false);
  const [showJoinForm, setShowJoinForm] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const docked = useSyncExternalStore(subscribeDock, dockSnapshot, serverDockSnapshot);
  const panelRef = useRef<HTMLElement>(null);
  const closeQueue = useCallback(() => setOpen(false), [setOpen]);
  useDialogFocus(open && !docked, panelRef, closeQueue);
  // Keep the first paint still, then animate user-initiated changes.
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setAnimate(true), 350);
    return () => window.clearTimeout(t);
  }, []);

  const [listed, setListed] = useState(open);
  if (open && !listed) setListed(true);
  useEffect(() => {
    if (open) return;
    const t = window.setTimeout(() => setListed(false), CLOSED_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [open]);

  const startParty = async () => {
    setStartingParty(true);
    try {
      // The Jam continues the host's current queue right where it is.
      const party = await api.createParty(undefined, usePlayerStore.getState().partyStartSnapshot());
      try {
        usePlayerStore.getState().adoptPartyQueue(
          party.tracks.map((entry) => entry.deezer_id),
          party.tracks.map((entry) => entry.id),
        );
      } finally {
        usePartyStore.getState().setActiveCode(party.code);
        usePartyStore.getState().applyPartyState(party);
        router.push(`/party/${party.code}`);
      }
    } catch (error) {
      toast.error(partyStrings.startFailed(userMessage(error)));
    } finally {
      setStartingParty(false);
    }
  };

  const joinPartyByCode = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) return;
    setJoinCode("");
    setShowJoinForm(false);
    if (!docked) closeQueue();
    router.push(`/party/${encodeURIComponent(cleaned)}`);
  };

  return (
    <>
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={closeQueue}
        className={`fixed inset-0 z-[65] bg-black/60 backdrop-blur-sm transition-opacity duration-200 motion-reduce:transition-none xl:hidden ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <aside
        ref={panelRef}
        role={docked ? "complementary" : "dialog"}
        aria-modal={!docked && open ? true : undefined}
        aria-label={strings.title}
        aria-hidden={!open}
        inert={!open}
        className={`fixed inset-y-0 right-0 z-[70] flex w-full max-w-sm flex-col overflow-hidden bg-backdrop shadow-[var(--shadow-pop)] sm:max-w-[360px] xl:static xl:z-auto xl:max-w-none xl:border-l xl:border-hairline xl:shadow-none ${
          animate ? "transition-[width,margin,transform,opacity] duration-200 ease-out motion-reduce:transition-none" : ""
        } ${
          open
            ? "translate-x-0 opacity-100 xl:w-[340px] xl:flex-shrink-0"
            : "pointer-events-none translate-x-full opacity-0 xl:w-0 xl:translate-x-0 xl:border-l-0"
        }`}
      >
        <div className="flex h-full w-full flex-shrink-0 flex-col xl:w-[340px]">
          <header className="flex flex-shrink-0 items-center justify-between gap-2 px-4 pb-3 pt-[calc(1rem+env(safe-area-inset-top))] xl:pt-4">
            <div className="min-w-0">
              <h2 className="text-xl font-extrabold tracking-[-0.03em]">{strings.title}</h2>
              <p className="label-mono mt-1" aria-live="polite">
                {upcoming.length === 0
                  ? autoRadioLoading
                    ? strings.autoRadioLoading
                    : strings.nothingNext
                  : strings.upNext(upcoming.length)}
              </p>
            </div>
            <button data-dialog-autofocus type="button" onClick={closeQueue} aria-label={strings.close} className="action-icon">
              <CloseIcon width={20} height={20} />
            </button>
          </header>

          <div className="flex flex-shrink-0 flex-col gap-2 px-4 pb-4">
            <div className="flex items-center gap-1.5">
              {!offlineOnly && (
                partyActive && partyCode ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (!docked) closeQueue();
                      router.push(`/party/${encodeURIComponent(partyCode)}`);
                    }}
                    className="action-primary min-h-9 min-w-0 flex-1 px-3 text-[13px]"
                  >
                    <UsersIcon width={15} height={15} />
                    <span className="truncate">{strings.toJam(partyName || partyCode)}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => { if (!docked) closeQueue(); router.push("/karaoke/party"); }}
                      className="action-secondary min-h-9 px-2 text-[13px]"
                    >
                      {strings.karaokeJam}
                    </button>
                    <button type="button" onClick={startParty} disabled={startingParty} className="action-secondary min-h-9 min-w-0 flex-1 gap-1.5 px-2 text-[13px]">
                      <UsersIcon width={15} height={15} className="shrink-0 max-[350px]:hidden" />
                      <span className="truncate">{startingParty ? strings.starting : strings.startJam}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowJoinForm((v) => !v)}
                      aria-expanded={showJoinForm}
                      className="action-secondary min-h-9 px-2.5 text-[13px]"
                    >
                      {strings.code}
                    </button>
                  </>
                )
              )}
              {!offlineOnly && queue.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openSaveAsPlaylist({
                      defaultName: strings.playlistName(queueContext),
                      tracks: queue,
                    })
                  }
                  aria-label={strings.saveAsPlaylistLabel}
                  title={strings.saveAsPlaylist}
                  className="action-icon h-9 min-h-9 w-9 shrink-0 border border-border max-sm:size-11"
                >
                  <SavePlaylistIcon width={16} height={16} />
                </button>
              )}
              {clearing.canClear && upcoming.length > 0 && (
                <button type="button" onClick={clearing.clear} className="action-secondary min-h-9 px-2.5 text-[13px]">
                  {strings.clear}
                </button>
              )}
            </div>
            {!offlineOnly && showJoinForm && !partyActive && (
              <form onSubmit={joinPartyByCode} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder={strings.codeHint}
                  aria-label={strings.enterCode}
                  maxLength={16}
                  className="field-input min-h-9 flex-1 px-3 py-1.5 font-mono text-xs uppercase"
                />
                <button type="submit" disabled={!joinCode.trim()} className="action-primary min-h-9 px-3 text-xs">
                  {strings.join}
                </button>
              </form>
            )}
          </div>

          <div className="scroll-area min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(1rem+env(safe-area-inset-bottom))] [scrollbar-gutter:stable]">
            {listed && <QueueList offlineOnly={offlineOnly} onNavigate={!docked ? closeQueue : undefined} />}
          </div>

          {clearing.undo && (
            <div role="status" className="animate-in m-3 mt-0 flex flex-shrink-0 items-center justify-between gap-3 rounded-xl border border-hairline bg-panel py-2 pl-4 pr-2 text-sm">
              <span className="min-w-0 truncate">
                {strings.cleared(clearing.clearedCount)}
              </span>
              <button type="button" onClick={clearing.undo} className="action-secondary min-h-9 px-4 text-[13px] text-accent-soft">
                {strings.undo}
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
