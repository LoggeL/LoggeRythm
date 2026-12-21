"use client";

import type { ReactNode } from "react";
import type { UseKaraokeResult } from "@/hooks/useKaraoke";
import type { StemEngineState } from "@/lib/karaoke/stemEngine";
import type { KaraokeStage as KaraokePipelineStage, Track } from "@/types";
import { formatTime } from "@/lib/format";
import { trackArtistLabel } from "@/lib/trackArtists";
import Cover from "@/components/ui/Cover";
import { CheckIcon, MicrophoneIcon, RefreshIcon, SpinnerIcon } from "@/components/icons";
import styles from "./karaoke.module.css";

const PIPELINE_STEPS = ["Audio laden", "Gesang trennen", "Songtext abgleichen", "Tonhöhen erkennen"] as const;

function stepIndexForStage(stage: KaraokePipelineStage): number {
  switch (stage) {
    case "downloading":
      return 0;
    case "separating":
      return 1;
    case "transcribing":
      return 2;
    case "extracting_pitch":
    case "encoding":
      return 3;
    case "ready":
      return 4;
    default:
      return -1;
  }
}

function formatEta(etaSec: number | null): string | null {
  if (etaSec === null || !Number.isFinite(etaSec) || etaSec < 0) return null;
  if (etaSec < 1) return "gleich fertig";
  return `ca. ${formatTime(Math.ceil(etaSec))} verbleibend`;
}

function Waiting({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center gap-4">
      <SpinnerIcon width={28} height={28} className="animate-spin text-accent" />
      <p className="text-sm text-muted">{children}</p>
    </div>
  );
}

function ErrorText({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="error-panel w-full text-left [overflow-wrap:anywhere]">
      {children}
    </div>
  );
}

function Failure({
  title,
  message,
  retryLabel,
  retrying = false,
  onRetry,
  secondLabel,
  onSecond,
}: {
  title: string;
  message: string;
  retryLabel: string;
  retrying?: boolean;
  onRetry: () => void;
  secondLabel: string;
  onSecond: () => void;
}) {
  return (
    <>
      <h2 className={styles.heroTitle}>{title}</h2>
      <ErrorText>{message}</ErrorText>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <button type="button" onClick={onRetry} disabled={retrying} className={styles.ctaPrimary}>
          {retrying ? <SpinnerIcon width={16} height={16} className="animate-spin" /> : <RefreshIcon width={16} height={16} />}
          {retryLabel}
        </button>
        <button type="button" onClick={onSecond} className="action-secondary min-h-11 px-4 text-sm">
          {secondLabel}
        </button>
      </div>
    </>
  );
}

function TrackSummary({ track, children }: { track: Track; children?: ReactNode }) {
  return (
    <div className={styles.heroTrackRow}>
      <Cover src={track.cover} className={styles.heroCover} eager />
      <div className="min-w-0 flex-1">
        <p className="font-display truncate text-lg font-bold">{track.title}</p>
        <p className="truncate text-sm text-muted">{trackArtistLabel(track)}</p>
      </div>
      {children}
    </div>
  );
}

function Preparing({ track, karaoke }: { track: Track; karaoke: UseKaraokeResult }) {
  const { status } = karaoke;
  if (!status) throw new Error("Der Karaoke-Status der laufenden Vorbereitung fehlt.");
  const queued = status.status === "queued";
  const activeStep = stepIndexForStage(status.stage);
  const percent = Math.max(0, Math.min(100, Math.round((status.progress || 0) * 100)));
  return (
    <>
      <h2 className={styles.heroTitle}>Song wird vorbereitet</h2>
      <TrackSummary track={track}>
        <span className="font-mono text-sm font-bold text-accent tabular-nums">{percent}%</span>
      </TrackSummary>
      <ol className={styles.stepList} aria-label="Fortschrittsschritte">
        {PIPELINE_STEPS.map((label, index) => {
          const state = activeStep > index ? "done" : activeStep === index ? "active" : "pending";
          return (
            <li key={label} className={styles.stepItem} data-state={state} aria-current={state === "active" ? "step" : undefined}>
              <span className={styles.stepNum}>{state === "done" ? <CheckIcon width={13} height={13} /> : index + 1}</span>
              <span className="font-semibold">{label}</span>
            </li>
          );
        })}
      </ol>
      <div className={styles.progressTrack} role="progressbar" aria-label="Vorbereitung" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className={styles.progressBar} style={{ width: `${Math.max(4, percent)}%` }} />
      </div>
      <div className={styles.progressMeta}>
        <span>{status.detail || (queued ? "In der Warteschlange…" : "Verarbeitung läuft…")}</span>
        <span className="shrink-0">{formatEta(status.eta_s) ?? (queued ? "Andere Songs sind zuerst dran" : "Restzeit wird berechnet…")}</span>
      </div>
      {karaoke.error && <ErrorText>{karaoke.error}</ErrorText>}
      <button type="button" onClick={() => void karaoke.cancel()} disabled={karaoke.isCancelling} className="action-secondary min-h-11 px-5 text-sm">
        {karaoke.isCancelling ? "Wird abgebrochen…" : "Abbrechen"}
      </button>
    </>
  );
}

function NotPrepared({ track, karaoke }: { track: Track; karaoke: UseKaraokeResult }) {
  return (
    <>
      <TrackSummary track={track} />
      <p className={styles.heroDesc}>
        Dieser Song muss einmal vorbereitet werden. Dabei wird der Gesang von der Begleitung getrennt, der Text Wort für Wort
        an die Musik angepasst und die Melodie erkannt. Beim Singen siehst du dann, ob du den Ton triffst.
      </p>
      {karaoke.error && <ErrorText>{karaoke.error}</ErrorText>}
      <button type="button" onClick={() => void karaoke.prepare(false)} disabled={karaoke.isSubmitting} className={styles.ctaPrimary}>
        {karaoke.isSubmitting ? <SpinnerIcon width={18} height={18} className="animate-spin" /> : <MicrophoneIcon width={18} height={18} />}
        {karaoke.isSubmitting ? "Vorbereitung wird gestartet…" : "Song vorbereiten"}
      </button>
    </>
  );
}

function StatusContent({
  track,
  karaoke,
  engine,
  onReloadStems,
}: {
  track: Track;
  karaoke: UseKaraokeResult;
  engine: StemEngineState;
  onReloadStems: () => void;
}) {
  const { status, error, payload } = karaoke;
  if (karaoke.isCheckingStatus && !status) return <Waiting>Karaoke für „{track.title}“ wird geprüft…</Waiting>;
  if (status?.status === "queued" || status?.status === "preparing") return <Preparing track={track} karaoke={karaoke} />;
  if (status?.status === "failed" || (!status && error)) {
    return (
      <Failure
        title={status ? "Vorbereitung fehlgeschlagen" : "Karaoke-Status nicht verfügbar"}
        message={status?.error || error || "Der Server hat keine Ursache für den Fehler genannt."}
        retryLabel={status ? "Erneut vorbereiten" : "Erneut prüfen"}
        retrying={karaoke.isSubmitting}
        onRetry={() => void (status ? karaoke.prepare(true) : karaoke.refresh())}
        secondLabel={status ? "Status prüfen" : "Neu vorbereiten"}
        onSecond={() => void (status ? karaoke.refresh() : karaoke.prepare(true))}
      />
    );
  }
  if (!status || status.status === "not_prepared") return <NotPrepared track={track} karaoke={karaoke} />;
  const loadError = error || engine.error || (engine.status === "error" ? "Die Audiospuren konnten nicht dekodiert werden." : null);
  if (loadError) {
    return (
      <Failure
        title="Song konnte nicht geladen werden"
        message={loadError}
        retryLabel="Erneut laden"
        onRetry={() => (payload ? onReloadStems() : void karaoke.refresh())}
        secondLabel="Neu vorbereiten"
        onSecond={() => void karaoke.prepare(true)}
      />
    );
  }
  return <Waiting>{payload ? "Begleitung und Gesang werden geladen…" : "Songtext und Melodie werden geladen…"}</Waiting>;
}

/** Everything the stage shows before a song can be sung: checking, preparing, failed, not prepared, loading. */
export default function StageStatus({ queueButton, ...content }: Parameters<typeof StatusContent>[0] & { queueButton: ReactNode }) {
  return (
    <>
      <div className={styles.stateTopBar}>{queueButton}</div>
      <div className={styles.centerState}>
        <div className={styles.heroCard}>
          <StatusContent {...content} />
        </div>
      </div>
    </>
  );
}
