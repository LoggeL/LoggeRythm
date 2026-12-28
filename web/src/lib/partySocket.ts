"use client";

import { api } from "@/lib/api";
import { createToastSlot } from "@/store/toast";
import type { PartyState } from "@/types";

export type PartyLiveState = PartyState;

export type PartyStreamStatus = "connecting" | "live" | "reconnecting" | "error";

export async function patchPartyPlayback(
  code: string,
  isPlaying: boolean,
  positionSec: number,
): Promise<void> {
  await api.partyPatchPlayback(code, isPlaying, positionSec);
}

/** Validate an incoming SSE PartyState frame loudly instead of accepting corrupt data. */
function parsePartyFrame(raw: string): PartyLiveState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error("Die Jam hat eine ungültige Aktualisierung gesendet.", { cause });
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as Record<string, unknown>).code !== "string" ||
    !Array.isArray((parsed as Record<string, unknown>).tracks) ||
    !Array.isArray((parsed as Record<string, unknown>).members)
  ) {
    throw new Error("In der Jam-Aktualisierung fehlen der Code, die Titel oder die Teilnehmer.");
  }
  return parsed as PartyLiveState;
}

/**
 * Open an SSE connection to the party event stream. Returns a disposer that
 * closes the stream. Connection drops and frame parse failures are surfaced
 * loudly via callbacks and toasts so broken live sync is never hidden.
 */
export function openPartyStream(
  code: string,
  onState: (state: PartyLiveState) => void,
  options?: {
    onStatus?: (status: PartyStreamStatus, error: string | null) => void;
    onFrameError?: (error: Error) => void;
  },
): () => void {
  const url = `/api/party/${encodeURIComponent(code)}/events`;
  const source = new EventSource(url);
  const notice = createToastSlot();
  let problem: string | null = null;
  options?.onStatus?.("connecting", null);

  // HTTP 200 and a keepalive can precede another immediate disconnect.
  // Only a valid state for this Jam confirms that live sync works again.
  source.onmessage = (ev: MessageEvent<string>) => {
    let state: PartyLiveState;
    try {
      state = parsePartyFrame(ev.data);
      if (state.code.toUpperCase() !== code.toUpperCase()) {
        throw new Error("Die Aktualisierung gehört zu einer anderen Jam.");
      }
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      options?.onStatus?.("error", error.message);
      options?.onFrameError?.(error);
      notice.show(error.message, "error");
      problem = error.message;
      throw error;
    }
    onState(state);
    if (state.ended) return;
    options?.onStatus?.("live", null);
    if (problem) {
      problem = null;
      notice.show("Live-Verbindung zur Jam wiederhergestellt.", "success");
    }
  };

  source.onerror = () => {
    const closed = source.readyState === EventSource.CLOSED;
    const message = closed
      ? "Live-Verbindung zur Jam wurde beendet."
      : "Live-Verbindung zur Jam unterbrochen. Neuer Versuch läuft…";
    options?.onStatus?.(closed ? "error" : "reconnecting", message);
    if (message !== problem) {
      problem = message;
      notice.show(message, "error");
    }
  };

  return () => {
    notice.clear();
    source.onmessage = null;
    source.onerror = null;
    source.close();
  };
}
