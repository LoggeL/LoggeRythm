"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { usePlayerStore, currentTrack } from "@/store/player";
import { canControlPartyPlayback, usePartyStore } from "@/store/party";
import { useUiModalsStore } from "@/store/uiModals";
import { useCoverColors } from "@/hooks/useCoverColors";
import { useHydratedTrack } from "@/hooks/useHydratedTrack";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useLocalJson } from "@/hooks/useLocalJson";
import { hiResCover } from "@/lib/cover";
import { fullscreenTheme } from "@/lib/fullscreenTheme";
import {
  INITIAL_VISUALIZER_PREFERENCES,
  VISUALIZER_PREFERENCES_KEY,
  validateVisualizerPreferences,
  type VisualizerPreferences,
} from "@/lib/visualizerScenes";
import { useVisualizerScene } from "@/hooks/useVisualizerScene";
import { ChevronDownIcon, CinemaIcon } from "@/components/icons";
import LikeButton from "@/components/LikeButton";
import TrackMenu from "@/components/TrackMenu";
import WaveformScrubber from "@/components/player/WaveformScrubber";
import { DeviceSelectorTrigger } from "@/components/player/DeviceSelector";
import { SleepTimerTrigger } from "@/components/player/SleepTimerControl";
import { AudioEffectsTrigger } from "@/components/player/AudioEffectsControl";
import PictureInPictureButton from "@/components/player/PictureInPictureButton";
import ActiveOutputBanner from "@/components/player/ActiveOutputBanner";
import {
  useLiveTransitionProgress,
  useTrackTransition,
} from "@/components/player/useTrackTransition";
import FullscreenVisualizer, { type VisualizerStatus } from "@/components/FullscreenVisualizer";
import SceneVisualizer from "@/components/SceneVisualizer";
import Stage, { VisualizerControls } from "./Stage";
import QueuePanel from "./QueuePanel";
import SimilarPanel from "./SimilarPanel";
import LyricsPanel from "./LyricsPanel";
import { TrackHeading } from "./TrackMeta";
import { TransportRow, VolumeRow } from "./Controls";
import { useSwipeToClose } from "./useSwipeToClose";
import styles from "./fullscreen.module.css";

/** The content beside (wide) or instead of (narrow) the artwork stage. */
type PanelKey = "lyrics" | "queue" | "similar";
/** `stage` only exists on narrow screens, where one view shows at a time. */
type ViewKey = "stage" | PanelKey;

const PANELS: { key: PanelKey; label: string }[] = [
  { key: "lyrics", label: "Songtext" },
  { key: "queue", label: "Warteschlange" },
  { key: "similar", label: "Ähnliche Titel" },
];
const PANEL_KEYS = PANELS.map((panel) => panel.key);
const CINEMA_IDLE_MS = 3_000;

/** From this width the stage and a panel sit side by side. */
const SPLIT_QUERY = "(min-width: 1024px)";

function subscribeSplit(listener: () => void) {
  const media = window.matchMedia(SPLIT_QUERY);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const splitSnapshot = () => window.matchMedia(SPLIT_QUERY).matches;
const serverSplitSnapshot = () => false;

function validatePanel(value: unknown): PanelKey {
  if (!PANEL_KEYS.includes(value as PanelKey)) {
    throw new Error(`Gespeicherte Vollbild-Ansicht ist ungültig: ${JSON.stringify(value)}. Erwartet: ${PANEL_KEYS.join(", ")}.`);
  }
  return value as PanelKey;
}

/**
 * Fullscreen now-playing view with optional full-bleed Cinema/Ambient
 * Visualizer mode (collapses right panel + auto-hides chrome after 3s idle).
 */
export default function NowPlaying({ onClose, offlineOnly = false }: { onClose: () => void; offlineOnly?: boolean }) {
  const rawTrack = usePlayerStore(currentTrack);
  const track = useHydratedTrack(rawTrack, !offlineOnly);
  const error = usePlayerStore((s) => s.error);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const queueContext = usePlayerStore((s) => s.queueContext);
  // Smart Shuffle suggestion: the header says whose recommendation it is.
  const recommended = queueContext !== null && rawTrack?.recommended_for === queueContext;
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);
  const cinemaMode = useUiModalsStore((s) => s.cinemaMode);
  const toggleCinemaMode = useUiModalsStore((s) => s.toggleCinemaMode);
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

  const palette = useCoverColors(track?.cover);
  const split = useSyncExternalStore(subscribeSplit, splitSnapshot, serverSplitSnapshot);

  const [storedPanel, setStoredPanel] = useLocalJson<PanelKey>("player:fullscreen-panel", "lyrics");
  const panel = validatePanel(storedPanel);
  const [stageOnNarrow, setStageOnNarrow] = useState(true);
  const view: ViewKey = !split && (stageOnNarrow || cinemaMode) ? "stage" : panel;

  const [storedPreferences, setStoredPreferences] = useLocalJson<VisualizerPreferences>(VISUALIZER_PREFERENCES_KEY, INITIAL_VISUALIZER_PREFERENCES);
  const preferences = validateVisualizerPreferences(storedPreferences);
  const [signalStatus, setSignalStatus] = useState<VisualizerStatus>("waiting");
  const sceneChoice = useVisualizerScene({ track, preference: preferences.scene, listening: preferences.enabled && isPlaying });

  // Cinema mode auto-hides header & console after 3s of cursor/key inactivity.
  const cinemaIdle = useUiModalsStore((s) => s.cinemaIdle);
  const idleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!cinemaMode) {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      return;
    }
    const armTimer = () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => {
        useUiModalsStore.getState().setCinemaIdle(true);
      }, CINEMA_IDLE_MS);
    };
    const bump = () => {
      useUiModalsStore.getState().setCinemaIdle(false);
      armTimer();
    };
    armTimer();
    window.addEventListener("pointermove", bump);
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    return () => {
      window.removeEventListener("pointermove", bump);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [cinemaMode]);

  const rootRef = useRef<HTMLDivElement>(null);
  const albumRef = useRef<HTMLDivElement>(null);
  const transitionDisplay = useTrackTransition();
  useLiveTransitionProgress(rootRef, transitionDisplay);
  const swipeHandlers = useSwipeToClose(rootRef, onClose, {
    artworkRef: albumRef,
    onSwipeNext: canControl ? next : undefined,
    onSwipePrev: canControl ? prev : undefined,
  });
  useDialogFocus(!!track, rootRef, onClose);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const tabs: { key: ViewKey; label: string }[] = split ? PANELS : [{ key: "stage", label: "Jetzt läuft" }, ...PANELS];

  const select = (key: ViewKey) => {
    if (key === "stage") {
      setStageOnNarrow(true);
      return;
    }
    setStageOnNarrow(false);
    setStoredPanel(key);
  };

  const moveTab = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const current = tabs.findIndex((item) => item.key === view);
    const nextIdx =
      event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    const key = tabs[nextIdx].key;
    select(key);
    rootRef.current?.querySelector<HTMLButtonElement>(`#now-playing-tab-${key}`)?.focus();
  };

  if (!track) return null;

  const tablist = (
    <div
      data-np-scroll
      role="tablist"
      aria-label="Playeransicht"
      className="no-scrollbar flex flex-shrink-0 gap-6 overflow-x-auto border-b border-white/10 max-lg:-mx-5 max-lg:bg-[#0f0e11]/72 max-lg:px-5 max-lg:backdrop-blur-lg"
    >
      {tabs.map(({ key, label }) => {
        const active = view === key;
        return (
          <button
            key={key}
            type="button"
            role="tab"
            id={`now-playing-tab-${key}`}
            aria-controls="now-playing-panel"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => select(key)}
            onKeyDown={moveTab}
            className={`font-display relative -mb-px min-h-11 whitespace-nowrap border-b-2 pb-2 text-[17px] font-bold tracking-tight transition-colors lg:text-xl ${
              active
                ? "border-[var(--accent-soft)] text-foreground [text-shadow:0_1px_12px_rgb(0_0_0/0.85)]"
                : "border-transparent text-foreground/65 [text-shadow:0_1px_10px_rgb(0_0_0/0.8)] hover:text-foreground/95"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  const panelContent = (
    <>
      {view === "lyrics" && <LyricsPanel track={track} />}
      {view === "queue" && <QueuePanel onClose={onClose} />}
      {view === "similar" && <SimilarPanel seedId={track.id} onClose={onClose} />}
    </>
  );

  const visualizerControls = (
    <VisualizerControls preferences={preferences} choice={sceneChoice} signalStatus={signalStatus} onChange={setStoredPreferences} />
  );
  const stage = (
    <Stage
      track={track}
      albumRef={albumRef}
      preferences={preferences}
      transitionDisplay={transitionDisplay}
      footer={split ? undefined : visualizerControls}
    />
  );
  const showVisualizer = preferences.enabled && (split || view === "stage" || cinemaMode);
  const chromeFadeClass = cinemaMode && cinemaIdle ? "opacity-0 pointer-events-none" : "opacity-100";
  const rootStyle: CSSProperties = {
    ...(fullscreenTheme(palette) as CSSProperties),
    ...(transitionDisplay.phase !== "idle"
      ? ({
          "--transition-p": (
            transitionDisplay.phase === "active" ? transitionDisplay.progress : 1
          ).toFixed(4),
        } as CSSProperties)
      : {}),
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Vollbildplayer"
      data-cinema={cinemaMode ? "true" : undefined}
      data-track-transition={transitionDisplay.phase !== "idle" ? transitionDisplay.phase : undefined}
      data-transition-kind={transitionDisplay.phase !== "idle" ? transitionDisplay.kind : undefined}
      {...swipeHandlers}
      style={rootStyle}
      className={`${styles.scope} fixed inset-0 z-[80] flex h-dvh animate-[sheetUp_.34s_var(--ease-out)] flex-col overflow-hidden bg-backdrop pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] motion-reduce:animate-none lg:animate-[fadeIn_.28s_var(--ease-out)] ${
        cinemaMode && cinemaIdle ? "cursor-none" : ""
      }`}
    >
      {transitionDisplay.phase === "active" ? (
        <>
          {transitionDisplay.outgoing.cover && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={hiResCover(transitionDisplay.outgoing.cover)}
              alt=""
              aria-hidden
              className="np-backdrop-outgoing pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover blur-3xl saturate-150"
            />
          )}
          {transitionDisplay.incoming.cover && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={hiResCover(transitionDisplay.incoming.cover)}
              alt=""
              aria-hidden
              className="np-backdrop-incoming pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover blur-3xl saturate-150"
            />
          )}
        </>
      ) : (
        track.cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={hiResCover(track.cover)} alt="" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-50 blur-3xl saturate-150" />
        )
      )}
      <div aria-hidden className={`${styles.backdrop} pointer-events-none absolute inset-0`} />
      {showVisualizer && (sceneChoice.scene === "aura" ? (
        <FullscreenVisualizer
          isPlaying={isPlaying}
          anchorRef={albumRef}
          palette={palette}
          onStatusChange={setSignalStatus}
          className="pointer-events-none absolute inset-0 block h-full w-full"
        />
      ) : (
        <SceneVisualizer
          scene={sceneChoice.scene}
          isPlaying={isPlaying}
          anchorRef={albumRef}
          palette={palette}
          trackId={track.id}
          onStatusChange={setSignalStatus}
          className="pointer-events-none absolute inset-0 block h-full w-full"
        />
      ))}

      {/* Top chrome: drag handle (touch) + header bar on a frosted dark-ink scrim */}
      <div className={`${styles.header} relative flex-shrink-0 transition-opacity duration-500 motion-reduce:transition-none ${chromeFadeClass}`}>
        <div aria-hidden className="mx-auto mt-2 h-1 w-9 rounded-full bg-white/35 lg:hidden" />

        <header className="flex h-14 items-center gap-2 px-3 lg:h-16 lg:gap-3 lg:px-6">
          <button data-dialog-autofocus type="button" onClick={onClose} aria-label="Schließen" title="Schließen (Esc)" className="action-icon h-11 w-11 text-foreground">
            <ChevronDownIcon width={26} height={26} />
          </button>
          <p className="flex min-w-0 flex-1 items-baseline gap-2.5 max-lg:flex-col max-lg:items-center max-lg:gap-0 max-lg:text-center">
            <span className={`label-mono flex-shrink-0 ${recommended ? "text-accent-soft" : ""}`}>
              {!queueContext ? "Jetzt läuft" : recommended ? "Empfehlung für" : "Wiedergabe aus"}
            </span>
            {queueContext && (
              <span className="max-w-full truncate text-sm font-semibold text-foreground [text-shadow:0_1px_10px_rgb(0_0_0/0.85)]">
                {queueContext}
              </span>
            )}
          </p>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={toggleCinemaMode}
              aria-pressed={cinemaMode}
              aria-label={cinemaMode ? "Kino-Modus beenden" : "Kino-Modus (Vollbild-Visualizer)"}
              title={cinemaMode ? "Kino-Modus beenden (C)" : "Kino-Modus (C)"}
              className={`action-icon h-10 w-10 ${cinemaMode ? "text-accent" : "text-foreground/85"}`}
            >
              <CinemaIcon width={18} height={18} />
            </button>
            <div className="flex items-center gap-0.5 lg:hidden">
              <SleepTimerTrigger compact />
              <AudioEffectsTrigger compact />
              <DeviceSelectorTrigger forceVisible compact />
            </div>
          </div>
        </header>
      </div>

      {error && (
        <p role="alert" className="error-panel relative mx-5 mb-3 max-h-28 flex-shrink-0 overflow-y-auto bg-[#1a1114]/88 shadow-[0_12px_30px_rgb(0_0_0/0.5)] backdrop-blur-md lg:mx-10">
          {error}
        </p>
      )}

      {split ? (
        cinemaMode ? (
          <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-10 pb-3 xl:px-14">
            <div className="flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-5">
              {stage}
              <div className={`flex-shrink-0 transition-opacity duration-500 ${cinemaIdle ? "opacity-85" : "opacity-100"}`}>
                <TrackHeading track={track} onNavigate={onClose} variant="display" transitionDisplay={transitionDisplay} />
              </div>
            </div>
          </div>
        ) : (
          <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-10 px-10 pb-3 xl:gap-16 xl:px-14">
            <div className="flex min-h-0 flex-col gap-5">
              {stage}
              <div className="flex-shrink-0">
                <TrackHeading track={track} onNavigate={onClose} variant="display" transitionDisplay={transitionDisplay} />
              </div>
            </div>
            <div className={`${styles.panelSurface} flex min-h-0 flex-col rounded-[var(--radius-panel)] px-6 pt-3.5 pb-2 xl:px-7`}>
              {tablist}
              <div role="tabpanel" id="now-playing-panel" aria-labelledby={`now-playing-tab-${view}`} className="flex min-h-0 flex-1 flex-col pt-3">
                {panelContent}
              </div>
            </div>
          </div>
        )
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col px-5">
          {!cinemaMode && tablist}
          <div
            role="tabpanel"
            id="now-playing-panel"
            aria-labelledby={`now-playing-tab-${view}`}
            className={`flex min-h-0 flex-1 flex-col ${
              view === "stage" || cinemaMode
                ? "pt-3"
                : `${styles.panelSurface} mt-3 mb-2 rounded-[var(--radius-panel)] px-4 pt-3 pb-2`
            }`}
          >
            {view === "stage" || cinemaMode ? stage : panelContent}
          </div>
        </div>
      )}

      {/* Console: active output strip, seek across the full width, transport centred beneath it. */}
      <div className={`transition-opacity duration-500 motion-reduce:transition-none ${chromeFadeClass}`}>
        <ActiveOutputBanner onNavigate={onClose} />
        <div className={`${styles.console} like-celebration-surface relative flex-shrink-0 px-5 pb-4 pt-3 lg:px-10 lg:pb-6 lg:pt-4 xl:px-14`}>
          {!split && (
            <div className="mb-3">
              <TrackHeading
                track={track}
                onNavigate={onClose}
                variant="row"
                thumbnail={view !== "stage" && !cinemaMode}
                transitionDisplay={transitionDisplay}
              />
            </div>
          )}
          <WaveformScrubber />
          {split ? (
            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-6">
              <div className="flex min-w-0 items-center gap-1">
                <LikeButton key={track.id} track={track} />
                <TrackMenu track={track} />
                {visualizerControls}
              </div>
              <TransportRow />
              <div className="flex items-center justify-end gap-1.5">
                <AudioEffectsTrigger />
                <SleepTimerTrigger />
                <PictureInPictureButton />
                <DeviceSelectorTrigger forceVisible />
                <VolumeRow />
              </div>
            </div>
          ) : (
            <TransportRow className="mt-1" />
          )}
        </div>
      </div>
    </div>
  );
}
