"use client";

import { use, useEffect, useRef, useState, type FormEvent } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useMe } from "@/hooks/useAuth";
import { useStrings } from "@/hooks/useStrings";
import { usePlayerStore } from "@/store/player";
import { partyStrings } from "@/lib/partyStrings";
import { playlistPath } from "@/lib/slugs";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import ConfirmDialog from "@/components/ConfirmDialog";
import Modal from "@/components/Modal";
import PartyScreenKiosk, { PARTY_REACTION_EMOJIS } from "@/components/party/PartyScreenKiosk";
import { CheckCircleIcon, CopyIcon, InfoCircleIcon } from "@/components/feedbackIcons";
import { CinemaIcon, EditIcon, NextIcon, SavePlaylistIcon, SparklesIcon } from "@/components/icons";
import Switch from "@/components/ui/Switch";
import MembersCard from "./MembersCard";
import KaraokeRoom from "./KaraokeRoom";
import PartyQueue from "./PartyQueue";
import PartySearch from "./PartySearch";
import { partyPageStrings } from "./partyPageStrings";
import { PartyBlocked, PartyEnded, PartySkeleton } from "./PartyStates";
import GuestParty from "./GuestParty";
import ShareCard from "./ShareCard";
import { usePartySearch } from "./usePartySearch";
import { usePartySession } from "./usePartySession";
import { useShareLink } from "./useShareLink";

export default function PartyPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const { data: me } = useMe();
  // Without an approved account you take part anonymously with a nickname.
  return me?.is_approved ? <MemberParty code={code} /> : <GuestParty code={code} />;
}

/** Spotify Jam-aligned party view for signed-in accounts. */
function MemberParty({ code }: { code: string }) {
  const s = useStrings(partyPageStrings);
  const router = useRouter();
  const session = usePartySession(code);
  const filling = useIsMutating({ mutationKey: ["party-auto-dj", code] }) > 0;
  const buffering = usePlayerStore((state) => state.isBuffering);
  const search = usePartySearch();
  const share = useShareLink(code);
  const [confirmExit, setConfirmExit] = useState<"leave" | "end" | null>(null);
  const [confirmTransfer, setConfirmTransfer] = useState<{ key: string; name: string } | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [kioskOpen, setKioskOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveCollaborative, setSaveCollaborative] = useState(true);
  const [savingPlaylist, setSavingPlaylist] = useState(false);
  const [recentReaction, setRecentReaction] = useState<{ id: string; emoji: string; name: string } | null>(null);
  const lastReactionId = useRef<string | null>(null);
  const reactionTimersRef = useRef<Set<number>>(new Set());
  const { party, isHost, guestsCanControl } = session;

  useEffect(() => {
    const timers = reactionTimersRef.current;
    return () => {
      for (const id of timers) window.clearTimeout(id);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const latest = party?.latest_reaction;
    if (!latest || latest.id === lastReactionId.current) return;
    lastReactionId.current = latest.id;
    const timers = reactionTimersRef.current;
    const showTimer = window.setTimeout(() => {
      timers.delete(showTimer);
      setRecentReaction({ id: latest.id, emoji: latest.emoji, name: latest.member_name });
    }, 0);
    timers.add(showTimer);
    const hideTimer = window.setTimeout(() => {
      timers.delete(hideTimer);
      setRecentReaction((cur) => (cur?.id === latest.id ? null : cur));
    }, 3200);
    timers.add(hideTimer);
  }, [party?.latest_reaction]);

  if (session.ended) {
    return <PartyEnded reason={session.endedReason ?? partyStrings.ended} />;
  }
  if (session.hasLeft && !party) {
    return <PartySkeleton />;
  }
  if (session.joinError) {
    return (
      <PartyBlocked
        title={s.joinBlocked}
        message={session.joinError}
        retryLabel={s.retryJoin}
        busyLabel={s.retryingJoin}
        busy={session.joining}
        onRetry={session.retryJoin}
      />
    );
  }
  if (session.isLoading && !party) return <PartySkeleton />;
  if (!party) {
    return (
      <PartyBlocked
        title={s.unavailable}
        message={session.loadError}
        retryLabel={s.reload}
        busyLabel={s.loading}
        busy={session.reloading}
        onRetry={session.reload}
      />
    );
  }

  if (party.karaoke) {
    return (
      <KaraokeRoom
        party={party}
        locked={session.queueLocked}
        issue={session.leaveError || session.queueError || (session.isStale ? session.loadError : null)}
        onExit={isHost ? session.endParty : session.leaveParty}
        onRetry={session.reload}
        onKick={session.kickMember}
      />
    );
  }

  const startRename = () => {
    setDraftName(party.name || "");
    setEditingName(true);
  };

  const submitRename = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    setEditingName(false);
    void session.saveSettings({ name: trimmed }, s.renamed);
  };

  const openSaveDialog = () => {
    setSaveName(s.savePlaylistDefaultName(party.name, party.code));
    setSaveCollaborative(true);
    setSaveDialogOpen(true);
  };

  const submitSavePlaylist = async (event: FormEvent) => {
    event.preventDefault();
    if (savingPlaylist) return;
    setSavingPlaylist(true);
    try {
      const created = await session.savePartyAsPlaylist({
        name: saveName.trim() || undefined,
        collaborative: saveCollaborative,
      });
      setSaveDialogOpen(false);
      router.push(playlistPath(created));
    } catch (cause) {
      toast.error(partyPageStrings.savePlaylistFailed(userMessage(cause)));
    } finally {
      setSavingPlaylist(false);
    }
  };

  const autoDj = Boolean(party.auto_dj);
  const skipVotes = party.skip_votes ?? [];
  const skipVotesNeeded = party.skip_votes_needed ?? 0;
  const hasVotedSkip = skipVotes.includes(party.viewer_key);
  const hasCurrentTrack = party.current_index >= 0 && party.current_index < party.tracks.length;

  return (
    <div className="animate-in">
      <header className="mb-8 grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div className="min-w-0">
          <p className="page-eyebrow">{s.jam}</p>
          {editingName ? (
            <form onSubmit={submitRename} className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                maxLength={80}
                autoFocus
                aria-label={s.nameLabel}
                placeholder={s.namePlaceholder}
                className="field-input max-w-md font-display text-xl font-bold"
              />
              <button type="submit" disabled={!draftName.trim() || session.settingsPending} className="action-primary min-h-11 px-4 text-sm">
                {s.save}
              </button>
              <button type="button" onClick={() => setEditingName(false)} className="action-secondary min-h-11 px-4 text-sm">
                {s.cancel}
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-3">
              <h1 className="page-title">{party.name || s.jam}</h1>
              {isHost && (
                <button
                  type="button"
                  onClick={startRename}
                  disabled={session.settingsPending}
                  aria-label={s.rename}
                  title={s.rename}
                  className="action-icon mt-1 h-10 w-10 shrink-0"
                >
                  <EditIcon width={18} height={18} />
                </button>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
            <p className="label-mono flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              {session.isStale ? (
                <span className="flex items-center gap-2 text-danger">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-danger" />
                  {s.stale}
                </span>
              ) : (
                <span className="flex items-center gap-2 text-accent">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent" />
                  {s.live}
                </span>
              )}
              <span aria-hidden="true" className="text-subtle">
                /
              </span>
              {isHost ? (
                <span className="text-foreground">{s.youAreHost}</span>
              ) : (
                <span className="min-w-0 break-words">
                  {s.hostBefore}<span className="normal-case text-foreground">{party.host_name}</span>
                </span>
              )}
              <span aria-hidden="true" className="text-subtle">
                /
              </span>
              <span className="tabular-nums">
                {s.people(party.members.length)}
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setKioskOpen(true)}
                className="action-primary"
              >
                <CinemaIcon width={16} height={16} />
                {s.openScreen}
              </button>
              {party.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={openSaveDialog}
                  className="action-secondary"
                >
                  <SavePlaylistIcon width={16} height={16} />
                  {s.savePlaylist}
                </button>
              )}
              {isHost ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirmExit("end")}
                    disabled={session.queueLocked}
                    className="action-secondary border-danger/35 text-danger hover:border-danger hover:bg-danger/10"
                  >
                    {session.leaving ? s.ending : s.end}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmExit("leave")}
                    disabled={session.queueLocked}
                    className="action-secondary"
                  >
                    {s.leaveShort}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmExit("leave")}
                  disabled={session.queueLocked}
                  className="action-secondary"
                >
                  {session.leaving ? s.leaving : s.leave}
                </button>
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={share.copy}
          disabled={!share.shareUrl}
          className="group flex min-h-11 w-full min-w-0 items-end justify-between gap-6 border-y border-hairline py-3 text-left transition-colors hover:border-foreground/30 disabled:opacity-60 motion-reduce:transition-none lg:w-auto lg:flex-col lg:items-end lg:justify-end lg:gap-2 lg:border-y-0 lg:border-l lg:py-1 lg:pl-8 lg:text-right"
        >
          <span className="min-w-0">
            <span className="label-mono block">{s.code}</span>
            <span className="mt-1.5 block break-all font-mono text-[clamp(2.25rem,10vw,3.5rem)] font-semibold leading-none tracking-[0.1em] text-foreground tabular-nums">
              {party.code}
            </span>
          </span>
          <span
            aria-live="polite"
            className={`label-mono flex shrink-0 items-center gap-2 pb-1 transition-colors motion-reduce:transition-none ${
              share.copied ? "text-success" : "group-hover:text-foreground"
            }`}
          >
            {share.copied ? <CheckCircleIcon width={15} height={15} /> : <CopyIcon width={15} height={15} />}
            {share.copied ? s.linkCopied : s.copyLink}
          </span>
        </button>
      </header>

      {session.leaveError && (
        <p role="alert" className="error-panel mb-4">
          {session.leaveError}
        </p>
      )}
      {session.detached && (
        <div
          role="status"
          data-testid="party-detached-banner"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-panel)] border border-accent/35 bg-[color-mix(in_srgb,var(--accent)_10%,var(--panel))] px-4 py-3 text-sm"
        >
          <p className="min-w-0 text-foreground">
            <strong className="font-semibold">{s.detachedTitle}</strong>{" "}
            <span className="text-muted">{s.detachedBody}</span>
          </p>
          <button
            type="button"
            onClick={session.rejoinPlayback}
            className="action-primary min-h-9 shrink-0 px-4 text-xs"
          >
            {s.reattach}
          </button>
        </div>
      )}
      {session.isStale && (
        <div className="error-panel mb-4 flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="min-w-0">
            {session.loadError}
          </p>
          <button type="button" onClick={session.reload} disabled={session.reloading} className="action-secondary min-h-9 px-4 text-xs">
            {session.reloading ? s.loading : s.reload}
          </button>
        </div>
      )}

      {/* Jam mode controls bar: host guest-control switch OR non-host local audio toggle */}
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-panel)] border border-hairline bg-panel/70 px-4 py-3">
        {isHost ? (
          <>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{s.guestControl}</p>
              <p className="text-xs leading-relaxed text-muted">{s.guestControlDetail}</p>
            </div>
            <Switch
              label={s.guestControl}
              checked={guestsCanControl}
              disabled={session.settingsPending}
              onChange={(checked) =>
                void session.saveSettings(
                  { guests_can_control: checked },
                  checked ? s.guestControlOn : s.guestControlOff,
                )
              }
            />
          </>
        ) : (
          <>
            <div className="flex min-w-0 flex-1 items-start gap-3 text-sm leading-relaxed text-muted">
              <InfoCircleIcon width={18} height={18} className="mt-0.5 shrink-0 text-muted" />
              <span>
                {guestsCanControl ? (
                  <>
                    <span className="font-medium text-foreground">{s.everyoneControls}</span>{" "}
                    {session.listenLocally ? s.controlListening : s.controlSilent}
                  </>
                ) : (
                  <>
                    <span className="font-medium text-foreground">{s.hostControls(party.host_name)}</span>{" "}
                    {session.listenLocally ? s.followListening : s.followSilent}
                  </>
                )}
              </span>
            </div>
            <div role="group" aria-label={s.listeningMode} className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-pressed={session.listenLocally}
                onClick={() => session.setListenLocally(true)}
                className="filter-chip min-h-9"
              >
                {s.listenHere}
              </button>
              <button
                type="button"
                aria-pressed={!session.listenLocally}
                onClick={() => session.setListenLocally(false)}
                className="filter-chip min-h-9"
              >
                {s.controlOnly}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Live Jam 2.0 interaction bar: Emoji reactions, Vote-to-Skip, and Auto-DJ */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-panel)] border border-hairline bg-panel/55 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label={s.sendReaction}>
            {PARTY_REACTION_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => void session.sendReaction(emoji)}
                aria-label={s.sendEmoji(emoji)}
                className="grid h-9 w-9 place-items-center rounded-full border border-transparent text-lg transition hover:scale-110 hover:border-hairline hover:bg-white/[0.06] active:scale-95"
              >
                {emoji}
              </button>
            ))}
          </div>
          {recentReaction && (
            <span
              role="status"
              aria-live="polite"
              className="animate-in inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/12 px-3 py-1 text-xs font-medium text-foreground"
            >
              <span className="text-base leading-none">{recentReaction.emoji}</span>
              <span>{recentReaction.name}</span>
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasCurrentTrack && (
            <button
              type="button"
              disabled={session.queueLocked}
              onClick={() => void session.voteSkip()}
              aria-pressed={hasVotedSkip}
              className={`action-secondary min-h-9 gap-1.5 px-3 text-xs ${
                hasVotedSkip ? "border-accent/45 text-accent" : ""
              }`}
            >
              <NextIcon width={14} height={14} />
              <span>{s.voteSkip(skipVotes.length, skipVotesNeeded)}</span>
            </button>
          )}
          {(isHost || guestsCanControl) && (
            <button
              type="button"
              disabled={session.queueLocked}
              onClick={() => void session.fillAutoDj()}
              className="action-secondary min-h-9 gap-1.5 px-3 text-xs"
            >
              <SparklesIcon width={14} height={14} className={autoDj ? "text-accent" : undefined} />
              {filling ? s.autoDjFilling : s.autoDjFill}
            </button>
          )}
          {isHost && (
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-hairline bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={autoDj}
                disabled={session.settingsPending}
                onChange={(e) =>
                  void session.saveSettings(
                    { auto_dj: e.target.checked },
                    e.target.checked ? s.autoDjOn : s.autoDjOff,
                  )
                }
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              {s.autoDj}
            </label>
          )}
        </div>
      </div>

      <div className="grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-10">
          <PartySearch
            search={search}
            disabled={session.queueLocked}
            onAdd={session.addTrack}
            onAddNext={session.addTrackNext}
          />
          <PartyQueue
            tracks={party.tracks}
            currentIndex={party.current_index}
            isHost={isHost}
            guestsCanControl={guestsCanControl}
            isPlaying={party.is_playing}
            viewerKey={party.viewer_key}
            hostName={party.host_name}
            bufferingCurrent={buffering}
            pending={session.queuePending}
            locked={session.queueLocked}
            error={session.queueError}
            onPlay={session.playAt}
            onTogglePlayback={session.togglePlayback}
            onNext={session.nextTrack}
            onPrev={session.prevTrack}
            onMove={session.moveTrack}
            onRemove={session.removeTrack}
          />
        </div>
        <aside className="flex min-w-0 flex-col gap-10">
          <MembersCard
            members={party.members}
            hostName={party.host_name}
            isHost={isHost}
            locked={session.queueLocked}
            onKick={session.kickMember}
            onTransferHost={(key, name) => setConfirmTransfer({ key, name })}
          />
          <ShareCard code={party.code} shareUrl={share.shareUrl} copied={share.copied} onCopy={share.copy} />
        </aside>
      </div>

      {kioskOpen && (
        <PartyScreenKiosk
          party={party}
          shareUrl={share.shareUrl}
          canControl={isHost || guestsCanControl}
          onTogglePlayback={session.togglePlayback}
          onNext={session.nextTrack}
          onReact={(emoji) => void session.sendReaction(emoji)}
          onClose={() => setKioskOpen(false)}
        />
      )}

      <Modal
        open={saveDialogOpen}
        onClose={() => setSaveDialogOpen(false)}
        title={s.savePlaylistTitle}
        description={s.savePlaylistBody(party.tracks.length)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setSaveDialogOpen(false)}
              disabled={savingPlaylist}
              className="action-secondary"
            >
              {s.cancel}
            </button>
            <button
              type="submit"
              form="party-save-playlist-form"
              disabled={savingPlaylist}
              className="action-primary"
            >
              {savingPlaylist ? s.savingPlaylist : s.createPlaylist}
            </button>
          </>
        }
      >
        <form id="party-save-playlist-form" onSubmit={(e) => void submitSavePlaylist(e)} className="flex flex-col gap-4 pt-1">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            {s.savePlaylistName}
            <input
              data-dialog-autofocus
              type="text"
              maxLength={120}
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              className="field-input font-normal"
            />
          </label>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-hairline bg-white/[0.03] px-3 py-2.5 text-sm">
            <input
              type="checkbox"
              checked={saveCollaborative}
              onChange={(e) => setSaveCollaborative(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <span>
              <strong className="block font-semibold text-foreground">{s.savePlaylistShared}</strong>
              <span className="block text-xs text-muted">
                {s.savePlaylistSharedDetail}
              </span>
            </span>
          </label>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmTransfer !== null}
        title={s.transferTitle}
        confirmLabel={s.transferConfirm}
        cancelLabel={s.cancel}
        busy={session.queuePending}
        onCancel={() => setConfirmTransfer(null)}
        onConfirm={() => {
          if (!confirmTransfer) return;
          const target = confirmTransfer;
          setConfirmTransfer(null);
          void session.transferHost(target.key, target.name);
        }}
      >
        {confirmTransfer && s.transferBody(confirmTransfer.name)}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmExit !== null}
        title={confirmExit === "end" ? s.endTitle : s.leaveTitle}
        confirmLabel={confirmExit === "end" ? s.end : s.leaveShort}
        cancelLabel={s.stay}
        destructive
        busy={session.leaving}
        onCancel={() => setConfirmExit(null)}
        onConfirm={() => {
          const action = confirmExit;
          setConfirmExit(null);
          if (action === "end") void session.endParty();
          else void session.leaveParty();
        }}
      >
        {confirmExit === "end" ? s.endBody : isHost ? null : s.leaveBody}
      </ConfirmDialog>
    </div>
  );
}
