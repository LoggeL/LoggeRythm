import type { QueryClient } from "@tanstack/react-query";
import { readLocalJsonSnapshot, writeLocalJsonValue } from "@/hooks/useLocalJson";
import { accountStorageKey } from "@/lib/accountStorage";
import { api } from "@/lib/api";
import { privateSessionMutationKey } from "@/lib/playbackSettings";
import { privateSessionRemainingMs } from "@/lib/privateSession";
import { assertStoredTracks, currentTrack, usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import type { PlaybackSettings, Track, User } from "@/types";
import { userMessage } from "@/lib/userMessage";

const RECENT_MAX = 30;
const EMPTY_RECENT: Track[] = [];

export function getRecentTracks(userId: string): Track[] {
  const key = accountStorageKey("sf_recent_tracks", userId);
  const list = readLocalJsonSnapshot(key, EMPTY_RECENT);
  assertStoredTracks(key, list, "Eine Liste zuletzt gehörter Titel");
  return list;
}

export function pushRecent(userId: string, track: Track): void {
  const key = accountStorageKey("sf_recent_tracks", userId);
  assertStoredTracks(key, [track], "Eine Liste zuletzt gehörter Titel");
  const list = getRecentTracks(userId);
  const next = [track, ...list.filter((t) => t.id !== track.id)].slice(0, RECENT_MAX);
  writeLocalJsonValue(key, next);
}

/**
 * Keep a stable per-play-occurrence Idempotency-Key across retries so a
 * timed-out `POST /api/me/plays` never double-counts when retried.
 */
export function resolvePlayIdempotencyKey(
  existing: { occurrence: string; key: string } | null,
  occurrence: string,
  createKey: () => string,
): { occurrence: string; key: string } {
  if (existing && existing.occurrence === occurrence) return existing;
  return { occurrence, key: createKey() };
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `play-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * One recorder per mounted pair of audio decks. Only the active deck's native
 * playing event (or its clock tick after a crossfade) confirms actual playback.
 * Repeated ticks and pause/resume do not add another history entry.
 */
export function createPlayRecorder(client: QueryClient) {
  const initial = usePlayerStore.getState();
  const owner = initial.accountId;
  // A restored queue resumes an occurrence that was counted before the reload.
  let recorded = currentTrack(initial);
  let recordedPartyItem = initial.partyQueueItemIds[initial.index];
  let occurrence = 0;
  let pending: { occurrence: string; key: string } | null = null;
  let retry = false;
  let announcedOffline = false;
  return (trackId: string, event: "playing" | "timeupdate") => {
    const state = usePlayerStore.getState();
    if (owner === null || state.accountId !== owner || !state.isPlaying ||
        state.suppressLocalAudio || state.remoteBridge || state.karaokeAudioOwned) return;
    const track = currentTrack(state);
    if (!track || track.id !== trackId) return;
    // A replay at the same position is a new queue object. Reordering the
    // queue keeps that object, while Jam snapshots keep the server entry ID.
    const partyItem = state.partyQueueItemIds[state.index];
    const sameEntry = recorded === track ||
      (partyItem !== undefined && partyItem === recordedPartyItem && recorded?.id === track.id);
    if (sameEntry) {
      recordedPartyItem = partyItem;
      recorded = track;
      if (event !== "playing" || !retry) return;
    }

    const me = client.getQueryData<User | null>(["me"]);
    if (!me?.is_approved || String(me.id) !== owner) return;
    const settings = client.getQueryState<PlaybackSettings>(["playback-settings"]);
    // The settings request may still be in flight on the first play. The next
    // clock tick rechecks it without making a speculative local history write.
    if (!settings || settings.status === "pending") return;
    if (!sameEntry) {
      occurrence += 1;
      pending = null;
      recorded = track;
      recordedPartyItem = partyItem;
    }
    retry = false;
    if (settings.status === "error") {
      if (!settings.error) throw new Error("Privatsphäre nicht prüfbar: Fehlerdetails der Wiedergabeeinstellungen fehlen.");
      toast.error(`Hörverlauf nicht gespeichert. Privatsphäre konnte nicht geprüft werden: ${userMessage(settings.error)}`);
      return;
    }
    if (!settings.data) throw new Error("Privatsphäre nicht prüfbar: Wiedergabeeinstellungen fehlen.");
    // Protect the time between clicking "Private Sitzung" and the server's
    // response. A slow PATCH must not expose the first song in local history.
    const startingPrivate = client.isMutating({
      mutationKey: privateSessionMutationKey(owner),
      predicate: (mutation) => mutation.state.variables === true,
    }) > 0;
    if (startingPrivate || privateSessionRemainingMs(settings.data.private_session_until, Date.now()) !== null) {
      // Mark the occurrence as handled even if the session expires mid-song.
      pending = null;
      return;
    }

    if (pending === null) pushRecent(owner, track);
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      // Offline listening is local to this account. Never replay old plays on
      // reconnect, when the account or its privacy settings may have changed.
      if (!announcedOffline) toast.info("Du bist offline. Dein Hörverlauf bleibt auf diesem Gerät.");
      announcedOffline = true;
      pending = null;
      return;
    }
    announcedOffline = false;
    const request = resolvePlayIdempotencyKey(pending, String(occurrence), generateIdempotencyKey);
    pending = request;
    api.recordPlay(track, request.key).then(() => {
      if (pending === request) pending = null;
    }).catch((error: unknown) => {
      if (pending === request) retry = true;
      if (usePlayerStore.getState().accountId === owner) {
        toast.error(`Hörverlauf konnte nicht gespeichert werden: ${userMessage(error)}`);
      }
    });
  };
}
