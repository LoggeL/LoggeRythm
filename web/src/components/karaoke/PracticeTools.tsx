"use client";

import { useEffect, useRef, useState } from "react";
import Modal from "@/components/Modal";
import { CloseIcon, RepeatIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { formatTime } from "@/lib/format";
import { selectRange, type PracticePhrase, type PracticeRange } from "@/lib/karaoke/practice";
import type { PracticeView } from "@/lib/karaoke/practiceSession";
import { practiceStrings } from "./practiceStrings";
import styles from "./practice.module.css";

export function PracticePicker({ phrases, initial, onStart, onClose }: {
  phrases: PracticePhrase[];
  initial: { from: number; to: number };
  onStart: (range: PracticeRange, demonstrate: boolean) => void;
  onClose: () => void;
}) {
  const s = useStrings(practiceStrings);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [choosingEnd, setChoosingEnd] = useState(false);
  const [demonstrate, setDemonstrate] = useState(false);
  const range = selectRange(phrases, from, to);
  const count = Math.abs(to - from) + 1;
  const initialRow = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    initialRow.current?.scrollIntoView({ block: "center" });
  }, []);

  return (
    <Modal open onClose={onClose} size="lg" title={s.title}
      description={s.description}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-muted" role="status">
            <strong className="block text-foreground">{s.lineCount(count)}</strong>
            <span className="font-mono text-xs">{s.range(formatTime(range.start), formatTime(range.end))}</span>
          </div>
          <button type="button" className="action-primary min-h-11 px-5" onClick={() => onStart(range, demonstrate)}>
            <RepeatIcon width={16} height={16} /> {s.start}
          </button>
        </div>
      }>
      <fieldset className={styles.pick}>
        <legend className="sr-only">{s.rangeLegend}</legend>
        <div className={styles.choices}>
          <div className={styles.tabs}>
            <button type="button" aria-pressed={!choosingEnd} onClick={() => setChoosingEnd(false)}>{s.first}</button>
            <button type="button" aria-pressed={choosingEnd} onClick={() => setChoosingEnd(true)}>{s.last}</button>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-accent" checked={demonstrate} onChange={event => setDemonstrate(event.target.checked)} />
            {s.demonstrate}
          </label>
        </div>
        {phrases.map((phrase, position) => {
          const selected = position >= Math.min(from, to) && position <= Math.max(from, to);
          return (
            <button key={phrase.index} ref={position === initial.from ? initialRow : undefined} type="button"
              className={styles.line} aria-pressed={selected} data-start={phrase.index === range.first.index} data-end={phrase.index === range.last.index}
              onClick={() => {
                if (choosingEnd) {
                  setFrom(Math.min(from, position));
                  setTo(Math.max(from, position));
                } else {
                  setFrom(position);
                  setTo(position);
                }
                setChoosingEnd(!choosingEnd);
              }}>
              <span>{formatTime(phrase.start)}</span><strong>{phrase.text}</strong>
              <span>{selected && (count === 1 ? s.markSolo : phrase.index === range.first.index ? s.markFirst : phrase.index === range.last.index ? s.markLast : "")}</span>
            </button>
          );
        })}
      </fieldset>
    </Modal>
  );
}

function percent(value: number | null) {
  return value === null ? practiceStrings.notScored : practiceStrings.percent(Math.round(value * 100));
}

export function PracticeStrip({ view, onChange, onExit }: {
  view: PracticeView;
  onChange: () => void;
  onExit: () => void;
}) {
  const s = useStrings(practiceStrings);
  const { range, count, recent } = view;
  return (
    <div className={styles.strip}>
      <button type="button" className={styles.change} onClick={onChange} title={s.changeLines}>
        <RepeatIcon width={16} height={16} />
        {s.range(formatTime(range.start), formatTime(range.end))}
      </button>
      <div role="status" className={styles.progress}>
        <strong>{view.demonstration ? s.listening : s.round(count + 1)}{view.paused ? s.paused : ""}</strong>
        {recent.length > 0 && <span className={styles.recent}>
          {recent.map((result, i) => <span key={count - recent.length + i} aria-label={`${s.round(count - recent.length + i + 1)}, ${percent(result)}`}>{percent(result)}</span>)}
        </span>}
        {view.best !== null && <span>{s.best} <b>{percent(view.best)}</b></span>}
      </div>
      <button type="button" onClick={onExit} className={styles.exit}>
        <CloseIcon width={14} height={14} /> {s.exit}
      </button>
    </div>
  );
}

export function PracticeCountdown({ view }: { view: PracticeView }) {
  const s = useStrings(practiceStrings);
  if (!view.countdown || view.paused) return null;
  return (
    <div className={styles.countdown} aria-live="polite">
      <span>{view.demonstration ? s.listenFirst : s.yourTurn}</span>
      <b key={view.countdown}>{view.countdown}</b>
      <p>{view.range.first.text}</p>
    </div>
  );
}
