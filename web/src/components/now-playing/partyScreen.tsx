"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { QRCodeSVG } from "qrcode.react";
import { usePartyStore } from "@/store/party";
import { useUiModalsStore } from "@/store/uiModals";
import { reactionLeftPct } from "@/lib/poster";
import type { PartyReaction } from "@/types";
import styles from "./fullscreen.module.css";

/** What a poster needs when it runs on a screen for a room. */

const IDLE_MS = 3_000;

/** Hides the chrome and cursor after a few seconds without input. */
export function useIdleChrome(active: boolean): boolean {
  const idle = useUiModalsStore((s) => s.cinemaIdle);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const bump = () => {
      useUiModalsStore.getState().setCinemaIdle(false);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => useUiModalsStore.getState().setCinemaIdle(true), IDLE_MS);
    };
    bump();
    window.addEventListener("pointermove", bump);
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    return () => {
      window.removeEventListener("pointermove", bump);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [active]);
  return active && idle;
}

const subscribeMinute = (listener: () => void) => {
  const id = window.setInterval(listener, 5_000);
  return () => window.clearInterval(id);
};
const clockNow = () => new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
const clockOnServer = () => "";

export function Clock() {
  const now = useSyncExternalStore(subscribeMinute, clockNow, clockOnServer);
  return <time className={styles.clock}>{now}</time>;
}

/**
 * Keeps the display from sleeping while `active`. Returns why it could not,
 * so the screen can say so instead of going dark mid-party without a word.
 */
export function useScreenAwake(active: boolean): string | null {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const request = async () => {
      if (document.visibilityState !== "visible") return;
      if (!("wakeLock" in navigator)) {
        setProblem("Dieser Browser kann den Bildschirm nicht wach halten.");
        return;
      }
      try {
        const next = await navigator.wakeLock.request("screen");
        if (cancelled) await next.release();
        else {
          lock = next;
          setProblem(null);
        }
      } catch (cause) {
        setProblem(`Bildschirm kann einschlafen: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    };
    void request();
    // The browser drops the lock whenever the tab is hidden.
    document.addEventListener("visibilitychange", request);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", request);
      void lock?.release();
    };
  }, [active]);
  return active ? problem : null;
}

/** Who put the playing track into the Jam, if it is the Jam that is playing. */
export function useAddedBy(trackId: string): string | null {
  return usePartyStore((s) => {
    if (!s.active || s.detached || !s.party) return null;
    const entry = s.party.tracks[s.party.current_index];
    return entry && String(entry.deezer_id) === trackId ? entry.added_by : null;
  });
}

/** The running Jam's invitation, or null outside a Jam. */
export function useJamLink(): { code: string; url: string } | null {
  const code = usePartyStore((s) => (s.active ? s.code : null));
  if (!code || typeof window === "undefined") return null;
  return { code, url: new URL(`/party/${encodeURIComponent(code)}`, window.location.origin).toString() };
}

/** The QR sticker on the sleeve: guests scan it and add songs. */
export function JamSticker({ code, url }: { code: string; url: string }) {
  return (
    <aside className={styles.sticker} aria-label={`Jam beitreten mit dem Code ${code}`}>
      <QRCodeSVG value={url} level="M" bgColor="#ffffff" fgColor="#0b0a0d" className={styles.qr} />
      <p>
        Scannen und Songs wünschen
        <strong>{code}</strong>
      </p>
    </aside>
  );
}

const REACTION_MS = 3_400;

/** Reactions guests send from their phones, stamped onto the poster. */
export function Reactions({ latest }: { latest: PartyReaction | null }) {
  // Reactions older than this view are not replayed.
  const seen = useRef(latest?.id ?? null);
  const timers = useRef(new Set<number>());
  const [stamps, setStamps] = useState<{ id: string; emoji: string; sender: string }[]>([]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((id) => window.clearTimeout(id));
  }, []);

  useEffect(() => {
    if (!latest || latest.id === seen.current) return;
    seen.current = latest.id;
    const later = (run: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        timers.current.delete(id);
        run();
      }, ms);
      timers.current.add(id);
    };
    later(() => setStamps((all) => [...all.slice(-9), { id: latest.id, emoji: latest.emoji, sender: latest.member_name }]), 0);
    later(() => setStamps((all) => all.filter((stamp) => stamp.id !== latest.id)), REACTION_MS);
  }, [latest]);

  return (
    <div className={styles.reactions} aria-live="polite">
      {stamps.map((stamp) => (
        <p key={stamp.id} style={{ left: `${reactionLeftPct(stamp.id)}%` }}>
          <span>{stamp.emoji}</span>
          {stamp.sender}
        </p>
      ))}
    </div>
  );
}
