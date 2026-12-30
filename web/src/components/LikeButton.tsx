"use client";

import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import type { Track } from "@/types";
import { useMe } from "@/hooks/useAuth";
import { useLikedTrack, useLikePending, useToggleLike } from "@/hooks/useLibrary";
import { useStrings } from "@/hooks/useStrings";
import { HeartIcon } from "@/components/icons";
import { LIKE_BURST_DURATION, LIKE_STEPS, getLikeBurstGeometry, type LikeBurstGeometry } from "./LikeButton.motion";
import { trackStrings } from "./trackStrings";
import styles from "./LikeButton.module.css";

type Celebration = LikeBurstGeometry & {
  id: number;
  trackId: string;
  /** The document the button lives in: the page or the mini-player window. */
  page: Document;
  /** The two colours of the surface around the button (see `.button`). */
  ink: string;
  paper: string;
};

function LikeCelebration({ burst }: { burst: Celebration }) {
  return createPortal(
    <div aria-hidden="true" className={styles.celebration} data-like-celebration="true">
      <span
        className={styles.tile}
        style={{
          left: burst.x,
          top: burst.y,
          "--like-ink": burst.ink,
          "--like-paper": burst.paper,
          "--home-x": `${burst.homeX}px`,
          "--home-y": `${burst.homeY}px`,
        } as CSSProperties}
      >
        <span className={styles.grid}>
          <span className={styles.playhead} />
          {LIKE_STEPS.map((step) => (
            <span
              key={`${step.column}-${step.row}`}
              className={styles.step}
              data-step={step.kind}
              style={{ "--column": step.column, "--row": step.row } as CSSProperties}
            />
          ))}
        </span>
      </span>
    </div>,
    burst.page.body,
  );
}

/** Read at the button, because the portal does not inherit its surface's colours. */
function surfaceColor(style: CSSStyleDeclaration, property: "--like-ink" | "--like-paper"): string {
  const color = style.getPropertyValue(property).trim();
  if (!color) throw new Error(`Like animation: ${property} is not defined on the like button.`);
  return color;
}

export default function LikeButton({ track }: { track: Track }) {
  const s = useStrings(trackStrings).like;
  const router = useRouter();
  const { data: me } = useMe();
  const trackId = String(track.id);
  const matchedLike = useLikedTrack(track, !!me);
  const liked = matchedLike !== undefined;
  const toggleLike = useToggleLike(track);
  const pending = useLikePending(track) || toggleLike.isPending;
  const request = useRef<symbol | null>(null);
  const sequence = useRef(0);
  const [animation, setAnimation] = useState<{ owner: string; celebration: Celebration | null }>({ owner: trackId, celebration: null });
  const burst = animation.owner === trackId ? animation.celebration : null;
  // Reset ownership when this instance changes songs, including A → B → A.
  // Merely hiding a mismatched burst would retain it after cancelling its timer.
  if (animation.owner !== trackId) setAnimation({ owner: trackId, celebration: null });

  // Per-call mutation callbacks can outlive a song surface. Invalidating their
  // identity prevents a late save from launching an effect on a different song.
  useEffect(() => () => { request.current = null; }, [trackId]);

  useEffect(() => {
    if (!burst) return;
    const { page } = burst;
    const view = page.defaultView;
    if (!view) throw new Error("Like animation: its document has no window.");
    const clear = () => setAnimation((current) => ({ ...current, celebration: null }));
    const onVisibility = () => { if (page.hidden) clear(); };
    const timer = view.setTimeout(clear, LIKE_BURST_DURATION);
    // A fixed portal escapes scroll-container clipping, but must not remain
    // floating at its former coordinates when its source moves.
    page.addEventListener("scroll", clear, true);
    view.addEventListener("resize", clear);
    page.addEventListener("visibilitychange", onVisibility);
    return () => {
      view.clearTimeout(timer);
      page.removeEventListener("scroll", clear, true);
      view.removeEventListener("resize", clear);
      page.removeEventListener("visibilitychange", onVisibility);
    };
  }, [burst]);

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    if (!me) { router.push("/login"); return; }
    if (pending || request.current) return;
    const button = event.currentTarget;
    const operation = Symbol("like operation");
    request.current = operation;
    setAnimation({ owner: trackId, celebration: null });
    toggleLike.mutate({ track, liked, matchedLikeId: matchedLike?.id }, {
      onSuccess: () => {
        // Optimistic cache updates still provide immediate heart feedback. The
        // large celebration is reserved for a like the server actually saved.
        if (liked || request.current !== operation || !button.isConnected) return;
        const page = button.ownerDocument;
        const view = page.defaultView;
        if (!view) throw new Error("Like animation: the like button's document has no window.");
        const style = view.getComputedStyle(button);
        setAnimation({
          owner: trackId,
          celebration: {
            ...getLikeBurstGeometry(button, view.innerWidth, view.innerHeight),
            id: ++sequence.current,
            trackId,
            page,
            ink: surfaceColor(style, "--like-ink"),
            paper: surfaceColor(style, "--like-paper"),
          },
        });
      },
      onSettled: () => {
        if (request.current === operation) request.current = null;
      },
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={pending}
        aria-label={s.label}
        aria-pressed={liked}
        aria-busy={pending}
        title={liked ? s.remove : s.add}
        className={`${styles.button} ${liked ? styles.liked : ""} ${burst ? styles.celebrating : ""}`}
      >
        <HeartIcon key={burst?.id ?? "rest"} filled={liked} className={styles.heart} />
      </button>
      {burst && <LikeCelebration key={burst.id} burst={burst} />}
    </>
  );
}
