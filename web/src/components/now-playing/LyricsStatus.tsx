"use client";

import type { LyricsData } from "@/hooks/useLyrics";
import LyricsRetry from "@/components/LyricsRetry";
import { LyricsIcon, MusicNoteIcon } from "@/components/icons";
import styles from "./fullscreen.module.css";

/** Loading, instrumental, missing and failed lyrics — a failed request is never shown as "no lyrics". */
export default function LyricsStatus({ lyrics }: { lyrics: LyricsData }) {
  if (lyrics.isError) {
    return (
      <div className={`${styles.messageError} error-panel w-full max-w-md bg-[#1a1114]/88 shadow-[0_14px_36px_rgb(0_0_0/0.45)] backdrop-blur-md`}>
        <p className="font-medium">Der Songtext konnte nicht geladen werden.</p>
        <div className="mt-1 flex flex-col items-start gap-3 text-xs">
          <LyricsRetry lyrics={lyrics} buttonClassName="action-secondary min-h-9 bg-[#0f0e11]/75 px-4 text-xs hover:bg-[#0f0e11]/95" />
        </div>
      </div>
    );
  }

  if (lyrics.isPaused) {
    return <p role="status" className="text-sm text-muted">Songtext wartet auf Verbindung.</p>;
  }

  if (lyrics.progress) {
    return (
      <div role="status" className="flex flex-col items-center gap-2 text-sm text-foreground">
        <p>{lyrics.progress}</p>
        <p className={`${styles.messageHelp} text-xs text-muted`}>Du kannst weiterhören. Der Text erscheint hier automatisch.</p>
      </div>
    );
  }

  if (lyrics.isLoading) {
    return (
      <div role="status" aria-label="Songtext wird geladen" className={`${styles.messageSkeleton} flex w-full max-w-xl flex-col gap-4`}>
        {["w-4/5", "w-3/5", "w-11/12", "w-2/3", "w-3/4"].map((width, i) => (
          <span key={i} className={`skeleton h-7 rounded-lg lg:h-9 ${width}`} />
        ))}
      </div>
    );
  }

  if (lyrics.instrumental) {
    return (
      <div role="status" className={`${styles.messageCard} flex max-w-sm flex-col items-center rounded-2xl border border-white/12 bg-[#0f0e11]/64 px-6 py-6 text-center shadow-[0_14px_36px_rgb(0_0_0/0.4)] backdrop-blur-md`}>
        <span className={`${styles.messageArt} mb-4 grid h-14 w-14 place-items-center rounded-full border border-accent/40 bg-accent/15 text-accent-soft`}>
          <MusicNoteIcon width={24} height={24} />
        </span>
        <p className="font-display text-lg font-extrabold tracking-tight text-foreground">Als instrumental markiert</p>
        {lyrics.canToggle && <p className={`${styles.messageHelp} mt-1.5 text-sm text-muted`}>Mit „KI“ kannst du nach Gesang suchen.</p>}
      </div>
    );
  }

  return (
    <div role="status" className={`${styles.messageCard} flex max-w-sm flex-col items-center rounded-2xl border border-white/12 bg-[#0f0e11]/64 px-6 py-6 text-center shadow-[0_14px_36px_rgb(0_0_0/0.4)] backdrop-blur-md`}>
      <span className={`${styles.messageArt} mb-4 grid h-14 w-14 place-items-center rounded-full border border-white/10 bg-white/[0.08] text-foreground/80`}>
        <LyricsIcon width={24} height={24} />
      </span>
      <p className="text-base font-semibold text-foreground">
        {lyrics.offlineMode ? "Kein Songtext auf diesem Gerät gespeichert" : "Kein Songtext verfügbar"}
      </p>
      {!lyrics.offlineMode && <p className={`${styles.messageHelp} mt-1.5 max-w-xs text-sm leading-relaxed text-foreground/78`}>Unter „Ähnliche Titel“ geht die Musik weiter.</p>}
    </div>
  );
}
