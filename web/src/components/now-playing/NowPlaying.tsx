"use client";

import { useEffect, useState, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { usePlayerStore, currentTrack } from "@/store/player";
import { canControlPartyPlayback, usePartyStore } from "@/store/party";
import { useUiModalsStore } from "@/store/uiModals";
import { useHydratedTrack } from "@/hooks/useHydratedTrack";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { hiResCover } from "@/lib/cover";
import { trackArtistLabel } from "@/lib/trackArtists";
import { ChevronDownIcon, ChevronRightIcon, CinemaIcon } from "@/components/icons";
import LikeButton from "@/components/LikeButton";
import TrackMenu from "@/components/TrackMenu";
import TrackTitle from "@/components/TrackTitle";
import ArtistLinks from "@/components/ArtistLinks";
import Cover from "@/components/ui/Cover";
import WaveformScrubber from "@/components/player/WaveformScrubber";
import { DeviceSelectorTrigger } from "@/components/player/DeviceSelector";
import { SleepTimerTrigger } from "@/components/player/SleepTimerControl";
import { AudioEffectsTrigger } from "@/components/player/AudioEffectsControl";
import PictureInPictureButton from "@/components/player/PictureInPictureButton";
import ActiveOutputBanner from "@/components/player/ActiveOutputBanner";
import { useLiveTransitionProgress, useTrackTransition } from "@/components/player/useTrackTransition";
import type { VisualizerStatus } from "@/components/FullscreenVisualizer";
import RasterSleeve from "./RasterSleeve";
import PosterStage from "./PosterStage";
import PastedPoster from "./PastedPoster";
import VisualizerControls from "./VisualizerControls";
import { Clock, JamSticker, Reactions, useAddedBy, useIdleChrome, useJamLink, useScreenAwake } from "./partyScreen";
import { NightToggle, PosterScene, usePosterPrint } from "./posterPrint";
import QueuePanel from "./QueuePanel";
import SimilarPanel from "./SimilarPanel";
import LyricsPanel from "./LyricsPanel";
import { TransportRow, VolumeRow } from "./Controls";
import { useSwipeToClose } from "./useSwipeToClose";
import styles from "./fullscreen.module.css";

/** The poster itself, or one of the sheets laid over it. */
type ViewKey = "poster" | "lyrics" | "queue" | "similar";

const VIEWS: { key: ViewKey; label: string }[] = [
  { key: "poster", label: "Plakat" },
  { key: "lyrics", label: "Text" },
  { key: "queue", label: "Folgt" },
  { key: "similar", label: "Ähnlich" },
];
/**
 * Fullscreen now-playing view: the song as a living gig poster. Two inks from
 * the cover, the sung line as giant type, the sleeve printed in dots that the
 * bass ripples through, and the waveform as the skyline along the bottom. Party
 * mode makes it a screen for a room.
 */
export default function NowPlaying({ onClose, offlineOnly = false }: { onClose: () => void; offlineOnly?: boolean }) {
  const rawTrack = usePlayerStore(currentTrack);
  const track = useHydratedTrack(rawTrack, !offlineOnly);
  const error = usePlayerStore((s) => s.error);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const queueContext = usePlayerStore((s) => s.queueContext);
  const station = usePlayerStore((s) => s.radioActive ? s.radioStation : null);
  // Smart Shuffle suggestion: the header says whose recommendation it is.
  const recommended = queueContext !== null && rawTrack?.recommended_for === queueContext;
  const upNext = usePlayerStore((s) => s.queue[s.index + 1] ?? (s.repeat === "all" && s.queue.length > 1 ? s.queue[0] : null));
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);
  const partyMode = useUiModalsStore((s) => s.cinemaMode);
  const togglePartyMode = useUiModalsStore((s) => s.toggleCinemaMode);
  const partyActive = usePartyStore((s) => s.active);
  const partyDetached = usePartyStore((s) => s.detached);
  const partyIsHost = usePartyStore((s) => s.isHost);
  const partyGuestsCanControl = usePartyStore((s) => s.guestsCanControl);
  const canControl = canControlPartyPlayback({
    active: partyActive,
    detached: partyDetached,
    isHost: partyIsHost,
    guestsCanControl: partyGuestsCanControl,
  });
  const addedBy = useAddedBy(track ? String(track.id) : "");

  const jam = useJamLink();
  const latestReaction = usePartyStore((s) => (s.active ? s.party?.latest_reaction ?? null : null));

  const [view, setView] = useState<ViewKey>("poster");
  const views = offlineOnly ? VIEWS.filter((item) => item.key !== "similar") : VIEWS;
  const [signalStatus, setSignalStatus] = useState<VisualizerStatus>("waiting");
  const print = usePosterPrint(track?.cover);
  const { preferences, scene, night } = print;

  const idle = useIdleChrome(partyMode);
  const awakeProblem = useScreenAwake(partyMode);

  const rootRef = useRef<HTMLDivElement>(null);
  const sleeveRef = useRef<HTMLDivElement>(null);
  const transitionDisplay = useTrackTransition();
  useLiveTransitionProgress(rootRef, transitionDisplay);
  const swipeHandlers = useSwipeToClose(rootRef, onClose, {
    artworkRef: sleeveRef,
    onSwipeNext: canControl ? next : undefined,
    onSwipePrev: canControl ? prev : undefined,
  });
  // Escape first takes the sheet off the poster, then closes the player.
  useDialogFocus(!!track, rootRef, view === "poster" ? onClose : () => setView("poster"));

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const moveTab = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const current = views.findIndex((item) => item.key === view);
    const target =
      event.key === "Home" ? 0 : event.key === "End" ? views.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + views.length) % views.length;
    const key = views[target].key;
    setView(key);
    rootRef.current?.querySelector<HTMLButtonElement>(`#now-playing-tab-${key}`)?.focus();
  };

  if (!track) return null;

  const rootStyle = {
    ...print.style,
    ...(transitionDisplay.phase !== "idle"
      ? { "--transition-p": (transitionDisplay.phase === "active" ? transitionDisplay.progress : 1).toFixed(4) }
      : {}),
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Vollbildplayer"
      data-player-hotkeys
      data-night={night ? "true" : undefined}
      data-party={partyMode ? "true" : undefined}
      data-idle={idle ? "true" : undefined}
      data-track-transition={transitionDisplay.phase !== "idle" ? transitionDisplay.phase : undefined}
      data-transition-kind={transitionDisplay.phase !== "idle" ? transitionDisplay.kind : undefined}
      {...swipeHandlers}
      style={rootStyle}
      className={`${styles.root} fixed inset-0 z-[80] h-dvh animate-[sheetUp_.34s_var(--ease-out)] motion-reduce:animate-none lg:animate-[fadeIn_.28s_var(--ease-out)]`}
    >
      <header className={styles.rail}>
        <button data-dialog-autofocus type="button" onClick={onClose} aria-label="Schließen" title="Schließen (Esc)" className="action-icon h-11 w-11">
          <ChevronDownIcon width={26} height={26} />
        </button>
        {station && queueContext && !offlineOnly ? (
          <Link
            href={station}
            onClick={onClose}
            className={`${styles.source} ${styles.stationLink}`}
            data-context="true"
            aria-label={`Zum Radio: ${queueContext}`}
          >
            <span>{recommended ? "Empfehlung für" : "Wiedergabe aus"}</span>
            <strong>{queueContext}</strong>
            <ChevronRightIcon width={16} height={16} aria-hidden="true" />
          </Link>
        ) : (
          <p className={styles.source} data-context={queueContext ? "true" : undefined}>
            <span>{!queueContext ? "Jetzt läuft" : recommended ? "Empfehlung für" : "Wiedergabe aus"}</span>
            {queueContext && <strong>{queueContext}</strong>}
          </p>
        )}
        <div role="tablist" aria-label="Playeransicht" data-np-scroll className={`${styles.tabs} no-scrollbar`}>
          {views.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`now-playing-tab-${key}`}
              aria-controls="now-playing-panel"
              aria-selected={view === key}
              tabIndex={view === key ? 0 : -1}
              onClick={() => setView(key)}
              onKeyDown={moveTab}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={styles.tools}>
          <NightToggle print={print} />
          <button
            type="button"
            onClick={togglePartyMode}
            aria-pressed={partyMode}
            aria-label={partyMode ? "Party-Modus beenden" : "Party-Modus (für TV und Monitor)"}
            title={partyMode ? "Party-Modus beenden (C)" : "Party-Modus (C)"}
            className="action-icon h-10 w-10"
          >
            <CinemaIcon width={18} height={18} />
          </button>
          <div className="flex items-center lg:hidden">
            <SleepTimerTrigger compact />
            <AudioEffectsTrigger compact />
            {!offlineOnly && <DeviceSelectorTrigger forceVisible compact />}
          </div>
        </div>
      </header>

      <div className={styles.stage}>
        <PosterScene print={print} anchorRef={sleeveRef} isPlaying={isPlaying} trackId={track.id} onStatusChange={setSignalStatus} />

        {/* A sheet takes the poster's place: nothing is printed twice or cut in half. */}
        <div
          className={`${styles.poster} ${styles.pasteIn}`}
          key={String(track.id)}
          data-covered={view !== "poster" ? "true" : undefined}
          inert={view !== "poster"}
        >
          <div className={styles.sleeveColumn} data-np-swipe-track>
            <div ref={sleeveRef} className={styles.sleeve}>
              <RasterSleeve src={offlineOnly ? track.cover : hiResCover(track.cover)} alt={track.album} reacting={preferences.enabled && !scene && isPlaying} />
              {jam && <JamSticker {...jam} />}
            </div>
          </div>
          <PosterStage track={track} canSeek={canControl} />
        </div>

        <PastedPoster display={transitionDisplay} night={night} />
        <Reactions latest={latestReaction} />

        <div
          id="now-playing-panel"
          role="tabpanel"
          aria-labelledby={`now-playing-tab-${view}`}
          hidden={view === "poster"}
          data-view={view}
          className={styles.sheet}
        >
          {view === "lyrics" && <LyricsPanel track={track} />}
          {view === "queue" && <QueuePanel onClose={onClose} offlineOnly={offlineOnly} />}
          {view === "similar" && <SimilarPanel seedId={track.id} onClose={onClose} />}
        </div>
      </div>

      <section className={`${styles.meta} like-celebration-surface`} aria-label="Laufender Titel">
        {!offlineOnly && <LikeButton key={track.id} track={track} />}
        <div className={styles.name}>
          <TrackTitle linked={!offlineOnly} track={track} onNavigate={onClose} className={styles.title} />
          <p>
            <ArtistLinks linked={!offlineOnly} track={track} onNavigate={onClose} linkClassName="hover:underline" />
            {addedBy && <span> · gewünscht von {addedBy}</span>}
          </p>
        </div>
        {!offlineOnly && <TrackMenu track={track} />}
        {upNext && (
          <button type="button" className={styles.upNext} onClick={next} disabled={!canControl} title={canControl ? "Jetzt abspielen" : undefined}>
            <Cover src={upNext.cover} className={styles.upNextCover} eager />
            <span>
              <small>Danach</small>
              <b>{upNext.title}</b>
              <i>{trackArtistLabel(upNext)}</i>
            </span>
          </button>
        )}
        {partyMode && <Clock />}
      </section>

      <footer className={styles.deck}>
        {error && (
          <p role="alert" data-player-error className={styles.alert}>
            {error}
          </p>
        )}
        {awakeProblem && (
          <p role="status" className={styles.alert}>
            {awakeProblem}
          </p>
        )}
        <div className={styles.dark}>
          <ActiveOutputBanner onNavigate={onClose} />
        </div>
        <WaveformScrubber />
        <div className={styles.controls}>
          <div className={styles.side}>
            <VisualizerControls preferences={preferences} signalStatus={signalStatus} onChange={print.setPreferences} />
          </div>
          <TransportRow />
          <div className={styles.side}>
            <AudioEffectsTrigger />
            <SleepTimerTrigger />
            <PictureInPictureButton />
            {!offlineOnly && <DeviceSelectorTrigger forceVisible />}
            <VolumeRow />
          </div>
        </div>
      </footer>
    </div>
  );
}
