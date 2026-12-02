import type { PartyState } from "@/types";

type PartyPlayback = Pick<PartyState, "is_playing" | "position_sec" | "playback_updated_at" | "server_time">;

function parseInstant(value: string, field: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`Party ${field} ${JSON.stringify(value)} is not a date`);
  }
  return ms;
}

/**
 * Where the host's current track is now, on the server's clock.
 *
 * `position_sec` is only the baseline the server last stored: it no-ops a
 * host's restatements within the drift tolerance, so while playing it can be
 * minutes old. Extrapolate by the time since `playback_updated_at`, measured
 * in server time (`server_time` when the frame arrived plus local time since),
 * so a skewed browser clock does not shift the position.
 */
export function expectedPartyPosition(party: PartyPlayback, nowMs: number, receivedAtMs: number): number {
  if (!party.is_playing || party.playback_updated_at === null) return party.position_sec;
  const updatedAt = parseInstant(party.playback_updated_at, "playback_updated_at");
  if (typeof party.server_time !== "string" || party.server_time === "") {
    throw new Error("Party frame has no server_time; the Jam position cannot be extrapolated");
  }
  const serverReceivedAt = parseInstant(party.server_time, "server_time");
  const serverNow = serverReceivedAt + Math.max(0, nowMs - receivedAtMs);
  return Math.max(0, party.position_sec + (serverNow - updatedAt) / 1000);
}
