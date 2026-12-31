"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import ConfirmDialog from "@/components/ConfirmDialog";
import { TextField } from "@/components/AuthFields";
import { AuthShell } from "@/components/AuthCard";
import { InfoCircleIcon } from "@/components/feedbackIcons";
import { SpinnerIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import MembersCard from "./MembersCard";
import KaraokeRoom from "./KaraokeRoom";
import PartyQueue from "./PartyQueue";
import PartySearch from "./PartySearch";
import { partyPageStrings } from "./partyPageStrings";
import { PartyBlocked, PartyEnded, PartySkeleton } from "./PartyStates";
import { useGuestParty } from "./useGuestParty";
import { usePartySearch } from "./usePartySearch";

const NICKNAME_MAX = 40;

/**
 * A Jam for people without an account: pick a nickname, then watch the queue
 * live, add songs, see normal server-stored track markers, and control playback
 * when the host allows it.
 */
export default function GuestParty({ code }: { code: string }) {
  const s = useStrings(partyPageStrings);
  const guest = useGuestParty(code);
  const search = usePartySearch();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const { phase } = guest;

  if (phase.kind === "checking") {
    return (
      <GuestFrame>
        <PartySkeleton />
      </GuestFrame>
    );
  }
  if (phase.kind === "ended") {
    return (
      <GuestFrame>
        <PartyEnded reason={phase.reason} homeHref="/login" homeLabel={s.signIn} />
      </GuestFrame>
    );
  }
  if (phase.kind === "error") {
    return (
      <GuestFrame>
        <PartyBlocked
          title={s.unavailable}
          message={phase.message}
          retryLabel={s.reload}
          busyLabel={s.loading}
          busy={false}
          onRetry={() => void guest.reload()}
        />
      </GuestFrame>
    );
  }
  if (phase.kind === "nickname" || phase.kind === "left") {
    return (
      <NicknameForm
        code={code}
        left={phase.kind === "left"}
        joining={guest.joining}
        error={guest.joinError}
        onJoin={guest.join}
      />
    );
  }

  const { party } = phase;
  if (party.karaoke) {
    return (
      <GuestFrame>
        <KaraokeRoom party={party} locked={guest.queueLocked} issue={guest.streamError}
          onExit={guest.leave} onRetry={guest.reload} receive={guest.receiveKaraoke} />
      </GuestFrame>
    );
  }
  const guestsCanControl = Boolean(party.guests_can_control);

  return (
    <GuestFrame>
      <div className="animate-in">
        <header className="mb-8">
          <p className="page-eyebrow">{s.jamWithCode(party.code)}</p>
          <h1 className="page-title">{party.name || s.jam}</h1>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
            <p className="label-mono flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="flex items-center gap-2 text-accent">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent" />
                {s.live}
              </span>
              <span aria-hidden="true" className="text-subtle">/</span>
              <span className="min-w-0 break-words">
                {s.hostBefore}<span className="normal-case text-foreground">{party.host_name}</span>
              </span>
              <span aria-hidden="true" className="text-subtle">/</span>
              <span className="min-w-0 break-words">
                {s.youAre.before}<span className="normal-case text-foreground">{party.viewer_name}</span>{s.youAre.after}
              </span>
            </p>
            <button type="button" onClick={() => setConfirmLeave(true)} disabled={guest.queueLocked} className="action-secondary">
              {guest.leaving ? s.leaving : s.leave}
            </button>
          </div>
        </header>

        {guest.streamError && (
          <div className="error-panel mb-4 flex flex-wrap items-center justify-between gap-3">
            <p role="alert" className="min-w-0">{guest.streamError}</p>
            <button type="button" onClick={guest.retryStream} className="action-secondary min-h-9 px-4 text-xs">
              {s.reconnect}
            </button>
          </div>
        )}

        <p className="mb-8 flex items-start gap-3 border-l-2 border-border py-0.5 pl-4 text-sm leading-relaxed text-muted">
          <InfoCircleIcon width={18} height={18} className="mt-0.5 shrink-0 text-muted" />
          <span>
            <span className="font-medium text-foreground">{s.musicPlaysAt(party.host_name)}</span>{" "}
            {guestsCanControl ? s.guestCanControl : s.guestCanAdd}
          </span>
        </p>

        <div className="grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="min-w-0 space-y-10">
            <PartySearch
              search={search}
              disabled={guest.queueLocked}
              isGuest
              guestCachedIds={guest.cachedIds}
              cacheError={guest.cacheError}
              onRetryCache={guest.retryCache}
              onAdd={guest.addTrack}
              onAddNext={guest.addTrackNext}
            />
            <PartyQueue
              tracks={party.tracks}
              currentIndex={party.current_index}
              isHost={false}
              guestsCanControl={guestsCanControl}
              isPlaying={party.is_playing}
              viewerKey={party.viewer_key}
              hostName={party.host_name}
              isGuest
              guestCachedIds={guest.cachedIds}
              cacheError={guest.cacheError}
              onRetryCache={guest.retryCache}
              pending={guest.queuePending}
              locked={guest.queueLocked}
              error={guest.queueError}
              onPlay={guestsCanControl ? guest.playAt : undefined}
              onTogglePlayback={guestsCanControl ? guest.togglePlayback : undefined}
              onNext={guestsCanControl ? guest.nextTrack : undefined}
              onPrev={guestsCanControl ? guest.prevTrack : undefined}
              onMove={guestsCanControl ? guest.moveTrack : undefined}
              onRemove={guest.removeTrack}
            />
          </div>
          <aside className="flex min-w-0 flex-col gap-10">
            <MembersCard members={party.members} hostName={party.host_name} />
          </aside>
        </div>

        <ConfirmDialog
          open={confirmLeave}
          title={s.leaveTitle}
          confirmLabel={s.leaveShort}
          cancelLabel={s.stay}
          destructive
          busy={guest.leaving}
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => {
            setConfirmLeave(false);
            void guest.leave();
          }}
        >
          {s.leaveBodyGuest}
        </ConfirmDialog>
      </div>
    </GuestFrame>
  );
}

function GuestFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-[96rem] px-4 pb-16 pt-[calc(1.5rem+env(safe-area-inset-top))] sm:px-6 lg:px-10">{children}</div>
  );
}

function NicknameForm({
  code,
  left,
  joining,
  error,
  onJoin,
}: {
  code: string;
  left: boolean;
  joining: boolean;
  error: string | null;
  onJoin: (nickname: string) => Promise<void>;
}) {
  const s = useStrings(partyPageStrings);
  const [nickname, setNickname] = useState("");
  const trimmed = nickname.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || joining) return;
    void onJoin(trimmed);
  };
  return (
    <AuthShell compact>
      <form onSubmit={submit} aria-labelledby="guest-join-title">
        <p className="page-eyebrow">{left ? s.youLeft : s.jamWithCode(code)}</p>
        <h1 id="guest-join-title" className="text-[clamp(2rem,5vw,2.75rem)] font-extrabold leading-none tracking-[-0.04em] [text-wrap:balance]">
          {left ? s.rejoinTitle : s.joinTitle}
        </h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          {s.joinBody}
        </p>
        <div className="mt-8">
          <TextField
            label={s.nickname}
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
            maxLength={NICKNAME_MAX}
            autoComplete="nickname"
            autoFocus
            required
            error={error}
            hint={s.nicknameHint(NICKNAME_MAX)}
          />
        </div>
        <button type="submit" disabled={!trimmed || joining} aria-busy={joining} className="action-primary mt-6 min-h-12 w-full text-[15px]">
          {joining && <SpinnerIcon width={18} height={18} aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {joining ? s.joining : s.join}
        </button>
        <p className="mt-6 text-sm text-muted">
          {s.haveAccount}{" "}
          <Link href="/login" className="font-medium text-foreground underline underline-offset-4">
            {s.signIn}
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
