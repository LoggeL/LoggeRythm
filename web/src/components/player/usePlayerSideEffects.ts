"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePlayerStore, currentTrack } from "@/store/player";
import {
  AUTO_RADIO_BATCH_SIZE,
  pickAutoRadioBatch,
  selectAutoRadioSeed,
  shouldFetchAutoRadio,
  stampAutoRadioTracks,
} from "@/lib/autoRadio";
import { readRadioBatch } from "@/lib/radioRecovery";
import { useConnectStore } from "@/store/connect";
import { useUiModalsStore } from "@/store/uiModals";
import { openAddToPlaylist } from "@/store/addToPlaylist";
import { savePlayerSession } from "@/store/accountSession";
import { createPlayRecorder } from "@/store/playHistory";
import { api } from "@/lib/api";
import { readLivePlaybackClock } from "@/lib/playbackClock";
import { useMe } from "@/hooks/useAuth";
import { useLikedTrack, useToggleLike } from "@/hooks/useLibrary";
import { trackArtistLabel } from "@/lib/trackArtists";
import { toast } from "@/store/toast";
import { userMessage } from "@/lib/userMessage";
import { playerStrings } from "./playerStrings";
import { sleepTimerStrings } from "./sleepTimerStrings";

function usePlayerSession() {
  const userId = usePlayerStore((state) => state.accountId);
  useEffect(() => {
    if (userId === null) return;
    const save = () => savePlayerSession(userId);
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", saveWhenHidden);
    };
  }, [userId]);
}

/**
 * Automatic radio & explicit song-radio top-up:
 * - Syncs the user's profile Auto-Radio setting from `/api/me/settings`.
 * - Whenever the queue runs low (≤ 2 upcoming tracks) or playback reaches the
 *   tail waiting for suggestions, appends ~5 similar tracks so playback never
 *   falls into unintended silence.
 * - Fails loudly with an error toast and retry state; never fails silently.
 */
function useAutoRadio(offlineOnly: boolean) {
  const { data: me } = useMe();
  const settingsQuery = useQuery({
    queryKey: ["playback-settings"],
    queryFn: api.settings,
    enabled: !offlineOnly && Boolean(me?.is_approved),
    staleTime: 5 * 60_000,
  });
  const settings = settingsQuery.data;
  const settingsLoaded = !me?.is_approved || settings !== undefined;
  const settingsAutoRadio = settings?.auto_radio_enabled !== false;

  useEffect(() => {
    usePlayerStore.getState()._setAutoRadioOffline(offlineOnly);
  }, [offlineOnly]);

  useEffect(() => {
    if (settings !== undefined) {
      usePlayerStore.getState().syncAutoRadioEnabled(settingsAutoRadio);
    }
  }, [settings, settingsAutoRadio]);

  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const suppressLocalAudio = usePlayerStore((s) => s.suppressLocalAudio);
  const partyActive = usePlayerStore((s) => s.partyBridge !== null);
  const remoteActive = usePlayerStore((s) => s.remoteBridge !== null);
  const repeat = usePlayerStore((s) => s.repeat);
  const sleepAfterTrack = usePlayerStore((s) => s.sleepAfterTrack);
  const radioActive = usePlayerStore((s) => s.radioActive);
  const radioSession = usePlayerStore((s) => s.radioSession);
  const autoRadioEnabled = usePlayerStore((s) => s.autoRadioEnabled);
  const awaitingAutoRadio = usePlayerStore((s) => s.awaitingAutoRadio);
  const retryNonce = usePlayerStore((s) => s.autoRadioRetryNonce);

  const accountId = usePlayerStore((s) => s.accountId);
  const approvedId = me?.is_approved ? String(me.id) : null;
  const inFlight = useRef<{ key: string; abort: AbortController } | null>(null);
  useEffect(() => () => {
    inFlight.current?.abort.abort();
    inFlight.current = null;
  }, []);
  const failedKey = useRef<string | null>(null);
  const seed = selectAutoRadioSeed(queue, index, radioActive);
  const seedId = seed ? String(seed.id) : null;
  const seedTitle = seed?.title ?? "";
  const queueLen = queue.length;

  useEffect(() => {
    if (!radioActive && settingsQuery.isError && awaitingAutoRadio) {
      const detail = userMessage(settingsQuery.error);
      const message = playerStrings.engine.autoRadioSettingFailed(detail);
      usePlayerStore.getState()._setAutoRadioStatus({ loading: false, error: message });
      toast.error(message);
    }
  }, [radioActive, settingsQuery.isError, settingsQuery.error, awaitingAutoRadio]);

  useEffect(() => {
    const eligibleInput = {
      index,
      queueLength: queueLen,
      radioActive,
      autoRadioEnabled,
      repeat,
      sleepAfterTrack,
      suppressLocalAudio,
      partyActive,
      remoteActive,
      offlineOnly,
    };
    if (!seedId || !accountId || accountId !== approvedId ||
        (!radioActive && !settingsLoaded) ||
        !shouldFetchAutoRadio({ ...eligibleInput, awaitingAutoRadio })) {
      if (inFlight.current) {
        inFlight.current.abort.abort();
        inFlight.current = null;
        usePlayerStore.getState()._setAutoRadioStatus({ loading: false });
      }
      return;
    }

    const mode = radioActive ? "radio" : "auto";
    const attemptKey = JSON.stringify([accountId, radioSession, mode, seedId, queueLen, retryNonce]);
    if (inFlight.current?.key === attemptKey || failedKey.current === attemptKey) return;

    inFlight.current?.abort.abort();
    const abort = new AbortController();
    inFlight.current = { key: attemptKey, abort };
    usePlayerStore.getState()._setAutoRadioStatus({ loading: true, error: null });

    const stillEligible = () => {
      const state = usePlayerStore.getState();
      if (abort.signal.aborted || state.accountId !== accountId || state.radioSession !== radioSession ||
          state.autoRadioRetryNonce !== retryNonce || state.radioActive !== radioActive ||
          state.queue.length !== queueLen ||
          String(selectAutoRadioSeed(state.queue, state.index, state.radioActive)?.id) !== seedId) return false;
      return shouldFetchAutoRadio({
        index: state.index,
        queueLength: state.queue.length,
        radioActive: state.radioActive,
        autoRadioEnabled: state.autoRadioEnabled,
        repeat: state.repeat,
        sleepAfterTrack: state.sleepAfterTrack,
        suppressLocalAudio: state.suppressLocalAudio,
        partyActive: state.partyBridge !== null,
        remoteActive: state.remoteBridge !== null,
        offlineOnly: state.autoRadioOffline,
        awaitingAutoRadio: state.awaitingAutoRadio,
      });
    };

    void readRadioBatch(async () => {
      const initial = await api.radio(seedId, abort.signal);
      if (!stillEligible()) return initial;
      const currentQueue = usePlayerStore.getState().queue;
      if (pickAutoRadioBatch(initial, currentQueue, AUTO_RADIO_BATCH_SIZE).length) return initial;
      return api.radioSeed({
        track_ids: [seedId],
        exclude_ids: currentQueue.map((item) => String(item.id)).slice(-500),
        limit: 20,
      }, abort.signal);
    }, stillEligible, () => {
      if (usePlayerStore.getState().awaitingAutoRadio) toast.info(playerStrings.engine.radioRetry);
    }).then((batch) => {
      if (!batch || !stillEligible()) return;
      const state = usePlayerStore.getState();
      const fresh = pickAutoRadioBatch(batch, state.queue, AUTO_RADIO_BATCH_SIZE);
      if (fresh.length === 0) {
        throw new Error(playerStrings.engine.noSimilarTracks);
      }
      const toAppend = state.radioActive ? fresh : stampAutoRadioTracks(fresh, seedTitle);
      state.appendToQueue(toAppend);
      usePlayerStore.getState()._setAutoRadioStatus({ loading: false, error: null });
    })
      .catch((error: unknown) => {
        if (abort.signal.aborted || usePlayerStore.getState().accountId !== accountId ||
            usePlayerStore.getState().radioSession !== radioSession) return;
        failedKey.current = attemptKey;
        const detail = userMessage(error);
        const message = radioActive
          ? playerStrings.engine.songRadioFailed(detail)
          : playerStrings.engine.autoRadioFailed(detail);
        usePlayerStore.getState()._setAutoRadioStatus({ loading: false, error: message });
        toast.error(message);
      })
      .finally(() => {
        if (inFlight.current?.abort === abort) {
          inFlight.current = null;
          if (usePlayerStore.getState().autoRadioLoading) {
            usePlayerStore.getState()._setAutoRadioStatus({ loading: false });
          }
        }
      });
  }, [
    seedId,
    seedTitle,
    settingsLoaded,
    index,
    queueLen,
    radioActive,
    radioSession,
    autoRadioEnabled,
    repeat,
    sleepAfterTrack,
    suppressLocalAudio,
    partyActive,
    remoteActive,
    offlineOnly,
    awaitingAutoRadio,
    retryNonce,
    accountId,
    approvedId,
  ]);
}

const MEDIA_SESSION_ACTIONS: MediaSessionAction[] = [
  "play", "pause", "previoustrack", "nexttrack", "seekto", "seekforward", "seekbackward", "stop",
];

/**
 * Pure helper validating and clamping a MediaPositionState payload before
 * handing it to `navigator.mediaSession.setPositionState` (browsers throw
 * `TypeError` if `duration <= 0`, `position > duration`, or any field is NaN).
 */
export function buildMediaPositionState(
  duration: number,
  position: number,
): MediaPositionState | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (!Number.isFinite(position)) return null;
  return {
    duration,
    // Playback always runs at normal speed (no user-facing speed setting).
    playbackRate: 1,
    position: Math.max(0, Math.min(position, duration)),
  };
}

/** MediaSession: OS media keys + lock-screen metadata + live progress bar. */
function useMediaSession() {
  const track = usePlayerStore(currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const duration = usePlayerStore((s) => s.duration);
  const seekTo = usePlayerStore((s) => s.seekTo);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    if (!track) {
      session.metadata = null;
      if (typeof session.setPositionState === "function") {
        session.setPositionState();
      }
      return;
    }
    const store = () => usePlayerStore.getState();
    session.metadata = new MediaMetadata({
      title: track.title,
      artist: trackArtistLabel(track),
      album: track.album,
      artwork: track.cover
        ? [
            { src: track.cover, sizes: "250x250", type: "image/jpeg" },
            { src: track.cover, sizes: "500x500", type: "image/jpeg" },
          ]
        : [],
    });
    session.setActionHandler("play", () => store().play());
    session.setActionHandler("pause", () => store().pause());
    session.setActionHandler("previoustrack", () => store().prev());
    session.setActionHandler("nexttrack", () => store().next());
    session.setActionHandler("seekto", (detail) => {
      if (detail.seekTime != null) store().seek(detail.seekTime);
    });
    session.setActionHandler("seekforward", (detail) => {
      const state = store();
      state.seek(Math.min(state.currentTime + (detail.seekOffset ?? 10), state.duration || 0));
    });
    session.setActionHandler("seekbackward", (detail) => {
      const state = store();
      state.seek(Math.max(state.currentTime - (detail.seekOffset ?? 10), 0));
    });
    try {
      session.setActionHandler("stop", () => store().pause());
    } catch {
      // "stop" is an optional action; browsers without it throw on registration.
    }

    return () => {
      session.metadata = null;
      for (const action of MEDIA_SESSION_ACTIONS) {
        try {
          session.setActionHandler(action, null);
        } catch {
          // Some browsers reject unsupported actions instead of ignoring them.
        }
      }
    };
  }, [track]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  }, [isPlaying]);

  // Publish live playback position to OS media controls (macOS Now Playing,
  // Windows SMTC, Chrome Media Hub, Android lock screen).
  useEffect(() => {
    if (
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator) ||
      typeof navigator.mediaSession.setPositionState !== "function" ||
      !track
    ) {
      return;
    }
    const publishPosition = () => {
      const state = usePlayerStore.getState();
      const liveClock = readLivePlaybackClock();
      const pos =
        !state.suppressLocalAudio &&
        liveClock &&
        liveClock.trackId === String(track.id)
          ? liveClock.currentTime
          : state.currentTime;
      const payload = buildMediaPositionState(
        state.duration || track.duration_sec || 0,
        pos,
      );
      if (!payload) return;
      navigator.mediaSession.setPositionState(payload);
    };
    publishPosition();
    if (!isPlaying) return;
    const interval = window.setInterval(publishPosition, 5_000);
    return () => window.clearInterval(interval);
  }, [track, duration, isPlaying, seekTo]);
}

/** Sleep timer: pause when the deadline passes. */
function useSleepTimer() {
  const sleepAt = usePlayerStore((s) => s.sleepAt);
  useEffect(() => {
    if (sleepAt == null) return;
    const interval = window.setInterval(() => {
      const s = usePlayerStore.getState();
      if (s.sleepAt != null && Date.now() >= s.sleepAt) {
        s.setSleepTimer(null);
        s.pause();
        toast.info(sleepTimerStrings.paused);
      }
    }, 500);
    return () => window.clearInterval(interval);
  }, [sleepAt]);
}

/** Handles the `L` keyboard shortcut to like/unlike the currently playing song. */
function useLikeCurrentTrackShortcut() {
  const { data: me } = useMe();
  const track = usePlayerStore(currentTrack);
  const matchedLike = useLikedTrack(
    track ?? { id: "", title: "", artist: "", album: "", cover: "", duration_sec: 0 },
    Boolean(me && track),
  );
  const toggleLike = useToggleLike(track?.id ?? "");
  const stateRef = useRef({ me, track, matchedLike, toggleLike });
  useEffect(() => {
    stateRef.current = { me, track, matchedLike, toggleLike };
  }, [me, track, matchedLike, toggleLike]);

  useEffect(() => {
    const onToggleLike = () => {
      const { me: user, track: current, matchedLike: matched, toggleLike: mutateLike } = stateRef.current;
      if (!user || !current || mutateLike.isPending) return;
      const liked = matched !== undefined;
      mutateLike.mutate(
        { track: current, liked, matchedLikeId: matched?.id },
        {
          onSuccess: () => {
            toast.info(liked ? playerStrings.engine.unliked : playerStrings.engine.liked);
          },
        },
      );
    };
    window.addEventListener("spotifrei:toggle-current-like", onToggleLike);
    return () => window.removeEventListener("spotifrei:toggle-current-like", onToggleLike);
  }, []);
}

const INTERACTIVE_TARGETS =
  'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [role="button"], [role="tab"], [role="slider"], [role="combobox"], [role="menuitem"]';

/**
 * Global keyboard shortcuts (ignored while a control has focus):
 * - Always available: Q queue · / focus search · ? shortcuts help · D devices
 * - With a loaded track: Space play/pause · ←/→ seek 5 s · ↑/↓ volume ·
 *   0–9 seek 0–90 % · M mute · S shuffle · R repeat · L like · A add to playlist ·
 *   T lyrics · F fullscreen · V visualizer · C cinema · Shift+N / Shift+P next / prev.
 */
function usePlayerShortcuts() {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey ||
          (e.target instanceof Element && e.target.closest(INTERACTIVE_TARGETS)) ||
          document.querySelector('[aria-modal="true"]:not([data-player-hotkeys])')) {
        return;
      }
      const s = usePlayerStore.getState();
      const rawKey = e.key;
      const key = rawKey.length === 1 ? rawKey.toLowerCase() : rawKey;

      // Shortcuts available even when no track is loaded.
      if (rawKey === "?" || (e.shiftKey && rawKey === "/")) {
        e.preventDefault();
        useUiModalsStore.getState().toggleShortcuts();
        return;
      }
      if (rawKey === "/" && !e.shiftKey) {
        e.preventDefault();
        const searchInput = document.querySelector<HTMLInputElement>("[data-global-search-input]");
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        } else {
          window.dispatchEvent(new Event("open-command-palette"));
        }
        return;
      }
      if (key === "q" && !e.shiftKey) {
        e.preventDefault();
        s.toggleQueue();
        return;
      }
      if (key === "d" && !e.shiftKey) {
        e.preventDefault();
        const connect = useConnectStore.getState();
        connect.setSelectorOpen(!connect.selectorOpen, null);
        return;
      }

      // While the standalone Karaoke Stage owns local audio, do not let global
      // music-player hotkeys interfere behind the fullscreen studio overlay.
      if (s.karaokeAudioOwned) {
        return;
      }

      if (s.index < 0) return;

      // 0–9 jump to 0%–90% of the current track duration.
      if (!e.shiftKey && rawKey.length === 1 && rawKey >= "0" && rawKey <= "9") {
        if (s.duration > 0) {
          e.preventDefault();
          s.seek((Number(rawKey) / 10) * s.duration);
        }
        return;
      }

      const actions: Record<string, () => void> = {
        " ": s.toggle,
        ArrowRight: () => s.seek(Math.min(s.currentTime + 5, s.duration || s.currentTime + 5)),
        ArrowLeft: () => s.seek(Math.max(s.currentTime - 5, 0)),
        ArrowUp: () => s.setVolume(Math.min(s.volume + 0.05, 1)),
        ArrowDown: () => s.setVolume(Math.max(s.volume - 0.05, 0)),
        m: s.toggleMute,
        s: s.toggleShuffle,
        r: s.cycleRepeat,
        l: () => window.dispatchEvent(new Event("spotifrei:toggle-current-like")),
        a: () => {
          const cur = currentTrack(usePlayerStore.getState());
          if (cur) openAddToPlaylist(cur);
        },
        t: s.toggleLyrics,
        f: () => setNowPlayingOpen(!s.nowPlayingOpen),
        v: () => {
          useUiModalsStore.getState().cycleVisualizer();
          if (!s.nowPlayingOpen) setNowPlayingOpen(true);
        },
        c: () => {
          if (!s.nowPlayingOpen) setNowPlayingOpen(true);
          useUiModalsStore.getState().toggleCinemaMode();
        },
        ...(e.shiftKey ? { n: s.next, p: s.prev } : {}),
      };
      const action = actions[key];
      if (!action) return;
      e.preventDefault();
      action();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Browser fullscreen is shared with other views and may resolve after close. */
export function createPlayerFullscreen() {
  let wanted = false;
  let entering = false;
  let leave: (() => void) | undefined;

  function close() {
    wanted = false;
    leave?.();
  }

  async function open(doc: Document) {
    wanted = true;
    const root = doc.documentElement;
    if (entering || doc.fullscreenElement || !root.requestFullscreen) return;
    entering = true;
    try {
      await root.requestFullscreen();
    } catch {
      // The in-app player also works when browser fullscreen is unavailable.
      return;
    } finally {
      entering = false;
    }
    if (doc.fullscreenElement !== root) return;

    function detach() {
      doc.removeEventListener("fullscreenchange", onChange);
      leave = undefined;
    }
    function onChange() {
      // Once the user leaves, any later fullscreen belongs to its own caller.
      if (doc.fullscreenElement !== root) detach();
    }
    leave = () => {
      detach();
      if (doc.fullscreenElement === root) void doc.exitFullscreen().catch(() => undefined);
    };
    doc.addEventListener("fullscreenchange", onChange);
    if (!wanted) close();
  }

  return { open, close };
}

const playerFullscreen = createPlayerFullscreen();

/**
 * Open or close the fullscreen "now playing" surface. Browser fullscreen is
 * best-effort on top of the in-app overlay: the browser may deny it (no user
 * activation, iOS), and the overlay works identically without it.
 */
export function setNowPlayingOpen(open: boolean): void {
  const player = usePlayerStore.getState();
  if (open && !currentTrack(player)) return;
  player.setNowPlayingOpen(open);
  if (open) {
    void playerFullscreen.open(document);
  } else {
    useUiModalsStore.getState().setCinemaMode(false);
    playerFullscreen.close();
  }
}

/** Mirrors the overlay state for CSS hooks and the legacy window events. */
function useNowPlayingBridge() {
  const open = usePlayerStore((s) => s.nowPlayingOpen && !!currentTrack(s));
  useEffect(() => {
    if (!open) playerFullscreen.close();
    document.body.dataset.nowPlayingExpanded = open ? "true" : "false";
    return () => {
      document.body.dataset.nowPlayingExpanded = "false";
    };
  }, [open]);
  useEffect(() => {
    const openView = () => setNowPlayingOpen(true);
    const closeView = () => setNowPlayingOpen(false);
    window.addEventListener("spotifrei:open-now-playing", openView);
    window.addEventListener("spotifrei:close-now-playing", closeView);
    return () => {
      window.removeEventListener("spotifrei:open-now-playing", openView);
      window.removeEventListener("spotifrei:close-now-playing", closeView);
      playerFullscreen.close();
    };
  }, []);
}

/** Everything the player does besides driving the audio decks. */
export function usePlayerSideEffects(offlineOnly = false) {
  const client = useQueryClient();
  // AppShell remounts this engine on an identity change.
  const [recordPlay] = useState(() => createPlayRecorder(client));
  usePlayerSession();
  useAutoRadio(offlineOnly);
  useMediaSession();
  useSleepTimer();
  useLikeCurrentTrackShortcut();
  usePlayerShortcuts();
  useNowPlayingBridge();
  return recordPlay;
}
