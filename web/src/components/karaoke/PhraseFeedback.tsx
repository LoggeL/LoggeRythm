"use client";

import type { KaraokeLyricsData, KaraokePitchData } from "@/types";
import { RepeatIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { formatTime } from "@/lib/format";
import { getPhraseFeedback } from "@/lib/karaoke/phraseFeedback";
import type { KaraokeScorer } from "@/lib/karaoke/scoring";
import { practiceStrings } from "./practiceStrings";
import styles from "./phraseFeedback.module.css";

interface PhraseFeedbackProps {
  lyrics: KaraokeLyricsData;
  pitch: KaraokePitchData;
  duration: number;
  scorer: KaraokeScorer;
  onPractice: (lineIndex: number) => void;
}

export default function PhraseFeedback({
  lyrics, pitch, duration, scorer, onPractice,
}: PhraseFeedbackProps) {
  const s = useStrings(practiceStrings).feedback;
  const feedback = getPhraseFeedback(lyrics, pitch, duration, scorer);
  if (!feedback) return null;

  return (
    <section className={styles.feedback} aria-label={s.label}>
      {[feedback.best, feedback.practice].map((phrase) => {
        if (!phrase) return null;
        const tip = phrase.index === feedback.practice?.index ? feedback.practice.tip : null;
        const time = formatTime(phrase.start);
        return (
          <div className={styles.row} key={phrase.index} data-practice={tip !== null}>
            <div className={styles.metric}>
              <span>{phrase.percent}%</span>
              <span className={styles.meter} aria-hidden="true">
                <span style={{ width: `${phrase.percent}%` }} />
              </span>
            </div>
            <div className={styles.copy}>
              <p className={styles.label}>{tip ? s.toPractice : s.bestLine} · {time}</p>
              <p className={styles.line} title={phrase.text}>{phrase.text}</p>
            </div>
            {tip && (
              <>
                <button
                  type="button"
                  className={styles.practice}
                  aria-label={s.practiceLine(time, phrase.text)}
                  onClick={() => onPractice(phrase.index)}
                >
                  <RepeatIcon width={15} height={15} aria-hidden="true" />
                  {s.practice}
                </button>
                <p className={styles.tip}>{tip}</p>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
