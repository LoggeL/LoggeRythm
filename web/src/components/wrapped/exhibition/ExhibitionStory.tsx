"use client";

/**
 * Die Ausstellung — the story stage. A 9:16 frame hangs in a dimmed gallery; each
 * exhibit draws itself on the beat, the plays of the year condense between chapters as
 * a particle field, and the text reveals on the same clock. Keyboard: ←/→, Space,
 * Esc. Pointer: left third back, right two-thirds forward, hold to pause (hold during
 * the Vernissage draw develops it at ×4).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { StageClock } from "@/lib/exhibition/clock";
import { dimHex, rgba } from "@/lib/exhibition/color";
import type { ExhibitId } from "@/lib/exhibition/contract";
import { fitStage, FORMAT_SIZE } from "@/lib/exhibition/grid";
import type { TextRun } from "@/lib/exhibition/layout";
import { computeTargets, particleStateFor } from "@/lib/exhibition/particles";
import { finissageActionsRect, finissageSigRect } from "@/lib/exhibition/painters/finissage";
import type { Hit } from "@/lib/exhibition/painters";
import { canvasToPng, compose, drawWall, layoutFor, posterFileName, renderPosterCanvas, type Composition } from "@/lib/exhibition/poster";
import { defaultOptions, type Focus, type Scene, type StageKey } from "@/lib/exhibition/scene";
import { t } from "@/lib/exhibition/strings";
import {
  beatMs,
  buildSequence,
  DRAW_MS,
  dwellMs,
  EASE_CSS,
  MOTION,
  sequenceIndexOf,
  VERNISSAGE_LEAD_MS,
  win,
  type StageItem,
} from "@/lib/exhibition/timeline";
import ExhibitCanvas from "./ExhibitCanvas";
import GuessBoard, { type GuessResult } from "./GuessBoard";
import ParticleField from "./ParticleField";
import TextLayer from "./TextLayer";
import { canShareFiles, downloadBlob, errorMessage, shareFiles } from "./share";

const [FW, FH] = FORMAT_SIZE.story;
const HOVER_KEYS: ReadonlySet<StageKey> = new Set(["vernissage"]);
const SCRUB_KEYS: ReadonlySet<StageKey> = new Set(["bohrkern", "jahresuhr"]);
const TAP_KEYS: ReadonlySet<StageKey> = new Set(["pigment", "webteppich", "fluss", "sternbild", "salon", "selbstportraet"]);
const TAP_MAX_MS = 200;
const TAP_MAX_MOVE = 10;
const HOLD_MS = 200;
const STEP_TRANSITION_MS = 600;

interface Guess {
  result: GuessResult;
  track: number | null;
}

interface Layer {
  uid: number;
  index: number;
  item: StageItem;
  key: StageKey;
  clock: StageClock;
  comp: Composition;
  runs: TextRun[];
  leaving: boolean;
}

export interface ExhibitionStoryProps {
  scene: Scene;
  startExhibit: ExhibitId | null;
  reducedMotion: boolean;
  onClose: () => void;
  onOpenStudio: (id: ExhibitId) => void;
  onOpenRundgang: () => void;
}

function keyOf(item: StageItem): StageKey {
  return item.kind === "hall" ? item.hall : item.id;
}

let uidCounter = 0;

function makeLayer(scene: Scene, sequence: StageItem[], index: number, startDelayMs: number, reduced: boolean, guess: Guess): Layer {
  const item = sequence[index];
  if (!item) throw new Error(`Hörjahr: Station ${index} gibt es im Rundgang nicht.`);
  const key = keyOf(item);
  const opts = defaultOptions(scene.data, {
    mode: "story",
    step: item.kind === "exhibit" ? item.step : 0,
    guessResult: key === "ohrwurm" ? guess.result : "none",
    guessedTrack: key === "ohrwurm" ? guess.track : null,
  });
  const comp = compose(scene, key, "story", FW, opts);
  const runs = comp.copy.canvasText ? [] : layoutFor(comp).runs;
  const clock = new StageClock({
    startDelayMs: reduced ? 0 : startDelayMs,
    leadMs: key === "vernissage" && !reduced ? VERNISSAGE_LEAD_MS : 0,
    drawMs: DRAW_MS[key],
    instant: reduced,
  });
  uidCounter += 1;
  return { uid: uidCounter, index, item, key, clock, comp, runs, leaving: false };
}

/** Opacity choreography of one layer: fade in as its draw begins, dissolve out when it leaves. */
function LayerFade({ layer, reduced, children, className }: { layer: Layer; reduced: boolean; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { leaving, clock } = layer;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const anim = leaving
      ? el.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: reduced ? MOTION.reducedCrossfadeMs : MOTION.particleDissolveMs,
          easing: EASE_CSS.dissolve,
          fill: "forwards",
        })
      : el.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: reduced ? MOTION.reducedCrossfadeMs : 500,
          delay: reduced ? 0 : Math.max(0, clock.spec.startDelayMs - 450),
          easing: EASE_CSS.settle,
          fill: "both",
        });
    return () => anim.cancel();
  }, [leaving, reduced, clock]);
  return (
    <div ref={ref} className={className ?? "absolute inset-0"}>
      {children}
    </div>
  );
}

function Scaled({ scale, children, interactive = false }: { scale: number; children: ReactNode; interactive?: boolean }) {
  const style: CSSProperties = {
    position: "absolute",
    left: 0,
    top: 0,
    width: FW,
    height: FH,
    transform: `scale(${scale})`,
    transformOrigin: "0 0",
    pointerEvents: interactive ? undefined : "none",
  };
  return <div style={style}>{children}</div>;
}

export default function ExhibitionStory({ scene, startExhibit, reducedMotion, onClose, onOpenStudio, onOpenRundgang }: ExhibitionStoryProps) {
  const { data } = scene;
  const sequence = useMemo(() => buildSequence(data), [data]);
  const exhibitsInWalk = useMemo(() => [...new Set(sequence.flatMap((i) => (i.kind === "exhibit" ? [i.id] : [])))], [sequence]);
  const beat = beatMs(data.tempo_clock.bpm);
  const reduced = reducedMotion;
  const colors = scene.data.palette.walls[data.palette.default_wall];

  const [layers, setLayers] = useState<Layer[]>(() => {
    const index = startExhibit ? sequenceIndexOf(sequence, startExhibit) : 0;
    return [makeLayer(scene, sequence, index, 0, reduced, { result: "none", track: null })];
  });
  const [focus, setFocus] = useState<Focus | null>(null);
  const [hit, setHit] = useState<Hit | null>(null);
  const [userPaused, setUserPaused] = useState(false);
  const [particleNote, setParticleNote] = useState<string | null>(null);
  const [actionsShown, setActionsShown] = useState(false);
  const [status, setStatus] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [view, setView] = useState({ w: 0, h: 0 });

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const layersRef = useRef(layers);
  const guessRef = useRef<Guess>({ result: "none", track: null });
  const pauseSources = useRef(new Set<string>());
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const pointerRef = useRef<{ id: number; x: number; y: number; t: number; hold: boolean; scrub: boolean; timer: number | null } | null>(null);

  const active = layers.find((l) => !l.leaving) ?? layers[layers.length - 1];
  const particlesOn = particleNote === null && !reduced;

  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);

  // ------------------------------------------------------------ pause model --
  const activeLayer = useCallback(() => {
    const current = layersRef.current.find((l) => !l.leaving);
    if (!current) throw new Error("Hörjahr: Die Bühne hat kein aktives Exponat.");
    return current;
  }, []);

  const applyPause = useCallback(() => {
    const clock = activeLayer().clock;
    if (pauseSources.current.size > 0) clock.pause();
    else clock.resume();
  }, [activeLayer]);

  const setPause = useCallback(
    (source: string, on: boolean) => {
      if (on) pauseSources.current.add(source);
      else pauseSources.current.delete(source);
      applyPause();
    },
    [applyPause],
  );

  // ------------------------------------------------------------- navigation --
  const goTo = useCallback(
    (index: number, transitionMs: number = MOTION.chapterTransitionMs) => {
      const current = layersRef.current.find((l) => !l.leaving);
      if (!current || index === current.index || index < 0 || index >= sequence.length) return;
      for (const source of ["user", "focus", "hold"]) pauseSources.current.delete(source);
      current.clock.pause();
      const next = makeLayer(scene, sequence, index, transitionMs, reduced, guessRef.current);
      const kept = layersRef.current.filter((l) => !l.leaving).map((l) => ({ ...l, leaving: true }));
      const updated = [...kept, next];
      layersRef.current = updated;
      setLayers(updated);
      setFocus(null);
      setHit(null);
      setUserPaused(false);
      setActionsShown(false);
      setStatus(null);
      if (pauseSources.current.size > 0) next.clock.pause();
      const uids = new Set(kept.map((l) => l.uid));
      window.setTimeout(() => {
        const remaining = layersRef.current.filter((l) => !uids.has(l.uid));
        layersRef.current = remaining;
        setLayers(remaining);
      }, (reduced ? MOTION.reducedCrossfadeMs : MOTION.dissolveMs) + 60);
    },
    [scene, sequence, reduced],
  );

  const next = useCallback(() => {
    const current = activeLayer();
    if (current.item.kind === "exhibit" && current.item.guessBoard) {
      guessRef.current = { result: "none", track: null };
    }
    const target = current.index + 1;
    if (target >= sequence.length) return;
    const sameExhibit = current.item.kind === "exhibit" && sequence[target].kind === "exhibit" && keyOf(sequence[target]) === current.key;
    goTo(target, sameExhibit ? STEP_TRANSITION_MS : MOTION.chapterTransitionMs);
  }, [activeLayer, goTo, sequence]);

  const prev = useCallback(() => {
    const current = activeLayer();
    let target = current.index - 1;
    while (target > 0 && sequence[target].kind === "hall") target -= 1;
    if (target < 0) return;
    if (sequence[target].kind === "hall") target += 1;
    if (target === current.index) return;
    const item = sequence[target];
    if (item.kind === "exhibit" && item.guessBoard) guessRef.current = { result: "none", track: null };
    const sameExhibit = current.item.kind === "exhibit" && item.kind === "exhibit" && item.id === current.key;
    goTo(target, sameExhibit ? STEP_TRANSITION_MS : MOTION.chapterTransitionMs);
  }, [activeLayer, goTo, sequence]);

  const restart = useCallback(() => {
    guessRef.current = { result: "none", track: null };
    goTo(0);
  }, [goTo]);

  // The guess opens Die Fünf: it is only stored here, the countdown #n…#2 follows and the
  // Ohrwurm reveals #1 with the result.
  const onGuess = useCallback(
    (result: GuessResult, track: number | null) => {
      const current = activeLayer();
      if (current.item.kind !== "exhibit" || !current.item.guessBoard) {
        throw new Error(`Hörjahr: Tipp außerhalb des Rateboards (Schritt ${current.index}).`);
      }
      guessRef.current = { result, track };
      goTo(current.index + 1, STEP_TRANSITION_MS);
    },
    [activeLayer, goTo],
  );

  const nextRef = useRef(next);
  useEffect(() => {
    nextRef.current = next;
  }, [next]);

  // --------------------------------------------- viewport, scroll lock, keys --
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setView({ w: root.clientWidth, h: root.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Everything behind the modal stage is inert (focus and screen readers stay inside).
    const inerted = Array.from(document.body.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== root && !el.inert,
    );
    for (const el of inerted) el.inert = true;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.focus({ preventScroll: true });
    return () => {
      ro.disconnect();
      document.body.style.overflow = previousOverflow;
      for (const el of inerted) el.inert = false;
      previouslyFocused?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onVisibility = () => setPause("hidden", document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [setPause]);

  const toggleUserPause = useCallback(() => {
    const on = !pauseSources.current.has("user");
    setPause("user", on);
    setUserPaused(on);
  }, [setPause]);

  const clearFocus = useCallback(() => {
    setFocus(null);
    setHit(null);
    setPause("focus", false);
  }, [setPause]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        next();
        break;
      case "ArrowLeft":
        event.preventDefault();
        prev();
        break;
      case " ":
      case "Spacebar": {
        const target = event.target as HTMLElement;
        if (target.tagName === "BUTTON" && target !== rootRef.current) return;
        event.preventDefault();
        toggleUserPause();
        break;
      }
      case "Escape":
        event.preventDefault();
        if (focus) clearFocus();
        else onClose();
        break;
    }
  };

  // Keys work wherever focus is (it may sit on a button that just unmounted).
  // Capture phase: the app-wide player shortcuts (usePlayerShortcuts) listen on
  // window in the bubble phase and would otherwise take Space/←/→ for
  // play/pause and seek. Handling here first and calling preventDefault makes
  // the player skip the event.
  const keyRef = useRef(onKeyDown);
  useEffect(() => {
    keyRef.current = onKeyDown;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyRef.current(event);
    window.addEventListener("keydown", listener, { capture: true });
    return () => window.removeEventListener("keydown", listener, { capture: true });
  }, []);

  // -------------------------------------------- progress bars + auto-advance --
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const current = layersRef.current.find((l) => !l.leaving);
      if (current) {
        const { clock, item, key } = current;
        const dwell = dwellMs(key, data.tempo_clock.bpm, {
          guessBoard: item.kind === "exhibit" && item.guessBoard,
          reducedMotion: reduced,
        });
        const exhibitIdx = item.kind === "exhibit" ? exhibitsInWalk.indexOf(item.id) : -1;
        const nextExhibitIdx = item.kind === "hall" ? exhibitsInWalk.indexOf(keyOf(sequence[current.index + 1]) as ExhibitId) : -1;
        let fraction = 0;
        if (item.kind === "exhibit") {
          const within = dwell !== null ? Math.min(1, clock.itemElapsed() / dwell) : clock.progress();
          fraction = (item.step + within) / item.steps;
        }
        barRefs.current.forEach((bar, i) => {
          if (!bar) return;
          const fill = item.kind === "exhibit" ? (i < exhibitIdx ? 1 : i === exhibitIdx ? fraction : 0) : i < nextExhibitIdx ? 1 : 0;
          bar.style.transform = `scaleX(${fill.toFixed(4)})`;
        });
        if (key === "finissage" && clock.progress() >= 0.85) setActionsShown(true);
        if (dwell !== null && !clock.isPaused() && clock.itemElapsed() >= dwell) nextRef.current();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [data, reduced, exhibitsInWalk, sequence]);

  // ----------------------------------------------------------------- stage --
  const stage = fitStage(view.w, view.h);
  const scale = stage.w / FW;

  const toFrame = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) throw new Error("Hörjahr: Bühne nicht gemessen.");
    return { x: ((clientX - rect.left) / rect.width) * FW, y: ((clientY - rect.top) / rect.height) * FH };
  };

  const hitAt = (clientX: number, clientY: number): Hit | null => {
    const current = activeLayer();
    const painter = current.comp.painter;
    if (!painter.hit || current.clock.progress() < 1) return null;
    const { x, y } = toFrame(clientX, clientY);
    return painter.hit(current.comp.env, x, y);
  };

  const showHit = (h: Hit | null) => {
    setHit(h);
    setFocus(h ? { key: h.key, x: h.x, y: h.y } : null);
  };

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    const current = activeLayer();
    const scrub = SCRUB_KEYS.has(current.key) ? hitAt(event.clientX, event.clientY) : null;
    const state = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), hold: false, scrub: scrub !== null, timer: null as number | null };
    if (scrub) {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      showHit(scrub);
      setPause("focus", true);
    } else {
      state.timer = window.setTimeout(() => {
        const p = pointerRef.current;
        if (!p || p.id !== state.id) return;
        p.hold = true;
        const layer = activeLayer();
        if (layer.key === "vernissage" && layer.clock.progress() < 1) layer.clock.setRate(4);
        else setPause("hold", true);
      }, HOLD_MS);
    }
    pointerRef.current = state;
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const p = pointerRef.current;
    if (p && p.id === event.pointerId) {
      if (p.scrub) {
        const h = hitAt(event.clientX, event.clientY);
        if (h) showHit(h);
      } else if (Math.hypot(event.clientX - p.x, event.clientY - p.y) > TAP_MAX_MOVE && p.timer !== null && !p.hold) {
        window.clearTimeout(p.timer);
        p.timer = null;
      }
      return;
    }
    if (event.pointerType === "mouse" && HOVER_KEYS.has(activeLayer().key)) {
      const h = hitAt(event.clientX, event.clientY);
      if ((h?.key ?? null) !== (hit?.key ?? null)) showHit(h);
    }
  };

  const endHold = () => {
    const layer = activeLayer();
    if (layer.clock.playbackRate() !== 1) layer.clock.setRate(1);
    setPause("hold", false);
  };

  const onPointerUp = (event: React.PointerEvent) => {
    const p = pointerRef.current;
    pointerRef.current = null;
    if (!p || p.id !== event.pointerId) return;
    if (p.timer !== null) window.clearTimeout(p.timer);
    if (p.scrub) return;
    if (p.hold) {
      endHold();
      return;
    }
    const moved = Math.hypot(event.clientX - p.x, event.clientY - p.y);
    if (moved > TAP_MAX_MOVE || performance.now() - p.t > TAP_MAX_MS * 2) return;
    const current = activeLayer();
    if (TAP_KEYS.has(current.key)) {
      const h = hitAt(event.clientX, event.clientY);
      if (h) {
        if (focus && focus.key === h.key) clearFocus();
        else {
          showHit(h);
          setPause("focus", true);
        }
        return;
      }
    }
    if (focus && !HOVER_KEYS.has(current.key)) {
      clearFocus();
      return;
    }
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) throw new Error("Hörjahr: Bühne nicht gemessen.");
    if (event.clientX - rect.left < rect.width / 3) prev();
    else next();
  };

  const onPointerCancel = () => {
    const p = pointerRef.current;
    pointerRef.current = null;
    if (!p) return;
    if (p.timer !== null) window.clearTimeout(p.timer);
    if (p.hold) endHold();
  };

  // -------------------------------------------------------------- particles --
  const particleState = reduced ? "dust" : particleStateFor(active.key);
  const particleTargetKey = particleState === "spiral" ? `spiral:${active.key}` : particleState;
  const targetEnv = active.comp.env;
  // Targets depend only on the state (and, for the spiral, on which exhibit hosts it).
  const targets = useMemo(
    () => computeTargets(particleState, targetEnv, particleState === "spiral" && active.key === "finissage" ? finissageSigRect(targetEnv) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute per state, not per layer object
    [particleTargetKey, scene],
  );
  const n = data.vernissage.point_count;
  const activeClock = active.clock;
  const activeKey = active.key;
  const visibleCount = useCallback(() => {
    if (activeKey !== "vernissage" || reduced) return n;
    return Math.floor(n * win(activeClock.progress(), 0, 0.7));
  }, [activeKey, activeClock, n, reduced]);
  const particlesPaused = useCallback(() => activeClock.isPaused(), [activeClock]);
  const onParticlesUnavailable = useCallback((message: string) => setParticleNote(message), []);

  // ----------------------------------------------------------------- share --
  const shareSignatur = async () => {
    setStatus({ kind: "info", text: "Signatur wird vorbereitet …" });
    try {
      const opts = defaultOptions(data, { mode: "poster" });
      const blob = await canvasToPng(renderPosterCanvas(scene, "finissage", "story", opts));
      const name = posterFileName(data, "finissage", "story");
      if (canShareFiles()) {
        const shared = await shareFiles([new File([blob], name, { type: "image/png" })], t("finissage.title", { year: data.year }));
        setStatus(shared ? { kind: "info", text: "Geteilt." } : null);
      } else {
        downloadBlob(blob, name);
        setStatus({ kind: "info", text: `Gespeichert als ${name}` });
      }
    } catch (error) {
      console.error("Hörjahr: Signatur teilen fehlgeschlagen:", error);
      setStatus({ kind: "error", text: `Teilen fehlgeschlagen: ${errorMessage(error)}` });
    }
  };

  // ---------------------------------------------------------------- render --
  const gallery = dimHex(colors.bg, 0.6);
  const hitBox = hit ? tooltipBox(hit, active.comp) : null;
  const isFinissage = active.key === "finissage";
  const actionsRect = isFinissage ? finissageActionsRect(active.comp.env) : null;
  const showGuess = active.item.kind === "exhibit" && active.item.guessBoard;

  const content = (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Dein Hörjahr ${data.year} – Ausstellung`}
      tabIndex={-1}
      className="fixed inset-0 z-[120] overflow-hidden outline-none"
      style={{ background: gallery }}
    >
      {/* Gallery light: a soft spot from above and a 12 % vignette. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background: `radial-gradient(60% 55% at 50% 8%, ${rgba(colors.ink, 0.06)}, transparent 70%), radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,0.12) 100%)`,
        }}
      />

      {view.w > 0 && (
        <div
          ref={stageRef}
          className="absolute touch-none select-none overflow-hidden"
          style={{
            left: stage.x,
            top: stage.y,
            width: stage.w,
            height: stage.h,
            background: colors.bg,
            boxShadow: `0 ${30 * scale}px ${120 * scale}px rgba(0,0,0,0.55), 0 0 0 1px ${rgba(colors.ink, 0.06)}`,
            cursor: HOVER_KEYS.has(active.key) || TAP_KEYS.has(active.key) || SCRUB_KEYS.has(active.key) ? "crosshair" : "pointer",
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse" && HOVER_KEYS.has(active.key) && hit) showHit(null);
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <StageWall scene={scene} cssW={stage.w} cssH={stage.h} />

          {layers.map((layer) => (
            <LayerFade key={`art-${layer.uid}`} layer={layer} reduced={reduced}>
              <ExhibitCanvas
                comp={layer.comp}
                clock={layer.clock}
                cssW={stage.w}
                cssH={stage.h}
                reduced={reduced}
                beat={beat}
                focus={layer.leaving ? null : focus}
                particleDots={particlesOn}
              />
            </LayerFade>
          ))}

          {particleNote === null && (
            <ParticleField
              frameW={FW}
              frameH={FH}
              cssW={stage.w}
              cssH={stage.h}
              targets={targets}
              animate={!reduced}
              visibleCount={visibleCount}
              moving={!reduced}
              paused={particlesPaused}
              seed={data.seed}
              onUnavailable={onParticlesUnavailable}
            />
          )}

          {layers.map((layer) => (
            <LayerFade key={`text-${layer.uid}`} layer={layer} reduced={reduced}>
              <Scaled scale={scale}>
                <TextLayer runs={layer.runs} clock={layer.clock} beat={beat} drawMs={DRAW_MS[layer.key]} instant={reduced} />
              </Scaled>
            </LayerFade>
          ))}

          <Scaled scale={scale} interactive>
            {hit && hitBox && (
              <div
                role="status"
                className="pointer-events-none absolute font-mono uppercase"
                style={{
                  left: hitBox.x,
                  top: hitBox.y,
                  width: hitBox.w,
                  padding: "14px 18px",
                  fontSize: 24,
                  lineHeight: "32px",
                  letterSpacing: "0.06em",
                  color: colors.ink,
                  background: rgba(colors.bg, 0.92),
                  border: `2px solid ${rgba(colors.muted, 0.5)}`,
                  boxShadow: "0 18px 50px rgba(0,0,0,0.35)",
                }}
              >
                {hit.lines.map((line, i) => (
                  <div key={i} className="truncate" style={{ color: i === 0 ? colors.ink : colors.muted }}>
                    {line}
                  </div>
                ))}
              </div>
            )}

            {showGuess && <GuessBoard key={active.uid} comp={active.comp} onGuess={onGuess} />}

            {isFinissage && actionsRect && (
              <div
                className="absolute grid grid-cols-2 gap-[16px] transition-[opacity,transform] duration-700"
                style={{
                  left: actionsRect.x,
                  top: actionsRect.y,
                  width: actionsRect.w,
                  height: actionsRect.h,
                  opacity: actionsShown ? 1 : 0,
                  transform: actionsShown ? "none" : "translateY(16px)",
                  transitionTimingFunction: EASE_CSS.settle,
                  pointerEvents: actionsShown ? "auto" : "none",
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
              >
                <FinissageButton primary colors={colors} onClick={() => onOpenStudio("finissage")}>
                  {t("finissage.actionStudio")}
                </FinissageButton>
                <FinissageButton colors={colors} onClick={() => void shareSignatur()}>
                  {t("finissage.actionShare")}
                </FinissageButton>
                <FinissageButton colors={colors} onClick={restart}>
                  {t("finissage.actionReplay")}
                </FinissageButton>
                <FinissageButton colors={colors} onClick={onOpenRundgang}>
                  {t("finissage.actionRundgang")}
                </FinissageButton>
              </div>
            )}
          </Scaled>

          {/* Progress: one segment per exhibit in the walk; halls are not counted. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute flex gap-[3px]"
            style={{ left: 0.04 * stage.w, right: 0.04 * stage.w, top: Math.max(6, 0.018 * stage.h) }}
          >
            {exhibitsInWalk.map((id, i) => (
              <span key={id} className="relative h-[2px] flex-1 overflow-hidden rounded-full" style={{ background: rgba(colors.ink, 0.18) }}>
                <span
                  ref={(el) => {
                    barRefs.current[i] = el;
                  }}
                  className="absolute inset-0 origin-left"
                  style={{ background: rgba(colors.ink, 0.85), transform: "scaleX(0)" }}
                />
              </span>
            ))}
          </div>

          {userPaused && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-full px-3 py-1 font-mono text-[10px] uppercase tracking-[0.18em]"
              style={{ top: Math.max(14, 0.03 * stage.h), color: colors.bg, background: rgba(colors.ink, 0.85) }}
            >
              Pausiert
            </div>
          )}

          {(particleNote || status) && (
            <div
              role={status?.kind === "error" || particleNote ? "alert" : "status"}
              className="pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-3 text-center font-mono text-[10px] uppercase tracking-[0.1em] sm:text-[11px]"
              style={{ bottom: Math.max(4, 0.008 * stage.h), color: colors.ink }}
            >
              {status && (
                <span className="rounded-full px-3 py-1" style={{ background: status.kind === "error" ? "#7a1f1f" : rgba(colors.bg, 0.9) }}>
                  {status.text}
                </span>
              )}
              {particleNote && (
                <span className="rounded-full px-3 py-1" style={{ background: rgba(colors.bg, 0.9), color: colors.muted }}>
                  {particleNote}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* The alt sentence of the current exhibit, announced on change. */}
      <div aria-live="polite" className="sr-only">
        {active.comp.copy.alt}
      </div>

      <div className="absolute right-3 top-3 z-10 flex items-center gap-2 sm:right-5 sm:top-5">
        <GalleryButton label={userPaused ? "Fortsetzen" : "Pausieren"} colors={colors} onClick={toggleUserPause}>
          {userPaused ? <PlayIcon width={16} height={16} /> : <PauseIcon width={16} height={16} />}
        </GalleryButton>
        <GalleryButton label="Ausstellung schließen" colors={colors} onClick={onClose}>
          <CloseIcon width={16} height={16} />
        </GalleryButton>
      </div>

      {view.w >= 900 && (
        <>
          <div className="absolute top-1/2 -translate-y-1/2" style={{ left: Math.max(16, stage.x - 76) }}>
            <GalleryButton label="Vorheriges Exponat" colors={colors} onClick={prev} large>
              <ChevronLeftIcon width={22} height={22} />
            </GalleryButton>
          </div>
          <div className="absolute top-1/2 -translate-y-1/2" style={{ right: Math.max(16, stage.x - 76) }}>
            <GalleryButton label="Nächstes Exponat" colors={colors} onClick={next} large>
              <ChevronRightIcon width={22} height={22} />
            </GalleryButton>
          </div>
          {stage.x >= 220 && (
            <p
              aria-hidden="true"
              className="pointer-events-none absolute bottom-6 flex flex-col gap-1 font-mono text-[10px] uppercase leading-relaxed tracking-[0.16em]"
              style={{ left: 28, width: stage.x - 56, color: rgba(colors.muted, 0.75) }}
            >
              <span>← → blättern</span>
              <span>Leertaste pausiert</span>
              <span>Gedrückt halten hält an</span>
              <span>Esc schließt</span>
            </p>
          )}
        </>
      )}
    </div>
  );

  return createPortal(content, document.body);
}

/** Static wall of the stage (bg + grain on the night wall). */
function StageWall({ scene, cssW, cssH }: { scene: Scene; cssW: number; cssH: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Hörjahr: Canvas 2D ist nicht verfügbar.");
    const comp = compose(scene, "vernissage", "story", FW, defaultOptions(scene.data));
    const k = canvas.width / FW;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawWall(ctx, comp.env);
  }, [scene, cssW, cssH]);
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}

function tooltipBox(hit: Hit, comp: Composition): { x: number; y: number; w: number } {
  const { B } = comp.frame;
  const w = Math.min(B.w, Math.max(320, Math.max(...hit.lines.map((l) => l.length)) * 16 + 40));
  const h = hit.lines.length * 32 + 28;
  let x = hit.x - w / 2;
  let y = hit.y - h - 36;
  if (y < B.y) y = hit.y + 36;
  x = Math.max(B.x, Math.min(B.x + B.w - w, x));
  y = Math.max(B.y, Math.min(B.y + B.h - h, y));
  return { x, y, w };
}

interface WallInk {
  bg: string;
  ink: string;
  muted: string;
}

function GalleryButton({ label, colors, onClick, children, large = false }: { label: string; colors: WallInk; onClick: () => void; children: ReactNode; large?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid place-items-center rounded-full border backdrop-blur-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${large ? "h-12 w-12" : "h-10 w-10"}`}
      style={{ color: colors.ink, borderColor: rgba(colors.ink, 0.18), background: rgba(colors.bg, 0.55) }}
    >
      {children}
    </button>
  );
}

function FinissageButton({ primary = false, colors, onClick, children }: { primary?: boolean; colors: WallInk; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full border font-sans font-semibold outline-none transition-[background,transform] duration-300 hover:-translate-y-[2px] focus-visible:ring-4"
      style={{
        fontSize: 27,
        letterSpacing: "-0.005em",
        color: primary ? colors.bg : colors.ink,
        background: primary ? colors.ink : rgba(colors.ink, 0.04),
        borderColor: primary ? colors.ink : rgba(colors.ink, 0.3),
        ["--tw-ring-color" as string]: rgba(colors.ink, 0.5),
      }}
    >
      {children}
    </button>
  );
}
