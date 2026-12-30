"use client";

/**
 * Der Rundgang (spec §7.3): all fourteen pictures hang on one long wall, grouped by
 * topic, each under its own light. Pictures that are not available hang as empty frames
 * „Fehlt dieses Jahr“. Click (or Enter) takes a poster off the wall — it settles into
 * the centre — with „Hier einsteigen“ and „Drucken“. On phones the wall becomes a list.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "@/components/icons";
import { useLocale, useStrings } from "@/hooks/useStrings";
import type { ExhibitId, HallId } from "@/lib/exhibition/contract";
import { rgba } from "@/lib/exhibition/color";
import { exhibitNo, serverText } from "@/lib/exhibition/format";
import type { Scene } from "@/lib/exhibition/scene";
import { EXHIBIT_PLAIN, EXHIBIT_TITLES, t } from "@/lib/exhibition/strings";
import { displayNumber, EASE_CSS, MOTION, SHOWN_HALLS, SHOWN_ORDER, type ShownId } from "@/lib/exhibition/timeline";
import { storyPosterUrl, useStoryThumbnails, type ThumbState } from "./thumbnails";
import { errorMessage } from "./share";
import { usePrefersReducedMotion } from "./useExhibition";
import { wrappedStrings } from "./wrappedStrings";

export interface RundgangProps {
  scene: Scene;
  focusExhibit: ExhibitId | null;
  onEnter: (id: ExhibitId) => void;
  onPrint: (id: ExhibitId) => void;
}

const THUMB_W = 270;
const THUMB_H = 480;

interface Group {
  hall: HallId | null;
  ids: ShownId[];
}

/** Vernissage, the three topic groups (plain headings), Finissage — the shown walk order. */
function groups(): Group[] {
  const out: Group[] = [];
  for (const id of SHOWN_ORDER) {
    const hall = SHOWN_HALLS.find((h) => h.ids.includes(id))?.hall ?? null;
    const last = out[out.length - 1];
    if (last && last.hall === hall && hall !== null) last.ids.push(id);
    else out.push({ hall, ids: [id] });
  }
  return out;
}

const GROUPS = groups();

export default function Rundgang({ scene, focusExhibit, onEnter, onPrint }: RundgangProps) {
  const s = useStrings(wrappedStrings);
  const { data } = scene;
  const colors = data.palette.walls[data.palette.default_wall];
  const available = SHOWN_ORDER.filter((id) => data.exhibits.some((exhibit) => exhibit.id === id && exhibit.available));
  const thumbs = useStoryThumbnails(scene, available, THUMB_W * 2);
  const [zoom, setZoom] = useState<{ id: ExhibitId; from: DOMRect } | null>(null);
  const tileRefs = useRef(new Map<ExhibitId, HTMLButtonElement>());
  const [current, setCurrent] = useState<ExhibitId>(focusExhibit ?? "vernissage");

  useEffect(() => {
    if (!focusExhibit) return;
    const el = tileRefs.current.get(focusExhibit);
    el?.scrollIntoView({ block: "nearest", inline: "center" });
    el?.focus({ preventScroll: true });
  }, [focusExhibit]);

  const move = (delta: number) => {
    const idx = (SHOWN_ORDER as readonly ExhibitId[]).indexOf(current);
    const nextIdx = Math.max(0, Math.min(SHOWN_ORDER.length - 1, idx + delta));
    const id = SHOWN_ORDER[nextIdx];
    setCurrent(id);
    const el = tileRefs.current.get(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest", inline: "center" });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      move(-SHOWN_ORDER.length);
    } else if (event.key === "End") {
      event.preventDefault();
      move(SHOWN_ORDER.length);
    }
  };

  const openZoom = (id: ExhibitId) => {
    const el = tileRefs.current.get(id);
    if (!el) throw new Error(`Exhibition: the tile of ${id} is missing.`);
    setCurrent(id);
    setZoom({ id, from: el.getBoundingClientRect() });
  };

  const closeZoom = useCallback(() => {
    const id = zoom?.id;
    setZoom(null);
    if (id) tileRefs.current.get(id)?.focus({ preventScroll: true });
  }, [zoom]);

  return (
    <section aria-label={s.tour} className="relative overflow-hidden rounded-[var(--radius-panel)]" style={{ background: colors.bg }}>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: `linear-gradient(180deg, ${rgba(colors.ink, 0.035)} 0%, transparent 30%, transparent 78%, rgba(0,0,0,0.25) 100%)` }}
      />
      <div
        role="list"
        aria-label={s.pictures}
        onKeyDown={onKeyDown}
        className="relative flex flex-col gap-10 px-5 py-10 md:snap-x md:snap-mandatory md:flex-row md:items-end md:gap-0 md:overflow-x-auto md:px-[max(2rem,calc(50vw-170px))] md:pb-14 md:pt-16 [scrollbar-width:thin]"
      >
        {GROUPS.map((group, gi) => (
          <div key={gi} role="presentation" className="flex flex-col gap-8 md:flex-row md:items-end md:gap-14 md:pr-20">
            {group.hall && (
              <div role="presentation" className="flex flex-col items-start justify-end md:h-[560px] md:w-40 md:shrink-0 md:pb-24">
                <span className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: colors.muted }}>
                  {t(`saal.${group.hall}`).split(" · ")[0]}
                </span>
                <span className="font-display mt-1 text-3xl font-bold tracking-[-0.02em] md:text-4xl" style={{ color: colors.ink }}>
                  {t(`saal.${group.hall}`).split(" · ")[1]}
                </span>
                <span className="mt-3 block h-px w-16" style={{ background: rgba(colors.muted, 0.6) }} />
              </div>
            )}
            {group.ids.map((id) => (
              <Tile
                key={id}
                id={id}
                scene={scene}
                thumb={thumbs[id]}
                current={current === id}
                zoomed={zoom?.id === id}
                onOpen={() => openZoom(id)}
                refCb={(el) => {
                  if (el) tileRefs.current.set(id, el);
                  else tileRefs.current.delete(id);
                }}
              />
            ))}
          </div>
        ))}
      </div>
      <p className="relative px-5 pb-6 font-mono text-[10px] uppercase tracking-[0.16em] md:text-center" style={{ color: rgba(colors.muted, 0.9) }}>
        {s.tourKeys}
      </p>
      {zoom && <ZoomView scene={scene} id={zoom.id} from={zoom.from} onClose={closeZoom} onEnter={onEnter} onPrint={onPrint} />}
    </section>
  );
}

function Tile({
  id,
  scene,
  thumb,
  current,
  zoomed,
  onOpen,
  refCb,
}: {
  id: ExhibitId;
  scene: Scene;
  thumb: ThumbState | undefined;
  current: boolean;
  zoomed: boolean;
  onOpen: () => void;
  refCb: (el: HTMLButtonElement | null) => void;
}) {
  const s = useStrings(wrappedStrings);
  const { data } = scene;
  const colors = data.palette.walls[data.palette.default_wall];
  const state = data.exhibits.find((exhibit) => exhibit.id === id);
  if (!state) throw new Error(`Exhibition: exhibit ${id} is missing in the response.`);
  const number = exhibitNo(displayNumber(id));
  const title = `${EXHIBIT_PLAIN[id]} (${EXHIBIT_TITLES[id]})`;
  const label = (
    <span className="mt-4 flex flex-col gap-1">
      <span className="flex items-baseline gap-2 text-sm font-semibold" style={{ color: colors.ink }}>
        <span className="font-mono text-[11px] font-normal tabular-nums" style={{ color: colors.muted }}>{number}</span>
        {EXHIBIT_PLAIN[id]}
      </span>
      <span className="font-mono text-[10px] uppercase tracking-[0.14em]" style={{ color: colors.muted }}>{EXHIBIT_TITLES[id]}</span>
    </span>
  );

  if (!state.available) {
    return (
      <div role="listitem" className="flex shrink-0 flex-col md:snap-center">
        <button
          ref={refCb}
          type="button"
          tabIndex={current ? 0 : -1}
          aria-disabled="true"
          aria-label={s.missingTile(number, title, t("chrome.restoration", { detail: serverText(state, "detail") ?? "" }))}
          className="relative mx-auto flex flex-col items-center justify-center gap-3 border border-dashed p-6 text-center outline-none focus-visible:ring-2 md:mx-0"
          style={{ width: THUMB_W, height: THUMB_H, borderColor: rgba(colors.muted, 0.45), background: rgba(colors.ink, 0.015), ["--tw-ring-color" as string]: colors.ink }}
        >
          <span className="font-mono text-[11px] uppercase tracking-[0.2em]" style={{ color: colors.ink }}>
            {s.missingThisYear}
          </span>
          <span className="text-xs leading-relaxed" style={{ color: colors.muted }}>
            {serverText(state, "detail")}
          </span>
        </button>
        <div className="mx-auto w-[270px] md:mx-0">{label}</div>
      </div>
    );
  }

  return (
    <div role="listitem" className="group flex shrink-0 flex-col md:snap-center">
      <button
        ref={refCb}
        type="button"
        tabIndex={current ? 0 : -1}
        onClick={onOpen}
        aria-label={s.takeOffWall(number, title)}
        className="relative mx-auto block outline-none transition-transform duration-500 hover:-translate-y-1 focus-visible:-translate-y-1 md:mx-0"
        style={{ width: THUMB_W, height: THUMB_H, transitionTimingFunction: EASE_CSS.settle, visibility: zoomed ? "hidden" : undefined }}
      >
        {/* Spotlight on the wall above the poster. */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-x-16 -top-20 h-40 opacity-70 transition-opacity duration-500 group-hover:opacity-100"
          style={{ background: `radial-gradient(50% 60% at 50% 0%, ${rgba(colors.ink, 0.12)}, transparent 70%)` }}
        />
        <span
          className="absolute inset-0 block overflow-hidden transition-shadow duration-500 group-focus-within:ring-2"
          style={{
            boxShadow: `0 22px 50px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.3), 0 0 0 1px ${rgba(colors.ink, 0.08)}`,
            ["--tw-ring-color" as string]: colors.ink,
          }}
        >
          {thumb && "url" in thumb ? (
            // eslint-disable-next-line @next/next/no-img-element -- generated object URL, not an optimisable asset
            <img src={thumb.url} alt="" width={THUMB_W} height={THUMB_H} className="h-full w-full" draggable={false} />
          ) : thumb && "error" in thumb ? (
            <span role="alert" className="flex h-full items-center p-4 text-left font-mono text-[10px] uppercase leading-relaxed" style={{ color: colors.ink, background: "#5a1d1d" }}>
              {s.posterFailed(thumb.error)}
            </span>
          ) : (
            <span className="skeleton block h-full w-full" />
          )}
        </span>
      </button>
      <div className="mx-auto w-[270px] md:mx-0">{label}</div>
    </div>
  );
}

function ZoomView({
  scene,
  id,
  from,
  onClose,
  onEnter,
  onPrint,
}: {
  scene: Scene;
  id: ExhibitId;
  from: DOMRect;
  onClose: () => void;
  onEnter: (id: ExhibitId) => void;
  onPrint: (id: ExhibitId) => void;
}) {
  const s = useStrings(wrappedStrings);
  const locale = useLocale();
  const { data } = scene;
  const colors = data.palette.walls[data.palette.default_wall];
  const posterRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const enterRef = useRef<HTMLButtonElement>(null);
  const [large, setLarge] = useState<{ url: string } | { error: string } | null>(null);
  const [closing, setClosing] = useState(false);
  const thumb = useStoryThumbnails(scene, [id], THUMB_W * 2)[id];

  useEffect(() => {
    let cancelled = false;
    storyPosterUrl(scene, id, 1080).then(
      (url) => {
        if (!cancelled) setLarge({ url });
      },
      (error: unknown) => {
        console.error(`Hörjahr: Poster ${id} (groß) konnte nicht gerendert werden:`, error);
        if (!cancelled) setLarge({ error: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scene, id, locale]);

  const reduced = usePrefersReducedMotion();

  // FLIP: start exactly over the tile, settle into the centre.
  useEffect(() => {
    const el = posterRef.current;
    if (!el) return;
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const ratio = from.width / to.width;
    const duration = reduced ? MOTION.reducedCrossfadeMs : MOTION.settleMs;
    const anims = [
      el.animate(
        reduced
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [{ transform: `translate(${dx}px, ${dy}px) scale(${ratio})` }, { transform: "none" }],
        { duration, easing: EASE_CSS.settle, fill: "both" },
      ),
      backdropRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration * 0.7, easing: EASE_CSS.settle, fill: "both" }),
      actionsRef.current?.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], {
        duration: 600,
        delay: reduced ? 0 : duration * 0.55,
        easing: EASE_CSS.settle,
        fill: "both",
      }),
    ];
    enterRef.current?.focus({ preventScroll: true });
    return () => anims.forEach((a) => a?.cancel());
  }, [from, reduced]);

  const close = useCallback(() => {
    if (closing) return;
    setClosing(true);
    const el = posterRef.current;
    if (!el || reduced) {
      onClose();
      return;
    }
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const ratio = from.width / to.width;
    backdropRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 500, easing: EASE_CSS.dissolve, fill: "forwards" });
    actionsRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" });
    el.animate([{ transform: "none" }, { transform: `translate(${dx}px, ${dy}px) scale(${ratio})` }], {
      duration: 600,
      easing: EASE_CSS.settle,
      fill: "forwards",
    }).finished.then(onClose, onClose);
  }, [closing, from, onClose, reduced]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const src = large && "url" in large ? large.url : thumb && "url" in thumb ? thumb.url : null;
  const state = data.exhibits.find((exhibit) => exhibit.id === id);
  if (!state) throw new Error(`Exhibition: exhibit ${id} is missing in the response.`);

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={s.picture(exhibitNo(displayNumber(id)), EXHIBIT_TITLES[id])} className="fixed inset-0 z-[110] flex flex-col items-center justify-center gap-5 p-4 sm:p-8">
      <div ref={backdropRef} className="absolute inset-0" style={{ background: rgba(colors.bg, 0.94) }} onClick={close} />
      <div
        ref={posterRef}
        className="relative aspect-[9/16] h-[min(78vh,calc((100vw-2rem)*16/9))] origin-center"
        style={{ boxShadow: "0 40px 120px rgba(0,0,0,0.6)" }}
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element -- generated object URL
          <img src={src} alt={s.poster(exhibitNo(displayNumber(id)), EXHIBIT_TITLES[id])} className="h-full w-full" draggable={false} />
        ) : (
          <span className="skeleton block h-full w-full" />
        )}
        {large && "error" in large && (
          <p role="alert" className="absolute inset-x-0 bottom-0 bg-[#5a1d1d] p-2 font-mono text-[10px] uppercase text-white">
            {s.largePosterFailed(large.error)}
          </p>
        )}
      </div>
      <div ref={actionsRef} className="relative flex flex-wrap items-center justify-center gap-2.5">
        <button
          ref={enterRef}
          type="button"
          onClick={() => onEnter(id)}
          className="rounded-full px-5 py-2.5 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
          style={{ background: colors.ink, color: colors.bg }}
        >
          {s.startHere}
        </button>
        <button
          type="button"
          onClick={() => onPrint(id)}
          className="rounded-full border px-5 py-2.5 text-sm font-semibold outline-none focus-visible:ring-2"
          style={{ borderColor: rgba(colors.ink, 0.35), color: colors.ink }}
        >
          {s.print}
        </button>
        <button
          type="button"
          onClick={close}
          aria-label={s.backToWall}
          className="grid h-10 w-10 place-items-center rounded-full border outline-none focus-visible:ring-2"
          style={{ borderColor: rgba(colors.ink, 0.2), color: colors.ink }}
        >
          <CloseIcon width={16} height={16} />
        </button>
      </div>
    </div>,
    document.body,
  );
}
