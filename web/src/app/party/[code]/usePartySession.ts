"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useParty } from "@/hooks/useParty";
import { partyStrings } from "@/lib/partyStrings";
import { usePartyStore } from "@/store/party";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import type { PartySettingsUpdate, Track } from "@/types";
import { partyActionStrings } from "../partyActionStrings";
import { leavePartyAndNavigate, partyFailureMessage } from "../requests";

/** Move the id at `from` to position `to`, returning the new ordering. */
function moved(ids: number[], from: number, to: number): number[] {
  const next = [...ids];
  const [id] = next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/**
 * Everything the member party page needs: live state (managed persistently by
 * `PartySessionManager`), joining, leaving/ending, settings, kicking, and
 * serialised queue/playback actions with loud error reporting.
 */
export function usePartySession(code: string) {
  const router = useRouter();
  const {
    party,
    ended,
    endedReason,
    hasLeft,
    isLoading,
    isError,
    error,
    refetch,
    join,
    add,
    remove,
    reorder,
    setCurrent,
    setPlayback,
    updateSettings,
    kickMember,
    savePlaylist,
    transferHost,
    autoDjFill,
    react,
    voteSkip,
    leave,
    end,
  } = useParty(code);
  const listenLocally = usePartyStore((s) => s.listenLocally);
  const setListenLocally = usePartyStore((s) => s.setListenLocally);
  const detached = usePartyStore((s) => s.detached);
  const setDetached = usePartyStore((s) => s.setDetached);
  const retryStream = usePartyStore((s) => s.retryStream);
  const isHost = Boolean(party?.is_host);
  const guestsCanControl = Boolean(party?.guests_can_control);

  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [queuePending, setQueuePending] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [settingsPending, setSettingsPending] = useState(false);
  const [reloading, setReloading] = useState(false);
  const queueBusy = useRef(false);
  const leaveBusy = useRef(false);

  // Join on mount; a failed join gets a visible retry instead of only a toast.
  useEffect(() => {
    if (!code) return;
    let active = true;
    join()
      .then(() => {
        if (active) setJoinError(null);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const message = partyFailureMessage(partyActionStrings.joinFailed, cause);
        setJoinError(message);
        toast.error(message);
      });
    return () => {
      active = false;
    };
  }, [code, join]);

  const retryJoin = async () => {
    setJoining(true);
    try {
      await join();
      setJoinError(null);
    } catch (cause) {
      const message = partyFailureMessage(partyActionStrings.joinFailed, cause);
      setJoinError(message);
      toast.error(message);
    } finally {
      setJoining(false);
    }
  };

  const reload = async () => {
    setReloading(true);
    try {
      await refetch({ throwOnError: true });
      retryStream(code);
    } catch (cause) {
      toast.error(partyFailureMessage(partyActionStrings.loadFailed, cause));
    } finally {
      setReloading(false);
    }
  };

  const leaveParty = async () => {
    if (leaveBusy.current || queueBusy.current) return;
    leaveBusy.current = true;
    setLeaving(true);
    setLeaveError(null);
    try {
      await leavePartyAndNavigate(leave, () => router.push("/"));
    } catch (cause) {
      const message = partyFailureMessage(partyStrings.leaveFailed, cause);
      setLeaveError(message);
      toast.error(message);
    } finally {
      leaveBusy.current = false;
      setLeaving(false);
    }
  };

  const endParty = async () => {
    if (leaveBusy.current || queueBusy.current) return;
    leaveBusy.current = true;
    setLeaving(true);
    setLeaveError(null);
    try {
      await leavePartyAndNavigate(end, () => router.push("/"));
    } catch (cause) {
      const message = partyFailureMessage(partyActionStrings.endFailed, cause);
      setLeaveError(message);
      toast.error(message);
    } finally {
      leaveBusy.current = false;
      setLeaving(false);
    }
  };

  const mutateQueue = async (failure: string, operation: () => Promise<void>, successMessage?: string) => {
    if (queueBusy.current || leaveBusy.current) return;
    queueBusy.current = true;
    setQueuePending(true);
    setQueueError(null);
    try {
      await operation();
      if (successMessage) toast.success(successMessage);
    } catch (cause) {
      const message = partyFailureMessage(failure, cause);
      setQueueError(message);
      toast.error(message);
    } finally {
      queueBusy.current = false;
      setQueuePending(false);
    }
  };

  const saveSettings = async (patch: PartySettingsUpdate, successMessage?: string) => {
    if (settingsPending || leaveBusy.current) return;
    setSettingsPending(true);
    setQueueError(null);
    try {
      await updateSettings(patch);
      if (successMessage) toast.success(successMessage);
    } catch (cause) {
      const message = partyFailureMessage(partyActionStrings.settingsFailed, cause);
      setQueueError(message);
      toast.error(message);
    } finally {
      setSettingsPending(false);
    }
  };

  const kick = async (memberKey: string, name: string) => {
    await mutateQueue(
      partyActionStrings.kickFailed(name),
      () => kickMember(memberKey),
      partyActionStrings.kicked(name),
    );
  };

  const transferHostTo = async (memberKey: string, name: string) => {
    await mutateQueue(
      partyActionStrings.transferFailed(name),
      async () => {
        await transferHost(memberKey);
      },
      partyActionStrings.transferred(name),
    );
  };

  const fillAutoDj = async () => {
    await mutateQueue(
      partyActionStrings.autoDjAddFailed,
      async () => {
        await autoDjFill(5);
      },
      partyActionStrings.autoDjAdded,
    );
  };

  const sendReaction = async (emoji: string) => {
    try {
      await react(emoji);
    } catch (cause) {
      toast.error(partyFailureMessage(partyActionStrings.reactionFailed, cause));
    }
  };

  const castVoteSkip = async () => {
    try {
      const res = await voteSkip();
      if (res.skipped) {
        toast.info(partyActionStrings.skipMajority);
      } else {
        toast.info(partyActionStrings.skipCounted(res.votes.length, res.votes_needed));
      }
    } catch (cause) {
      toast.error(partyFailureMessage(partyActionStrings.skipFailed, cause));
    }
  };

  const savePartyAsPlaylist = async (options: { name?: string; collaborative?: boolean }) => {
    const created = await savePlaylist(options);
    toast.success(partyActionStrings.playlistSaved(created.name));
    return created;
  };

  const togglePlayback = () => {
    if (!party || party.current_index < 0 || party.current_index >= party.tracks.length) return;
    if (detached) setDetached(false);
    if (isHost) {
      usePlayerStore.getState().toggle();
      return;
    }
    const pos = usePlayerStore.getState().currentTime;
    void mutateQueue(partyActionStrings.toggleFailed, () =>
      setPlayback(!party.is_playing, pos),
    );
  };

  const playAt = (index: number, title: string) =>
    mutateQueue(partyActionStrings.playFailed(title), async () => {
      if (detached) setDetached(false);
      await setCurrent(index);
      const shouldStartPlaying = !party?.is_playing;
      if (shouldStartPlaying) {
        await setPlayback(true, 0);
      }
      if (isHost && party && index >= 0 && index < party.tracks.length) {
        const player = usePlayerStore.getState();
        player.setPartyQueue(
          party.tracks.map((pt) => ({
            id: pt.deezer_id,
            title: pt.title,
            artist: pt.artist,
            artist_id: pt.artist_id,
            artists: pt.artists,
            album: pt.album,
            album_id: pt.album_id,
            cover: pt.cover,
            duration_sec: pt.duration_sec,
          })),
          index,
          party.tracks.map((pt) => pt.id),
        );
        if (shouldStartPlaying) player.play();
      }
    });

  const trackIds = party ? party.tracks.map((track) => track.id) : [];

  return {
    party,
    ended,
    endedReason,
    hasLeft,
    detached,
    rejoinPlayback: () => setDetached(false),
    isHost,
    guestsCanControl,
    listenLocally,
    setListenLocally,
    isLoading,
    /** The background refresh or live stream failed while older data is still shown. */
    isStale: isError,
    loadError: error ? partyFailureMessage(partyActionStrings.loadFailed, error) : partyActionStrings.noData,
    reload,
    reloading,
    joinError,
    joining,
    retryJoin,
    leaveParty,
    endParty,
    leaving,
    leaveError,
    queuePending,
    queueError,
    settingsPending,
    /** True while a queue edit or leaving is in flight; disables queue controls. */
    queueLocked: queuePending || leaving,
    addTrack: (track: Track) =>
      mutateQueue(partyActionStrings.addFailed(track.title), () => add(track, "end"), partyActionStrings.added),
    addTrackNext: (track: Track) =>
      mutateQueue(partyActionStrings.addNextFailed(track.title), () => add(track, "next"), partyActionStrings.addedNext),
    playAt,
    nextTrack: () => {
      if (!party || party.current_index + 1 >= party.tracks.length) return;
      const target = party.tracks[party.current_index + 1];
      void mutateQueue(partyActionStrings.playFailed(target.title), () =>
        setCurrent(party.current_index + 1),
      );
    },
    prevTrack: () => {
      if (!party || party.current_index <= 0) return;
      const target = party.tracks[party.current_index - 1];
      void mutateQueue(partyActionStrings.playFailed(target.title), () =>
        setCurrent(party.current_index - 1),
      );
    },
    togglePlayback,
    moveTrack: (from: number, to: number, title: string) =>
      mutateQueue(
        partyActionStrings.moveFailed(title, to < from),
        () => reorder(moved(trackIds, from, to)),
      ),
    removeTrack: (itemId: number, title: string) =>
      mutateQueue(partyActionStrings.removeFailed(title), () => remove(itemId)),
    saveSettings,
    kickMember: kick,
    transferHost: transferHostTo,
    fillAutoDj,
    sendReaction,
    voteSkip: castVoteSkip,
    savePartyAsPlaylist,
  };
}
