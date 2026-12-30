"use client";

import type { CSSProperties } from "react";
import { useCoverColors } from "@/hooks/useCoverColors";
import { hiResCover } from "@/lib/cover";
import { cssRgb, posterInks } from "@/lib/poster";
import { trackArtistLabel } from "@/lib/trackArtists";
import {
  formatTransitionRemaining,
  transitionKindLabel,
  type TransitionDisplayState,
} from "@/components/player/transitionDisplay";
import Cover from "@/components/ui/Cover";
import { useStrings } from "@/hooks/useStrings";
import { nowPlayingStrings } from "./nowPlayingStrings";
import PosterType from "./PosterType";
import styles from "./fullscreen.module.css";

/**
 * During a crossfade the next song's poster is pasted over the current one,
 * rolled on exactly as far as the fade has come (`--transition-p`).
 */
export default function PastedPoster({ display, night }: { display: TransitionDisplayState; night: boolean }) {
  const s = useStrings(nowPlayingStrings);
  const incoming = display.phase === "idle" ? null : display.incoming;
  const palette = useCoverColors(incoming?.cover);
  if (display.phase === "idle" || !incoming) return null;
  const { paper, ink } = posterInks(palette?.rgb ?? null);
  const style = {
    "--paper": cssRgb(night ? ink : paper),
    "--ink": cssRgb(night ? paper : ink),
  } as CSSProperties;

  return (
    <>
      <div className={styles.paste} data-stage-transition={display.phase} style={style}>
        <div className={styles.poster}>
          <div className={styles.sleeveColumn}>
            <div className={styles.sleeve}>
              <Cover src={incoming.cover ? hiResCover(incoming.cover) : null} alt={incoming.album} className="h-full w-full" eager />
            </div>
          </div>
          <div className={styles.copy}>
            <p className={styles.pasteLabel}>
              {s.comingUp(transitionKindLabel(display.kind))}
              {display.phase === "active" ? ` ${formatTransitionRemaining(display.remainingSec)}` : ""}
            </p>
            <PosterType words={incoming.title.split(/\s+/).filter(Boolean)} maxRows={4} />
            <p className={styles.byline}>{trackArtistLabel(incoming)}</p>
          </div>
        </div>
      </div>
      {/* The squeegee at the seam keeps it visible when both covers share a colour. */}
      {display.phase === "active" && <div aria-hidden="true" className={styles.squeegee} style={style} />}
    </>
  );
}
