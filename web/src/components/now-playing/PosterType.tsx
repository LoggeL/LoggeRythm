"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fitPosterRows, type PosterRow } from "@/lib/poster";
import styles from "./fullscreen.module.css";

const LINE_HEIGHT = 0.92;

/**
 * Sets `words` in rows that each fill the width of the surrounding box, using
 * as much of its height as possible. `render` draws one word, so lyrics can
 * ink it while it is sung.
 */
export default function PosterType({
  words,
  render,
  maxRows = 5,
}: {
  words: readonly string[];
  render?: (word: string, index: number) => ReactNode;
  maxRows?: number;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<PosterRow[]>([]);
  const key = words.join(" ");

  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (!box || !measure) return;
    const fit = () => {
      const spans = Array.from(measure.children) as HTMLElement[];
      const [space, ...widths] = spans.map((span) => span.getBoundingClientRect().width);
      setRows(
        // A hair narrower than the box: descenders and italics may overhang.
        fitPosterRows(widths, space, { width: box.clientWidth * 0.99, height: box.clientHeight }, {
          lineHeight: LINE_HEIGHT,
          maxRows,
          maxSize: box.clientHeight * 0.62,
        }),
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    // The condensed face may arrive after the first measurement.
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [key, maxRows]);

  return (
    <div ref={boxRef} className={styles.typeBox}>
      <div ref={measureRef} aria-hidden="true" className={styles.typeMeasure}>
        {/* First child measures the space between two words. */}
        <span>&nbsp;</span>
        {words.map((word, i) => (
          <span key={i}>{word}</span>
        ))}
      </div>
      <p className={styles.type} aria-label={key}>
        {rows.map((row) => (
          <span key={`${row.from}-${row.to}`} aria-hidden="true" className={styles.typeRow} style={{ fontSize: row.size, lineHeight: LINE_HEIGHT }}>
            {words.slice(row.from, row.to).map((word, i) => (
              <span key={row.from + i}>
                {i > 0 ? " " : null}
                {render ? render(word, row.from + i) : word}
              </span>
            ))}
          </span>
        ))}
      </p>
    </div>
  );
}
