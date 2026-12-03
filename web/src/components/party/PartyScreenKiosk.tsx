"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { currentTrack, usePlayerStore } from "@/store/player";
import { usePartyStore } from "@/store/party";
import { toast } from "@/store/toast";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { hiResCover } from "@/lib/cover";
import { trackArtistLabel } from "@/lib/trackArtists";
import Avatar from "@/components/Avatar";
import { CloseIcon, NextIcon, PauseIcon, PlayIcon } from "@/components/icons";
import WaveformScrubber from "@/components/player/WaveformScrubber";
import { useLiveTransitionProgress, useTrackTransition } from "@/components/player/useTrackTransition";
import RasterSleeve from "@/components/now-playing/RasterSleeve";
import PosterStage from "@/components/now-playing/PosterStage";
import PosterType from "@/components/now-playing/PosterType";
import PastedPoster from "@/components/now-playing/PastedPoster";
import { Clock, JamSticker, Reactions, useIdleChrome, useScreenAwake } from "@/components/now-playing/partyScreen";
import { NightToggle, PosterScene, usePosterPrint } from "@/components/now-playing/posterPrint";
import styles from "@/components/now-playing/fullscreen.module.css";
import type { PartyState, PartyTrack } from "@/types";

export const PARTY_REACTION_EMOJIS = ["🔥", "❤️", "🎉", "🙌", "😮", "💃"] as const;

function partyTrackToDisplay(pt: PartyTrack) {
  return {
    id: pt.deezer_id,
    title: pt.title,
    artist: pt.artist,
    artist_id: pt.artist_id,
    artists: pt.artists,
    album: pt.album,
    album_id: pt.album_id,
    cover: pt.cover,
    duration_sec: pt.duration_sec,
  };
}

/** Takes over the whole display while the screen is open. Returns why it could not. */
function useBrowserFullscreen(): string | null {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const page = document.documentElement;
    const entering = page.requestFullscreen
      ? page.requestFullscreen()
      : Promise.reject(new Error("Dieser Browser kennt keinen Vollbildmodus."));
    entering.catch((cause: unknown) => {
      // A second request can be refused although an earlier one got through.
      if (!cancelled && !document.fullscreenElement) setProblem(`Kein Vollbild: ${cause instanceof Error ? cause.message : String(cause)}`);
    });
    const entered = () => {
      if (document.fullscreenElement) setProblem(null);
    };
    document.addEventListener("fullscreenchange", entered);
    return () => {
      cancelled = true;
      document.removeEventListener("fullscreenchange", entered);
      document.body.style.overflow = previousOverflow;
      if (document.fullscreenElement) {
        document.exitFullscreen().catch((cause: unknown) => {
          toast.error(`Vollbild konnte nicht beendet werden: ${cause instanceof Error ? cause.message : String(cause)}`);
        });
      }
    };
  }, []);
  return problem;
}

/**
 * The Jam's screen for the room on `/party/[code]`: the same poster as the
 * fullscreen player, plus who wished the song, the next three as a festival
 * line-up, the QR code to join and the reactions guests send.
 */
export default function PartyScreenKiosk({
  party,
  shareUrl,
  canControl,
  onTogglePlayback,
  onNext,
  onReact,
  onClose,
}: {
  party: PartyState;
  shareUrl: string;
  canControl: boolean;
  onTogglePlayback: () => void;
  onNext: () => void;
  onReact: (emoji: string) => void;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const sleeveRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, rootRef, onClose);

  const playerTrack = usePlayerStore(currentTrack);
  const playerEntryId = usePlayerStore((s) => (s.index >= 0 ? s.partyQueueItemIds[s.index] ?? null : null));
  const playerIsPlaying = usePlayerStore((s) => s.isPlaying);
  const error = usePlayerStore((s) => s.error);
  const detached = usePartyStore((s) => s.detached);

  // While this device follows the Jam, show the entry it is actually playing, so
  // lyrics and skyline keep to the audio through every handover. Otherwise show
  // the Jam's current entry without anything that needs this device's clock.
  const following = detached
    ? undefined
    : party.tracks.find((item) => item.id === playerEntryId && String(playerTrack?.id) === String(item.deezer_id));
  const entry: PartyTrack | null = following ?? party.tracks[party.current_index] ?? null;
  const synced = following !== undefined;
  const track = entry ? partyTrackToDisplay(entry) : null;
  const position = entry ? party.tracks.indexOf(entry) : party.current_index;
  const lineUp = party.tracks.slice(position + 1, position + 4);
  const playing = synced && playerIsPlaying;

  const print = usePosterPrint(entry?.cover);
  const idle = useIdleChrome(true);
  const awakeProblem = useScreenAwake(true);
  const fullscreenProblem = useBrowserFullscreen();
  const transitionDisplay = useTrackTransition();
  useLiveTransitionProgress(rootRef, transitionDisplay);
  const transition = synced && transitionDisplay.phase !== "idle" ? transitionDisplay : null;

  // On the body: the page's entry animation leaves a transform behind, which
  // would confine a fixed overlay to the page column.
  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Party-Screen"
      data-party="true"
      data-night={print.night ? "true" : undefined}
      data-idle={idle ? "true" : undefined}
      data-track-transition={transition?.phase}
      style={
        {
          ...print.style,
          ...(transition ? { "--transition-p": (transition.phase === "active" ? transition.progress : 1).toFixed(4) } : {}),
        } as CSSProperties
      }
      className={`${styles.root} ${styles.kiosk} fixed inset-0 z-[110] h-dvh animate-[fadeIn_.28s_var(--ease-out)] motion-reduce:animate-none`}
    >
      <header className={styles.rail}>
        <button data-dialog-autofocus type="button" onClick={onClose} aria-label="Party-Screen schließen" title="Schließen (Esc)" className="action-icon h-11 w-11">
          <CloseIcon width={24} height={24} />
        </button>
        <p className={styles.source}>
          <span>Party-Screen</span>
          <strong>{party.name || party.code}</strong>
        </p>
        <p className={styles.crowd}>
          {party.members.length} {party.members.length === 1 ? "Person" : "Personen"}
          {party.auto_dj ? " · Auto-DJ" : ""}
        </p>
        <div className={styles.tools}>
          <NightToggle print={print} />
        </div>
      </header>

      <div className={styles.stage}>
        {track && <PosterScene print={print} anchorRef={sleeveRef} isPlaying={playing} trackId={track.id} />}

        <div className={`${styles.poster} ${styles.pasteIn}`} key={entry ? entry.id : "invitation"}>
          {track ? (
            <>
              <div className={styles.sleeveColumn}>
                <div ref={sleeveRef} className={styles.sleeve}>
                  <RasterSleeve
                    src={track.cover ? hiResCover(track.cover) : ""}
                    alt={track.album}
                    reacting={playing && print.preferences.enabled && !print.scene}
                  />
                  <JamSticker code={party.code} url={shareUrl} />
                </div>
              </div>
              <PosterStage
                track={track}
                canSeek={false}
                unsynced={
                  synced
                    ? undefined
                    : detached
                      ? "Dieses Gerät spielt andere Musik, der Songtext läuft hier nicht mit"
                      : "Dieses Gerät folgt der Jam gerade nicht, der Songtext läuft hier nicht mit"
                }
              />
            </>
          ) : (
            <>
              <div className={styles.sleeveColumn}>
                <aside className={styles.invite} aria-label={`Jam beitreten mit dem Code ${party.code}`}>
                  <QRCodeSVG value={shareUrl} level="M" bgColor="#ffffff" fgColor="#0b0a0d" />
                  <strong>{party.code}</strong>
                </aside>
              </div>
              <div className={styles.copy}>
                <PosterType
                  key={party.tracks.length ? "queued" : "empty"}
                  words={party.tracks.length ? ["Gleich", "geht’s", "los"] : ["Wünsch", "dir", "was"]}
                  maxRows={3}
                />
                <p className={styles.byline}>Code scannen und Songs in die Jam legen.</p>
              </div>
            </>
          )}
        </div>

        {transition && <PastedPoster display={transition} night={print.night} />}
        <Reactions latest={party.latest_reaction ?? null} />
      </div>

      <section className={`${styles.meta} ${styles.bill}`} aria-label="Programm">
        <div className={styles.name}>
          <h1 className={styles.title}>{track ? track.title : party.name || "Jam"}</h1>
          {track && entry && (
            <>
              <p>{trackArtistLabel(track)}</p>
              <p className={styles.wished}>
                <Avatar src={entry.added_by_avatar_url} name={entry.added_by} size={28} />
                <span>
                  gewünscht von <strong>{entry.added_by}</strong>
                </span>
              </p>
            </>
          )}
        </div>
        {lineUp.length > 0 && (
          <div className={styles.lineUp}>
            <p>Danach</p>
            <ol>
              {lineUp.map((item) => (
                <li key={item.id}>
                  <b>{item.title}</b>
                  <span>
                    {item.artist} · {item.added_by}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
        <Clock />
      </section>

      <footer className={styles.deck}>
        {error && (
          <p role="alert" className={styles.alert}>
            {error}
          </p>
        )}
        {awakeProblem && (
          <p role="status" className={styles.alert}>
            {awakeProblem}
          </p>
        )}
        {fullscreenProblem && (
          <p role="status" className={styles.alert}>
            {fullscreenProblem}
          </p>
        )}
        {detached && (
          <p role="status" className={styles.alert}>
            Wiedergabe von der Jam getrennt.
            <button type="button" onClick={() => usePartyStore.getState().setDetached(false)}>
              Wieder verbinden
            </button>
          </p>
        )}
        {synced && <WaveformScrubber disabled={!canControl} />}
        <div className={`${styles.controls} ${styles.kioskControls}`}>
          {canControl && (
            <>
              <button type="button" onClick={onTogglePlayback} disabled={!entry} aria-label={party.is_playing ? "Pause" : "Abspielen"} className="play-fab h-11 w-11">
                {party.is_playing ? <PauseIcon width={20} height={20} /> : <PlayIcon width={20} height={20} />}
              </button>
              <button type="button" onClick={onNext} disabled={lineUp.length === 0} aria-label="Nächster Titel" className="action-icon h-11 w-11">
                <NextIcon width={20} height={20} />
              </button>
            </>
          )}
          <div className={styles.emojis} role="group" aria-label="Reaktion senden">
            {PARTY_REACTION_EMOJIS.map((emoji) => (
              <button key={emoji} type="button" onClick={() => onReact(emoji)} aria-label={`Reaktion ${emoji} senden`}>
                {emoji}
              </button>
            ))}
          </div>
        </div>
      </footer>
    </div>,
    document.body,
  );
}
