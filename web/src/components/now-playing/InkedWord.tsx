import type { CSSProperties } from "react";
import { wordKaraokeProgress } from "@/lib/audioIntelligence";
import type { PosterWord } from "@/lib/poster";
import styles from "./fullscreen.module.css";

/** One word of the sung line: faint before, inking while sung, solid after. */
export default function InkedWord({ word, time, index }: { word: PosterWord; time: number; index: number }) {
  if (!word.timing) {
    return (
      <span className={styles.word} data-state="sung" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
        {word.text}
      </span>
    );
  }
  const progress = wordKaraokeProgress({ ...word.timing, text: word.text }, time);
  const state = progress <= 0 ? "waiting" : progress >= 1 ? "sung" : "singing";
  return (
    <span className={styles.word} data-state={state}>
      {state === "singing" ? (
        <span className={styles.inking} style={{ "--sung": `${Math.round(progress * 100)}%` } as CSSProperties}>
          {word.text}
        </span>
      ) : (
        word.text
      )}
    </span>
  );
}
