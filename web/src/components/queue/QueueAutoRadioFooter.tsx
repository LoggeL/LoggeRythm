"use client";

import Link from "next/link";
import { usePlayerStore, currentTrack } from "@/store/player";
import { resolveQueueTailMode } from "@/lib/autoRadio";
import { useToggleAutoRadio } from "@/hooks/useAutoRadioSetting";
import { useStrings } from "@/hooks/useStrings";
import { RadioIcon, RefreshIcon, SpinnerIcon } from "@/components/icons";
import styles from "@/components/now-playing/fullscreen.module.css";
import { queueStrings } from "./queueStrings";

interface QueueAutoRadioFooterProps {
  offlineOnly?: boolean;
  variant?: "sidebar" | "poster";
  onNavigate?: () => void;
}

/**
 * Footer at the bottom of the queue explaining what happens after the last
 * queued track, showing live loading/error state for Auto-Radio, and offering
 * a quick account-synced switch right in place.
 */
export default function QueueAutoRadioFooter({
  offlineOnly = false,
  variant = "sidebar",
  onNavigate,
}: QueueAutoRadioFooterProps) {
  const strings = useStrings(queueStrings);
  const cur = usePlayerStore(currentTrack);
  const radioActive = usePlayerStore((s) => s.radioActive);
  const autoRadioEnabled = usePlayerStore((s) => s.autoRadioEnabled);
  const autoRadioLoading = usePlayerStore((s) => s.autoRadioLoading);
  const autoRadioError = usePlayerStore((s) => s.autoRadioError);
  const retryAutoRadio = usePlayerStore((s) => s.retryAutoRadio);
  const repeat = usePlayerStore((s) => s.repeat);
  const sleepAfterTrack = usePlayerStore((s) => s.sleepAfterTrack);
  const suppressLocalAudio = usePlayerStore((s) => s.suppressLocalAudio);
  const partyActive = usePlayerStore((s) => s.partyBridge !== null);
  const remoteActive = usePlayerStore((s) => s.remoteBridge !== null);
  const toggleAutoRadio = useToggleAutoRadio();

  const tailMode = resolveQueueTailMode({
    hasCurrentTrack: cur !== null,
    radioActive,
    autoRadioEnabled,
    repeat,
    sleepAfterTrack,
    suppressLocalAudio,
    partyActive,
    remoteActive,
    offlineOnly,
  });

  if (tailMode === null) return null;

  const active = tailMode !== "off";
  const title =
    tailMode === "radio"
      ? strings.radioContinues
      : tailMode === "auto-radio"
        ? autoRadioLoading
          ? strings.autoRadioSearching
          : strings.autoRadioOn
        : strings.autoRadioOff;
  const detail =
    tailMode === "radio"
      ? strings.radioContinuesDetail
      : tailMode === "auto-radio"
        ? strings.autoRadioOnDetail
        : strings.autoRadioOffDetail;

  if (variant === "poster") {
    return (
      <section aria-label={strings.autoRadio} className={styles.autoRadioFooter}>
        <div className={styles.autoRadioRow}>
          <span className={styles.autoRadioGlyph} aria-hidden="true">
            {autoRadioLoading ? (
              <SpinnerIcon width={18} height={18} className="animate-spin motion-reduce:animate-none" />
            ) : (
              <RadioIcon width={18} height={18} />
            )}
          </span>
          <div className={styles.autoRadioCopy}>
            <p className={styles.autoRadioTitle}>{title}</p>
            <p className={styles.autoRadioDetail}>
              {detail}{" "}
              <Link href="/account?tab=playback" onClick={onNavigate} className="underline hover:opacity-80">
                {strings.profileSetting}
              </Link>
            </p>
          </div>
          {tailMode !== "radio" && (
            <button
              type="button"
              role="switch"
              aria-checked={tailMode === "auto-radio"}
              aria-label={strings.autoRadioSwitch}
              disabled={toggleAutoRadio.isPending}
              onClick={() => toggleAutoRadio.mutate(tailMode !== "auto-radio")}
              className={styles.pill}
            >
              {tailMode === "auto-radio" ? strings.on : strings.off}
            </button>
          )}
        </div>
        {autoRadioError && (
          <div role="alert" className={styles.autoRadioError}>
            <span>{autoRadioError}</span>
            <button type="button" onClick={retryAutoRadio} className={styles.pill}>
              <RefreshIcon width={14} height={14} />
              {strings.reload}
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      aria-label={strings.autoRadio}
      className={`mx-2 mt-4 rounded-xl border p-3 transition-colors ${
        active
          ? "border-accent/35 bg-accent/[0.08]"
          : "border-dashed border-border bg-white/[0.02]"
      }`}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg ${
            active ? "bg-accent/18 text-accent-soft" : "bg-white/[0.06] text-muted"
          }`}
        >
          {autoRadioLoading ? (
            <SpinnerIcon width={18} height={18} className="animate-spin motion-reduce:animate-none" />
          ) : (
            <RadioIcon width={18} height={18} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className={`text-sm font-semibold ${active ? "text-foreground" : "text-muted"}`}>
            {title}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            {detail}{" "}
            <Link
              href="/account?tab=playback"
              onClick={onNavigate}
              className="text-foreground/80 underline decoration-hairline underline-offset-2 hover:text-foreground"
            >
              {strings.manageInProfile}
            </Link>
          </p>
        </div>
        {tailMode !== "radio" && (
          <button
            type="button"
            role="switch"
            aria-checked={tailMode === "auto-radio"}
            aria-label={strings.autoRadioSwitch}
            disabled={toggleAutoRadio.isPending}
            onClick={() => toggleAutoRadio.mutate(tailMode !== "auto-radio")}
            className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
              tailMode === "auto-radio"
                ? "border-accent bg-accent"
                : "border-border bg-white/[0.08]"
            }`}
          >
            <span
              className={`h-5 w-5 rounded-full shadow-sm transition-transform ${
                tailMode === "auto-radio"
                  ? "translate-x-[22px] bg-on-accent"
                  : "translate-x-[3px] bg-foreground"
              }`}
            />
          </button>
        )}
      </div>
      {autoRadioError && (
        <div role="alert" className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-2 text-xs text-danger">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{autoRadioError}</span>
          <button
            type="button"
            onClick={retryAutoRadio}
            className="action-secondary min-h-8 gap-1 px-2.5 text-xs"
          >
            <RefreshIcon width={13} height={13} />
            {strings.reload}
          </button>
        </div>
      )}
    </section>
  );
}
