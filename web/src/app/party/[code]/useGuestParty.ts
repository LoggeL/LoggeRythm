"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { expectedPartyPosition } from "@/lib/partyPosition";
import { openPartyStream, type PartyLiveState } from "@/lib/partySocket";
import { partyStrings } from "@/lib/partyStrings";
import { toast } from "@/store/toast";
import type { Track } from "@/types";
import { partyActionStrings } from "../partyActionStrings";
import { partyFailureMessage } from "../requests";

export type GuestPhase =
  | { kind: "checking" }
  | { kind: "nickname" }
  /** `receivedAt` is Date.now() when `party` arrived, to extrapolate its position. */
  | { kind: "joined"; party: PartyLiveState; receivedAt: number }
  | { kind: "left" }
  | { kind: "ended"; reason: string }
  | { kind: "error"; message: string };

/** Move the id at `from` to position `to`, returning the new ordering. */
function moved(ids: number[], from: number, to: number): number[] {
  const next = [...ids];
  const [id] = next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** Read the party with this browser's guest cookie; only a 401 asks for a nickname. */
async function readPhase(code: string): Promise<GuestPhase> {
  try {
    const party = await api.getParty(code);
    if (party.ended) {
      return { kind: "ended", reason: partyActionStrings.guestEnded };
    }
    return { kind: "joined", party, receivedAt: Date.now() };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) return { kind: "nickname" };
    return { kind: "error", message: partyFailureMessage(partyActionStrings.loadFailed, cause) };
  }
}

/**
 * Anonymous participation in a Jam. The guest token is an HttpOnly cookie
 * scoped to this party's API path, so a reload simply reads the party again;
 * only a 401 asks for a nickname. Live updates come from the same SSE stream
 * members use, and stored-track icons come from `/api/party/{code}/cached-tracks`
 * plus live `PartyTrack.is_stored` flags.
 */
export function useGuestParty(code: string) {
  const [phase, setPhase] = useState<GuestPhase>({ kind: "checking" });
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [queuePending, setQueuePending] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [cachedIds, setCachedIds] = useState<Set<string>>(() => new Set());
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamRetry, setStreamRetry] = useState(0);
  const busy = useRef(false);
  const exiting = useRef(false);

  useEffect(() => {
    let active = true;
    void readPhase(code).then((next) => {
      if (active) setPhase(next);
    });
    return () => {
      active = false;
    };
  }, [code]);

  const loadPartyCachedTracks = useCallback(async () => {
    try {
      const res = await api.partyCachedTracks(code);
      if (!Array.isArray(res.ids)) {
        throw new Error(partyActionStrings.cachedTracksInvalid);
      }
      setCacheError(null);
      setCachedIds((prev) => {
        const next = new Set(prev);
        for (const id of res.ids) next.add(String(id));
        return next;
      });
    } catch (cause) {
      const message = partyFailureMessage(partyActionStrings.cachedTracksFailed, cause);
      setCacheError(message);
      toast.error(message);
    }
  }, [code]);

  const reload = async () => {
    setPhase({ kind: "checking" });
    setPhase(await readPhase(code));
  };

  const joined = phase.kind === "joined";
  const singing = phase.kind === "joined" && !!phase.party.karaoke;
  const receiveKaraoke = useCallback((party: PartyLiveState) => {
    const receivedAt = Date.now();
    setPhase(prev => {
      if (prev.kind !== "joined" || prev.party.code !== party.code) return prev;
      if (prev.party.karaoke && party.karaoke && prev.party.karaoke.revision > party.karaoke.revision) return prev;
      return { kind: "joined", party, receivedAt };
    });
  }, []);
  useEffect(() => {
    if (!joined || leaving) return;
    let cancelled = false;
    if (!singing) void api
      .partyCachedTracks(code)
      .then((res) => {
        if (cancelled) return;
        if (!Array.isArray(res.ids)) {
          throw new Error(partyActionStrings.cachedTracksInvalid);
        }
        setCacheError(null);
        setCachedIds((prev) => {
          const next = new Set(prev);
          for (const id of res.ids) next.add(String(id));
          return next;
        });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        const message = partyFailureMessage(partyActionStrings.cachedTracksFailed, cause);
        setCacheError(message);
        toast.error(message);
      });
    const dispose = openPartyStream(code, (party) => {
      // A voluntary leave can trigger the member update before the HTTP response.
      if (cancelled || exiting.current) return;
      if (party.ended) {
        const reason = partyStrings.endedByHost;
        toast.info(reason);
        setPhase({ kind: "ended", reason });
        return;
      }
      const hasKeys = party.members.length > 0 && party.members.every((m) => Boolean(m.key));
      if (hasKeys && party.viewer_key && !party.members.some((m) => m.key === party.viewer_key)) {
        const reason = partyStrings.removedByHost;
        toast.error(reason);
        setPhase({ kind: "ended", reason });
        return;
      }
      if (party.karaoke) {
        receiveKaraoke(party);
        return;
      }
      const newlyStored = party.tracks
        .filter((track) => track.is_stored || track.load_state === "ready")
        .map((track) => String(track.deezer_id));
      if (newlyStored.length > 0) {
        setCachedIds((prev) => {
          if (newlyStored.every((id) => prev.has(id))) return prev;
          const next = new Set(prev);
          for (const id of newlyStored) next.add(id);
          return next;
        });
      }
      setPhase({ kind: "joined", party, receivedAt: Date.now() });
    }, {
      onStatus: (status, message) => {
        if (!cancelled) setStreamError(status === "error" ? message : null);
      },
    });
    return () => {
      cancelled = true;
      dispose();
    };
  }, [code, joined, leaving, singing, receiveKaraoke, streamRetry]);

  const join = async (nickname: string) => {
    setJoining(true);
    setJoinError(null);
    try {
      const party = await api.joinPartyAsGuest(code, nickname);
      setPhase({ kind: "joined", party, receivedAt: Date.now() });
    } catch (cause) {
      setJoinError(partyFailureMessage(partyActionStrings.guestJoinFailed, cause));
    } finally {
      setJoining(false);
    }
  };

  const mutate = async (failure: string, operation: () => Promise<void>, success?: string) => {
    if (busy.current) return;
    busy.current = true;
    setQueuePending(true);
    setQueueError(null);
    try {
      await operation();
      if (success) toast.success(success);
    } catch (cause) {
      const message = partyFailureMessage(failure, cause);
      setQueueError(message);
      toast.error(message);
    } finally {
      busy.current = false;
      setQueuePending(false);
    }
  };

  const leave = async () => {
    if (busy.current) return;
    busy.current = true;
    exiting.current = true;
    setLeaving(true);
    try {
      await api.leaveParty(code);
      setPhase({ kind: "left" });
    } catch (cause) {
      toast.error(partyFailureMessage(partyStrings.leaveFailed, cause));
    } finally {
      busy.current = false;
      exiting.current = false;
      setLeaving(false);
    }
  };

  const party = phase.kind === "joined" ? phase.party : null;
  const partyReceivedAt = phase.kind === "joined" ? phase.receivedAt : 0;
  const trackIds = party ? party.tracks.map((track) => track.id) : [];

  return {
    phase,
    receiveKaraoke,
    cachedIds,
    cacheError,
    streamError,
    retryStream: () => setStreamRetry((attempt) => attempt + 1),
    retryCache: loadPartyCachedTracks,
    reload,
    join,
    joining,
    joinError,
    queuePending,
    queueError,
    queueLocked: queuePending || leaving,
    leaving,
    leave,
    rejoin: () => setPhase({ kind: "nickname" }),
    addTrack: (track: Track) =>
      mutate(partyActionStrings.addFailed(track.title), () => api.partyAddTrack(code, track, "end"), partyActionStrings.added),
    addTrackNext: (track: Track) =>
      mutate(partyActionStrings.addNextFailed(track.title), () => api.partyAddTrack(code, track, "next"), partyActionStrings.addedNext),
    removeTrack: (itemId: number, title: string) =>
      mutate(partyActionStrings.removeFailed(title), () => api.partyRemoveTrack(code, itemId)),
    playAt: (index: number, title: string) =>
      mutate(partyActionStrings.playFailed(title), async () => {
        await api.partySetCurrent(code, index);
        if (!party?.is_playing) {
          await api.partyPatchPlayback(code, true, 0);
        }
      }),
    moveTrack: (from: number, to: number, title: string) =>
      mutate(
        partyActionStrings.moveFailed(title, to < from),
        () => api.partyReorder(code, moved(trackIds, from, to)),
      ),
    togglePlayback: () => {
      if (!party || party.current_index < 0 || party.current_index >= party.tracks.length) return;
      // party.position_sec is the server's stored baseline, which can be minutes
      // old while playing: send where the song is now, or pausing rewinds everyone.
      void mutate(partyActionStrings.toggleFailed, () =>
        api.partyPatchPlayback(
          code,
          !party.is_playing,
          expectedPartyPosition(party, Date.now(), partyReceivedAt),
        ),
      );
    },
    nextTrack: () => {
      if (!party || party.current_index + 1 >= party.tracks.length) return;
      const target = party.tracks[party.current_index + 1];
      void mutate(partyActionStrings.playFailed(target.title), () =>
        api.partySetCurrent(code, party.current_index + 1),
      );
    },
    prevTrack: () => {
      if (!party || party.current_index <= 0) return;
      const target = party.tracks[party.current_index - 1];
      void mutate(partyActionStrings.playFailed(target.title), () =>
        api.partySetCurrent(code, party.current_index - 1),
      );
    },
  };
}
