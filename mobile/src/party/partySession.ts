import { useSyncExternalStore } from 'react';
import type { PartySettingsUpdateRequest, PartyTrackInsertMode } from '../api/endpoints';
import { ApiError } from '../api/error';
import type { PartyState, Track } from '../api/types';
import { strings } from '../localization';
import { PlaybackState, type PlayerSnapshot } from '../player/playerPort';
import type { PartyQueueSyncResult, PartyQueueTarget } from '../player/controller';
import { partyAccessNotice, partyErrorDetail } from './partyErrors';
import {
  canControlPartyPlayback,
  expectedHostPosition,
  partyPrevRestartsTrack,
  isPartyTrackStored,
  isViewerKickedFromParty,
  MAX_PARTY_DRIFT_SEC,
  partyDisplayName,
  partyQueueEntries,
} from './partyModel';
import type { PartyStreamHandlers } from './partyStream';

/**
 * How often the host compares its player with what it last broadcast. The
 * check is local; it only reaches the network on a discontinuity (seek, stall,
 * drift) or when the keep-alive is due. Guests extrapolate in between.
 */
export const PARTY_BROADCAST_INTERVAL_MS = 3_000;
/**
 * Longest gap between two host broadcasts while nothing changed. Every PATCH
 * that changes state is a server commit plus a full-party push to every member,
 * and a 3 s cadence kept every phone's cellular radio awake for the whole Jam.
 */
export const PARTY_BROADCAST_KEEPALIVE_MS = 30_000;
/** How often a following member compares its player with the host. */
export const PARTY_FOLLOW_INTERVAL_MS = 1_000;
/** How often the live stream's silence is checked. */
export const PARTY_STREAM_WATCHDOG_INTERVAL_MS = 15_000;
/**
 * The server sends a frame or a `: ping` comment at least every 20 s; a stream
 * that stayed silent this long is dead without having closed and is reopened
 * (which also delivers the current party as its first frame).
 */
export const PARTY_STREAM_SILENCE_MS = 45_000;
/** Reconnect delays after the live stream closes; the last one repeats. */
export const PARTY_RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const;

export type PartyPhase = 'idle' | 'joining' | 'join-failed' | 'live' | 'stale';

export interface PartySessionSnapshot {
  code: string | null;
  party: PartyState | null;
  phase: PartyPhase;
  /** Why joining failed (join-failed) or why the shown party is out of date (stale). */
  error: string | null;
  /** The player plays something else; the party continues without this device. */
  detached: boolean;
  /** Non-host member explicitly muted local audio to control the Jam without echo. */
  controlOnly: boolean;
  /** The last failed player sync or host broadcast; cleared by the next success. */
  playbackError: string | null;
  autoDj?: { error: string | null } | null;
  /** Scope the terminal notice to its route so a new code is immediately usable. */
  endedCode?: string;
  endedNotice: string | null;
}

export interface PartySessionRepository {
  fillPartyAutoDj?(code: string, count: number, seedItemId: number): Promise<PartyState>;
  getActiveParty?(): Promise<PartyState | null>;
  joinParty(code: string): Promise<PartyState>;
  getParty(code: string): Promise<PartyState>;
  leaveParty(code: string): Promise<void>;
  endParty?(code: string): Promise<void>;
  partyUpdateSettings?(code: string, patch: PartySettingsUpdateRequest): Promise<PartyState>;
  partyKickMember?(code: string, memberKey: string): Promise<void>;
  partyAddTrack(code: string, track: Track, insert?: PartyTrackInsertMode): Promise<void>;
  partySetCurrent(code: string, index: number): Promise<void>;
  partySetPlayback(code: string, update: { is_playing: boolean; position_sec: number }): Promise<void>;
}

export interface PartySessionPlayer {
  subscribe(listener: () => void): () => void;
  getSnapshot(): Readonly<PlayerSnapshot>;
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
}

export interface PartySessionDependencies {
  repository: PartySessionRepository;
  openStream(code: string, handlers: PartyStreamHandlers): Promise<() => void>;
  player: PartySessionPlayer;
  releaseQueue(code: string): Promise<void>;
  syncQueue(target: PartyQueueTarget): Promise<PartyQueueSyncResult>;
  activePartyItemId(code: string): number | null;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  /** Invoked whenever one or more party track deezer_ids transition to server-stored. */
  onTracksStored?(deezerIds: readonly string[]): void;
  /** Invoked when the active party code changes (for Connect presence metadata). */
  onPartyCodeChange?(code: string | null): void;
}

const IDLE: PartySessionSnapshot = Object.freeze({
  code: null,
  party: null,
  phase: 'idle',
  error: null,
  detached: false,
  controlOnly: false,
  playbackError: null,
  endedNotice: null,
});

/** The local player wants to play (Media3 reports buffering as not playing). */
function intendsToPlay(snapshot: Readonly<PlayerSnapshot>): boolean {
  return snapshot.isPlaying || snapshot.playbackState === PlaybackState.Buffering;
}

function currentItemId(party: PartyState): number | null {
  return party.current_index < 0 ? null : party.tracks[party.current_index]?.id ?? null;
}

interface HostBroadcast {
  /** deps.now() when sent: the host compares against its own clock, never the server's. */
  atMs: number;
  positionSec: number;
  playing: boolean;
  itemId: number | null;
}

/** A host broadcast the server should store, until a frame confirms it. */
interface UnconfirmedBroadcast {
  sent: HostBroadcast;
  /** party.playback_revision when it was sent; a newer frame supersedes it. */
  revision: number;
}

interface Engine {
  code: string;
  closeStream: (() => void) | null;
  reconnectTimer: unknown;
  reconnectAttempt: number;
  watchdogTimer: unknown;
  /** deps.now() of the last byte the live stream delivered (pings included). */
  lastStreamActivityAt: number;
  followTimer: unknown;
  broadcastTimer: unknown;
  unsubscribePlayer: (() => void) | null;
  syncing: boolean;
  syncQueued: boolean;
  synced: boolean;
  lastActiveItemId: number | null;
  lastIntent: boolean | null;
  /** What the host last sent; it times the keep-alive, never the drift check. */
  lastBroadcast: HostBroadcast | null;
  /**
   * A broadcast the server will store but whose frame has not arrived yet. The
   * drift baseline is otherwise the server-held one from the latest frame,
   * because the server ignores restatements within MAX_PARTY_DRIFT_SEC.
   */
  unconfirmedBroadcast: UnconfirmedBroadcast | null;
  /** Server clock minus deps.now(), from the latest frame's server_time. */
  serverClockOffsetMs: number | null;
  lastAppliedPlaybackRevision: number;
  forceApplyRemotePlayback: boolean;
  autoDjRequest?: string | null;
  knownStoredIds: Set<string>;
  exiting: boolean;
  stopped: boolean;
}

/**
 * One Jam/party at a time, app-wide: joins, keeps the live stream open (with
 * reconnects and a slow safety poll), mirrors the party queue into the native
 * player, broadcasts the host's playback, resolves shared-control revisions
 * from participants, and pulls followers back to the host.
 * Every failure is published on the snapshot; nothing is hidden silently.
 */
export class PartySession {
  private state: PartySessionSnapshot = IDLE;
  private readonly listeners = new Set<() => void>();
  private engine: Engine | null = null;
  private sessionGeneration = 0;
  private locallyDisconnectedCode: string | null = null;

  constructor(private readonly deps: PartySessionDependencies) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): PartySessionSnapshot => this.state;

  activePartyCode(): string | null {
    return this.state.party === null ? null : this.state.code;
  }

  isHost(): boolean {
    return this.state.party?.is_host === true;
  }

  isControlOnly(): boolean {
    return this.state.controlOnly;
  }

  /** True while the app follows an active party (queue actions route to the Jam). */
  isFollowingParty(): boolean {
    const { code, party, detached, controlOnly } = this.state;
    if (code === null || party === null || party.karaoke || detached) return false;
    return !controlOnly || this.deps.player.getSnapshot().queue.length === 0
      || this.deps.activePartyItemId(code) !== null;
  }

  canControlPlayback(): boolean {
    return this.state.party !== null && !this.state.party.karaoke && canControlPartyPlayback(this.state.party);
  }

  /**
   * Open a party. `created` is the state returned when this device just
   * started it (no separate join needed).
   */
  enter(code: string, created?: PartyState): void {
    if (this.engine !== null && this.engine.code === code && this.state.phase !== 'join-failed') return;
    this.stopEngine();
    this.locallyDisconnectedCode = null;
    const engine = this.createEngine(code);
    this.engine = engine;
    if (created !== undefined) {
      if (created.code !== code) {
        throw new Error(`Created party ${created.code} does not match the opened code ${code}`);
      }
      this.publish({ ...IDLE, code, party: created, phase: 'live' });
      this.notifyPartyCode(code);
      this.startLive(engine);
      this.applyFrame(engine, created);
      return;
    }
    this.publish({ ...IDLE, code, phase: 'joining' });
    void this.join(engine);
  }

  /** Restore an active party for the signed-in user on app launch/focus. */
  async restoreActive(): Promise<PartyState | null> {
    if (this.deps.repository.getActiveParty === undefined) {
      throw new Error('PartySession repository does not implement getActiveParty');
    }
    const generation = this.sessionGeneration;
    const active = await this.deps.repository.getActiveParty();
    if (
      generation !== this.sessionGeneration
      || active === null
      || active.ended
      || active.code === this.locallyDisconnectedCode
    ) return null;
    if (this.engine === null) {
      this.enter(active.code, active);
    }
    return active;
  }

  retryJoin(): void {
    const code = this.state.code;
    if (code === null) throw new Error('There is no party to join again');
    this.stopEngine();
    const engine = this.createEngine(code);
    this.engine = engine;
    this.publish({ ...this.state, phase: 'joining', error: null, endedNotice: null });
    void this.join(engine);
  }

  /** Refetch the party now; resolves once fresh state is shown, rejects on failure. */
  async reload(): Promise<void> {
    const engine = this.requireEngine();
    if (engine.exiting) return;
    try {
      const party = await this.deps.repository.getParty(engine.code);
      if (this.engine !== engine || engine.exiting) return;
      this.applyFrame(engine, party);
    } catch (error) {
      if (this.engine === engine && !engine.exiting && !this.terminateIfUnavailable(engine, error)) {
        this.markStale(strings.party.loadFailed(partyErrorDetail(error)));
      }
      throw error;
    }
  }

  /** A failed leave keeps the session available unless the room or access is gone. */
  async leave(): Promise<void> {
    const engine = this.requireEngine();
    engine.exiting = true;
    try {
      await this.deps.repository.leaveParty(engine.code);
    } catch (error) {
      if (this.engine === engine) {
        engine.exiting = false;
        this.terminateIfUnavailable(engine, error);
      }
      throw error;
    }
    if (this.engine !== engine) return;
    this.stopEngine();
    this.publish(IDLE);
    this.notifyPartyCode(null);
  }

  /** End the Jam for everyone (host only); ends locally only after server confirms 204. */
  async end(): Promise<void> {
    const engine = this.requireEngine();
    if (this.deps.repository.endParty === undefined) {
      throw new Error('PartySession repository does not implement endParty');
    }
    engine.exiting = true;
    try {
      await this.deps.repository.endParty(engine.code);
    } catch (error) {
      // Another participant can become host while this request is in flight.
      // Losing host privileges alone must not end a listener's membership.
      if (this.engine === engine) {
        engine.exiting = false;
        if (!(error instanceof ApiError && error.status === 403)) this.terminateIfUnavailable(engine, error);
      }
      throw error;
    }
    if (this.engine !== engine) return;
    this.stopEngine();
    this.publish(IDLE);
    this.notifyPartyCode(null);
  }

  /** Update Jam settings (name / guests_can_control) as host. */
  /** A singer can update the order while this device is playing personal music. */
  receiveKaraoke(state: PartyState): void {
    const engine = this.engine;
    if (engine === null || engine.code !== state.code || engine.exiting) return;
    if (!state.karaoke || this.state.party?.viewer_key !== state.viewer_key) {
      throw new Error('Karaoke response belongs to another viewer or Jam');
    }
    this.applyFrame(engine, state);
  }

  async updateSettings(patch: PartySettingsUpdateRequest): Promise<PartyState> {
    const engine = this.requireEngine();
    if (this.deps.repository.partyUpdateSettings === undefined) {
      throw new Error('PartySession repository does not implement partyUpdateSettings');
    }
    const updated = await this.deps.repository.partyUpdateSettings(engine.code, patch);
    if (this.engine === engine) this.applyFrame(engine, updated);
    return updated;
  }

  /** Remove a participant from the Jam (host only). */
  async kickMember(memberKey: string): Promise<void> {
    const engine = this.requireEngine();
    if (this.deps.repository.partyKickMember === undefined) {
      throw new Error('PartySession repository does not implement partyKickMember');
    }
    await this.deps.repository.partyKickMember(engine.code, memberKey);
  }

  /** Non-host listen mode toggle: control-only keeps local audio paused to prevent echo. */
  setControlOnly(enabled: boolean): void {
    const engine = this.requireEngine();
    const party = this.state.party;
    if (party === null || party.is_host) {
      throw new Error('Control-only mode is only available for non-host participants');
    }
    if (this.state.controlOnly === enabled) return;
    if (enabled) {
      if (this.deps.activePartyItemId(engine.code) !== null) {
        this.deps.player.pause();
      }
      this.publish({ ...this.state, controlOnly: true, detached: false, playbackError: null });
      this.scheduleSync(engine);
      return;
    }
    engine.synced = false;
    engine.lastActiveItemId = null;
    engine.lastIntent = null;
    this.publish({ ...this.state, controlOnly: false, detached: false, playbackError: null });
    this.scheduleSync(engine);
  }

  /** Follow the party again after the player was used for other music. */
  rejoinPlayback(): void {
    const engine = this.requireEngine();
    engine.synced = false;
    engine.lastActiveItemId = null;
    engine.lastIntent = null;
    this.publish({ ...this.state, detached: false, controlOnly: false, playbackError: null });
    this.scheduleSync(engine);
  }

  dismissEndedNotice(): void {
    if (this.state.endedNotice === null) return;
    this.publish(IDLE);
  }

  /** Explicit offline exit. No claim is made about the server-side membership. */
  disconnectHere(): void {
    const engine = this.requireEngine();
    this.locallyDisconnectedCode = engine.code;
    this.terminateWithNotice(engine, strings.party.disconnectedNotice);
  }

  /** Add a song for everyone (track actions route here while following a party). */
  async addTrack(track: Track, insert?: PartyTrackInsertMode): Promise<void> {
    const engine = this.requireEngine();
    if (insert === undefined) {
      await this.deps.repository.partyAddTrack(engine.code, track);
    } else {
      await this.deps.repository.partyAddTrack(engine.code, track, insert);
    }
  }

  /** Play/pause the Jam (host or participant when guests_can_control is true). */
  async controlTogglePlay(): Promise<void> {
    const engine = this.requireEngine();
    const party = this.requireControllableParty();
    if (party.current_index < 0 || party.tracks[party.current_index] === undefined) {
      throw new Error('There is no active track in this Jam');
    }
    if (party.is_host && !this.state.detached && !this.state.controlOnly) {
      const snap = this.deps.player.getSnapshot();
      const nextPlaying = !intendsToPlay(snap);
      if (nextPlaying) this.deps.player.play();
      else this.deps.player.pause();
      await this.deps.repository.partySetPlayback(engine.code, {
        is_playing: nextPlaying,
        position_sec: Math.max(0, snap.progress.position),
      });
      return;
    }
    const played = await this.moveToPlayedOn(engine, party);
    await this.deps.repository.partySetPlayback(engine.code, {
      is_playing: !party.is_playing,
      position_sec: played ?? expectedHostPosition(party, this.deps.now()),
    });
  }

  /** Skip to the next track in the Jam. */
  async controlNext(): Promise<void> {
    const engine = this.requireEngine();
    const party = this.requireControllableParty();
    const nextIndex = (this.playedOnIndex(engine, party) ?? party.current_index) + 1;
    if (nextIndex < 0 || nextIndex >= party.tracks.length) return;
    await this.deps.repository.partySetCurrent(engine.code, nextIndex);
  }

  /** Restart current track (> 3s) or skip to the previous track in the Jam. */
  async controlPrev(): Promise<void> {
    const engine = this.requireEngine();
    const party = this.requireControllableParty();
    if (party.current_index < 0) return;
    const playedOn = this.playedOnIndex(engine, party);
    if (playedOn !== null) {
      // Position 0 of the entry heard here, or the one before it.
      const restarts = this.deps.player.getSnapshot().progress.position > 3;
      await this.deps.repository.partySetCurrent(engine.code, restarts ? playedOn : playedOn - 1);
      return;
    }
    const position = party.is_host && !this.state.detached && !this.state.controlOnly
      ? Math.max(0, this.deps.player.getSnapshot().progress.position)
      : expectedHostPosition(party, this.deps.now());
    if (partyPrevRestartsTrack(party, position)) {
      if (party.is_host && !this.state.detached && !this.state.controlOnly) {
        this.deps.player.seekTo(0);
      }
      await this.deps.repository.partySetPlayback(engine.code, {
        is_playing: party.is_playing,
        position_sec: 0,
      });
      return;
    }
    await this.deps.repository.partySetCurrent(engine.code, party.current_index - 1);
  }

  /** Seek within the current Jam track. */
  async controlSeek(seconds: number): Promise<void> {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError(`Jam seek position must be non-negative and finite, got ${seconds}`);
    }
    const engine = this.requireEngine();
    const party = this.requireControllableParty();
    if (party.current_index < 0) return;
    if (party.is_host && !this.state.detached && !this.state.controlOnly) {
      this.deps.player.seekTo(seconds);
    }
    await this.moveToPlayedOn(engine, party);
    await this.deps.repository.partySetPlayback(engine.code, {
      is_playing: party.is_playing,
      position_sec: seconds,
    });
  }

  /** Forget the party locally (logout / account switch); does not leave on the server. */
  reset(): void {
    const hadCode = this.state.code !== null;
    this.stopEngine();
    this.locallyDisconnectedCode = null;
    this.publish(IDLE);
    if (hadCode) this.notifyPartyCode(null);
  }

  private requireEngine(): Engine {
    if (this.engine === null) throw new Error('No party is open');
    return this.engine;
  }

  private requireControllableParty(): PartyState {
    const party = this.state.party;
    if (party === null) throw new Error('No party state is loaded');
    if (party.karaoke) throw new Error('Karaoke is controlled from its own stage');
    if (!canControlPartyPlayback(party)) {
      throw new Error(strings.party.controlledByHost(party.host_name));
    }
    return party;
  }

  private notifyPartyCode(code: string | null): void {
    this.deps.onPartyCodeChange?.(code);
  }

  private publish(next: PartySessionSnapshot): void {
    this.state = Object.freeze(next);
    for (const listener of [...this.listeners]) listener();
  }

  private createEngine(code: string): Engine {
    return {
      code,
      closeStream: null,
      reconnectTimer: null,
      reconnectAttempt: 0,
      watchdogTimer: null,
      lastStreamActivityAt: 0,
      followTimer: null,
      broadcastTimer: null,
      unsubscribePlayer: null,
      syncing: false,
      syncQueued: false,
      synced: false,
      lastActiveItemId: null,
      lastIntent: null,
      lastBroadcast: null,
      unconfirmedBroadcast: null,
      serverClockOffsetMs: null,
      lastAppliedPlaybackRevision: -1,
      forceApplyRemotePlayback: false,
      knownStoredIds: new Set<string>(),
      exiting: false,
      stopped: false,
    };
  }

  private stopEngine(): void {
    this.sessionGeneration += 1;
    const engine = this.engine;
    if (engine === null) return;
    engine.stopped = true;
    engine.closeStream?.();
    engine.closeStream = null;
    if (engine.reconnectTimer !== null) this.deps.clearTimeout(engine.reconnectTimer);
    if (engine.watchdogTimer !== null) this.deps.clearInterval(engine.watchdogTimer);
    if (engine.followTimer !== null) this.deps.clearInterval(engine.followTimer);
    if (engine.broadcastTimer !== null) this.deps.clearInterval(engine.broadcastTimer);
    engine.unsubscribePlayer?.();
    this.engine = null;
  }

  private async join(engine: Engine): Promise<void> {
    let party: PartyState;
    try {
      party = await this.deps.repository.joinParty(engine.code);
    } catch (error) {
      if (this.engine !== engine) return;
      this.publish({
        ...IDLE,
        code: engine.code,
        phase: 'join-failed',
        error: strings.party.joinFailed(partyErrorDetail(error)),
      });
      return;
    }
    if (this.engine !== engine) return;
    this.publish({ ...this.state, party, phase: 'live', error: null, endedNotice: null });
    this.notifyPartyCode(engine.code);
    this.startLive(engine);
    this.applyFrame(engine, party);
  }

  private startLive(engine: Engine): void {
    void this.connect(engine);
    // No periodic full GET while the stream is healthy: it already pushes every
    // change, and its heartbeats prove it is alive.
    engine.watchdogTimer = this.deps.setInterval(
      () => this.checkStreamSilence(engine),
      PARTY_STREAM_WATCHDOG_INTERVAL_MS,
    );
    // A Karaoke Jam shares turns, never native queue ownership or playback heartbeats.
    if (this.state.party?.karaoke) return;
    engine.followTimer = this.deps.setInterval(() => this.follow(engine), PARTY_FOLLOW_INTERVAL_MS);
    engine.broadcastTimer = this.deps.setInterval(
      () => this.broadcastTick(engine),
      PARTY_BROADCAST_INTERVAL_MS,
    );
    engine.unsubscribePlayer = this.deps.player.subscribe(() => this.onPlayerChange(engine));
  }

  private async connect(engine: Engine): Promise<void> {
    let close: () => void;
    try {
      engine.lastStreamActivityAt = this.deps.now();
      close = await this.deps.openStream(engine.code, {
        onActivity: () => {
          if (this.engine !== engine) return;
          engine.lastStreamActivityAt = this.deps.now();
        },
        onState: (party) => {
          if (this.engine !== engine) return;
          engine.reconnectAttempt = 0;
          this.applyFrame(engine, party);
        },
        onClosed: (error) => {
          if (this.engine !== engine) return;
          engine.closeStream = null;
          this.streamFailed(engine, error);
        },
        onRenew: () => {
          if (this.engine !== engine) return;
          engine.closeStream = null;
          void this.connect(engine);
        },
      });
    } catch (error) {
      if (this.engine !== engine) return;
      this.streamFailed(engine, error);
      return;
    }
    if (this.engine !== engine || engine.stopped) {
      close();
      return;
    }
    engine.closeStream = close;
  }

  private streamFailed(engine: Engine, error: unknown): void {
    if (error instanceof ApiError && error.status === 401 && !engine.exiting) {
      // The XHR stream bypasses the account client's session checks. Verify
      // through that client so only the exact expired login can be invalidated.
      this.markStale(strings.party.loadFailed(error.message));
      void this.deps.repository.getParty(engine.code).then(
        (party) => {
          if (this.engine !== engine) return;
          if (party.ended || isViewerKickedFromParty(party)) this.applyFrame(engine, party);
          if (this.engine === engine) this.scheduleReconnect(engine);
        },
        (cause: unknown) => {
          if (this.engine !== engine || this.terminateIfUnavailable(engine, cause)) return;
          this.markStale(strings.party.loadFailed(partyErrorDetail(cause)));
          this.scheduleReconnect(engine);
        },
      );
      return;
    }
    if (!engine.exiting && this.terminateIfUnavailable(engine, error)) return;
    this.markStale(strings.party.loadFailed(error instanceof Error ? error.message : partyErrorDetail(error)));
    this.scheduleReconnect(engine);
  }

  /** Reopen a stream that went silent without closing (e.g. a half-open socket). */
  private checkStreamSilence(engine: Engine): void {
    if (this.engine !== engine || engine.stopped || engine.exiting) return;
    // Closed streams are already on their reconnect back-off.
    if (engine.closeStream === null) return;
    const silentMs = this.deps.now() - engine.lastStreamActivityAt;
    if (silentMs < PARTY_STREAM_SILENCE_MS) return;
    engine.closeStream();
    engine.closeStream = null;
    this.markStale(strings.party.loadFailed(strings.party.streamTimeout));
    void this.connect(engine);
  }

  private scheduleReconnect(engine: Engine): void {
    const delays = PARTY_RECONNECT_DELAYS_MS;
    const delay = delays[Math.min(engine.reconnectAttempt, delays.length - 1)];
    engine.reconnectAttempt += 1;
    engine.reconnectTimer = this.deps.setTimeout(() => {
      engine.reconnectTimer = null;
      if (this.engine === engine) void this.connect(engine);
    }, delay);
  }

  private markStale(error: string): void {
    if (this.state.party === null) return;
    this.publish({ ...this.state, phase: 'stale', error });
  }

  private terminateIfUnavailable(engine: Engine, error: unknown): boolean {
    const notice = partyAccessNotice(error, 'account');
    if (notice === null) return false;
    this.terminateWithNotice(engine, notice);
    return true;
  }

  private terminateWithNotice(engine: Engine, notice: string): void {
    // Unsubscribe before pausing. The host must not broadcast a local exit.
    this.stopEngine();
    this.publish({ ...IDLE, endedCode: engine.code, endedNotice: notice });
    this.notifyPartyCode(null);
    if (this.deps.activePartyItemId(engine.code) !== null) this.deps.player.pause();
  }

  private applyFrame(engine: Engine, party: PartyState): void {
    if (party.code !== engine.code) {
      throw new Error(`Party frame for ${party.code} arrived on the ${engine.code} session`);
    }
    if (engine.exiting) return;
    const serverTime = Date.parse(party.server_time);
    if (!Number.isFinite(serverTime)) {
      throw new Error(`Party frame server_time ${JSON.stringify(party.server_time)} is not a date`);
    }
    engine.serverClockOffsetMs = serverTime - this.deps.now();
    if (
      engine.unconfirmedBroadcast !== null
      && party.playback_revision > engine.unconfirmedBroadcast.revision
    ) {
      // The server stored it (or something newer): this frame is the baseline.
      engine.unconfirmedBroadcast = null;
    }
    if (party.ended) {
      this.terminateWithNotice(engine, strings.party.endedNotice);
      return;
    }
    if (isViewerKickedFromParty(party)) {
      this.terminateWithNotice(engine, strings.party.kickedNotice);
      return;
    }

    if (party.karaoke) {
      const current = this.state.party?.karaoke;
      if (current && party.karaoke.revision < current.revision) return;
      this.publish({ ...this.state, party, phase: 'live', error: null, endedNotice: null });
      return;
    }
    if (this.state.party?.karaoke) throw new Error('A Karaoke Jam cannot become a music queue');

    const newlyStored: string[] = [];
    for (const entry of party.tracks) {
      if (isPartyTrackStored(entry) && !engine.knownStoredIds.has(entry.deezer_id)) {
        engine.knownStoredIds.add(entry.deezer_id);
        newlyStored.push(entry.deezer_id);
      }
    }
    if (newlyStored.length > 0) {
      this.deps.onTracksStored?.(newlyStored);
    }

    const remoteHostOverride =
      party.is_host
      && engine.lastAppliedPlaybackRevision >= 0
      && party.playback_revision > engine.lastAppliedPlaybackRevision
      && party.playback_changed_by !== ''
      && party.playback_changed_by !== party.viewer_key;
    if (remoteHostOverride) {
      engine.forceApplyRemotePlayback = true;
    }
    engine.lastAppliedPlaybackRevision = Math.max(
      engine.lastAppliedPlaybackRevision,
      party.playback_revision,
    );

    this.publish({
      ...this.state,
      party,
      phase: 'live',
      error: null,
      endedNotice: null,
      // Hosts always own audio playback locally (never stuck in control-only).
      controlOnly: party.is_host ? false : this.state.controlOnly,
    });
    this.scheduleSync(engine);
    this.refillAutoDj(engine, party);
  }

  private refillAutoDj(engine: Engine, party: PartyState): void {
    const seed = party.tracks[party.current_index] ?? party.tracks.at(-1);
    if (!party.is_host || !party.auto_dj || !seed || party.tracks.length - 1 - party.current_index > 2) {
      engine.autoDjRequest = null;
      if (this.state.autoDj) this.publish({ ...this.state, autoDj: null });
      return;
    }
    const request = `${seed.id}:${party.tracks.at(-1)!.id}:${party.tracks.length}`;
    if (engine.autoDjRequest === request) return;
    engine.autoDjRequest = request;
    this.publish({ ...this.state, autoDj: { error: null } });
    const fill = this.deps.repository.fillPartyAutoDj;
    if (!fill) throw new Error('Party repository cannot load Auto-DJ recommendations');
    const finish = (error: string | null) => {
      if (this.engine === engine && engine.autoDjRequest === request) {
        this.publish({ ...this.state, autoDj: error ? { error } : null });
      }
    };
    void fill(engine.code, 5, seed.id).then(() => finish(null), (error) => finish(partyErrorDetail(error)));
  }

  private target(engine: Engine, party: PartyState, forceRemotePlayback: boolean): PartyQueueTarget {
    const keepLocal = party.is_host && !forceRemotePlayback;
    const playedOn = this.playedOnIndex(engine, party);
    if (playedOn !== null) {
      return {
        code: party.code,
        label: partyDisplayName(party),
        entries: partyQueueEntries(party),
        currentIndex: playedOn,
        startPosition: Math.max(0, this.deps.player.getSnapshot().progress.position),
        playing: party.is_playing,
        keepLocalPlayState: true,
        isCurrent: () => this.engine === engine && !this.state.detached && !this.state.controlOnly,
      };
    }
    return {
      code: party.code,
      label: partyDisplayName(party),
      entries: partyQueueEntries(party),
      currentIndex: party.current_index,
      startPosition: keepLocal ? party.position_sec : expectedHostPosition(party, this.deps.now()),
      playing: party.is_playing,
      // Normally the host's player is the authority for play/pause, EXCEPT when
      // another participant explicitly mutated playback under guests_can_control.
      keepLocalPlayState: keepLocal,
      isCurrent: () => this.engine === engine && !this.state.detached && !this.state.controlOnly,
    };
  }

  /**
   * The later entry a follower's player has moved on to because the party's
   * current one is over, or null. Only the host's device advances the party. A
   * host who is asleep or offline does not, and putting the finished entry back
   * would end it again at once: the player would jump back and forth, and log a
   * play each time. The music goes on here until the party names another entry.
   */
  private playedOnIndex(engine: Engine, party: PartyState): number | null {
    if (party.is_host || this.state.detached || this.state.controlOnly) return null;
    if (!party.is_playing || party.playback_updated_at === null) return null;
    const current = party.tracks[party.current_index];
    if (current === undefined || current.duration_sec <= 0) return null;
    const itemId = this.deps.activePartyItemId(engine.code);
    const index = itemId === null ? -1 : party.tracks.findIndex((entry) => entry.id === itemId);
    if (index <= party.current_index) return null;
    const over = this.serverExpectedPosition(engine, party) >= current.duration_sec - MAX_PARTY_DRIFT_SEC;
    return over ? index : null;
  }

  /**
   * Bring the party to the entry this follower has played on to, so a control
   * acts on the song that is heard. Resolves with its position, or null when
   * the party is on the right entry already.
   */
  private async moveToPlayedOn(engine: Engine, party: PartyState): Promise<number | null> {
    const index = this.playedOnIndex(engine, party);
    if (index === null) return null;
    const position = Math.max(0, this.deps.player.getSnapshot().progress.position);
    await this.deps.repository.partySetCurrent(engine.code, index);
    return position;
  }

  /** Serialised, latest-wins mirror of the party queue into the player. */
  private scheduleSync(engine: Engine): void {
    if (this.state.detached || this.state.party?.karaoke) return;
    if (engine.syncing) {
      engine.syncQueued = true;
      return;
    }
    engine.syncing = true;
    void (async () => {
      try {
        do {
          engine.syncQueued = false;
          const party = this.state.party;
          if (
            party === null
            || this.engine !== engine
            || this.state.detached
          ) {
            return;
          }
          if (this.state.controlOnly) {
            await this.deps.releaseQueue(engine.code);
            engine.synced = false;
            if (this.engine === engine && this.state.playbackError !== null) {
              this.publish({ ...this.state, playbackError: null });
            }
            continue;
          }
          const forceRemote = engine.forceApplyRemotePlayback;
          engine.forceApplyRemotePlayback = false;
          const result = await this.deps.syncQueue(this.target(engine, party, forceRemote));
          if (this.engine !== engine) return;
          if (this.state.controlOnly || result === 'cancelled') continue;
          if (forceRemote && result === 'unchanged' && party.current_index >= 0) {
            const snap = this.deps.player.getSnapshot();
            const wants = intendsToPlay(snap);
            if (party.is_playing && !wants) this.deps.player.play();
            else if (!party.is_playing && wants) this.deps.player.pause();
            const expected = expectedHostPosition(party, this.deps.now());
            if (Math.abs(snap.progress.position - expected) > MAX_PARTY_DRIFT_SEC) {
              this.deps.player.seekTo(expected);
            }
          }
          engine.synced = true;
          engine.lastActiveItemId = this.deps.activePartyItemId(engine.code);
          engine.lastIntent = intendsToPlay(this.deps.player.getSnapshot());
          if (this.state.playbackError !== null) this.publish({ ...this.state, playbackError: null });
        } while (engine.syncQueued);
      } catch (error) {
        if (this.engine === engine) {
          this.publish({ ...this.state, playbackError: strings.party.syncFailed(partyErrorDetail(error)) });
        }
      } finally {
        engine.syncing = false;
      }
    })();
  }

  private onPlayerChange(engine: Engine): void {
    const party = this.state.party;
    if (
      this.engine !== engine
      || engine.exiting
      || party === null
      || this.state.detached
      || this.state.controlOnly
    ) {
      return;
    }
    if (engine.syncing || !engine.synced) return;
    const snapshot = this.deps.player.getSnapshot();
    const itemId = this.deps.activePartyItemId(engine.code);
    if (snapshot.queue.length > 0 && itemId === null) {
      // Other music was started on this device: stop steering its player.
      this.publish({ ...this.state, detached: true, playbackError: null });
      return;
    }
    if (!party.is_host) return;
    if (itemId !== null && itemId !== engine.lastActiveItemId) {
      engine.lastActiveItemId = itemId;
      if (itemId !== currentItemId(party)) {
        const index = party.tracks.findIndex((entry) => entry.id === itemId);
        if (index === -1) {
          this.publish({
            ...this.state,
            playbackError: strings.party.syncFailed(
              `The player is on party entry ${itemId}, which the party does not list`,
            ),
          });
          return;
        }
        this.report(this.deps.repository.partySetCurrent(engine.code, index), strings.party.broadcastFailed);
      }
    }
    const intent = intendsToPlay(snapshot);
    if (intent !== engine.lastIntent) {
      engine.lastIntent = intent;
      this.broadcast(engine, snapshot);
    }
  }

  private broadcastTick(engine: Engine): void {
    const party = this.state.party;
    if (
      this.engine !== engine
      || engine.exiting
      || party === null
      || !party.is_host
      || this.state.detached
      || this.state.controlOnly
    ) {
      return;
    }
    if (engine.syncing || !engine.synced) return;
    const itemId = this.deps.activePartyItemId(engine.code);
    if (itemId === null || itemId !== currentItemId(party)) return;
    const snapshot = this.deps.player.getSnapshot();
    if (!this.hostBroadcastDue(engine, party, snapshot, itemId)) return;
    this.broadcast(engine, snapshot);
  }

  /**
   * Whether guests' extrapolation is no longer right: play state or entry
   * changed, the host seeked or stalled (position off the extrapolated one by
   * more than the guests' drift tolerance), or the keep-alive is due. Play/pause
   * and track changes are also sent at once by onPlayerChange; this catches
   * what that intent check cannot see.
   *
   * Guests extrapolate the server-held baseline, not what the host last sent:
   * the server ignores a restatement within MAX_PARTY_DRIFT_SEC, so small
   * stalls would add up unseen against the host's own last send.
   */
  private hostBroadcastDue(
    engine: Engine,
    party: PartyState,
    snapshot: Readonly<PlayerSnapshot>,
    itemId: number,
  ): boolean {
    const last = engine.lastBroadcast;
    if (last === null) return true;
    const now = this.deps.now();
    const sinceLastMs = now - last.atMs;
    if (sinceLastMs < 0 || sinceLastMs >= PARTY_BROADCAST_KEEPALIVE_MS) return true;
    const playing = intendsToPlay(snapshot);
    const position = Math.max(0, snapshot.progress.position);
    const pending = engine.unconfirmedBroadcast?.sent ?? null;
    if (pending !== null) {
      if (pending.playing !== playing || pending.itemId !== itemId) return true;
      const expected = pending.positionSec + (playing ? (now - pending.atMs) / 1000 : 0);
      return Math.abs(position - expected) > MAX_PARTY_DRIFT_SEC;
    }
    if (party.is_playing !== playing || currentItemId(party) !== itemId) return true;
    if (party.playback_updated_at === null) return true;
    return Math.abs(position - this.serverExpectedPosition(engine, party)) > MAX_PARTY_DRIFT_SEC;
  }

  /** The latest frame's playback extrapolated to now, on the server's clock. */
  private serverExpectedPosition(engine: Engine, party: PartyState): number {
    if (engine.serverClockOffsetMs === null) {
      throw new Error('No party frame has set the server clock offset yet');
    }
    return expectedHostPosition(party, this.deps.now() + engine.serverClockOffsetMs);
  }

  /** Whether the server will ignore `sent` as a restatement of what it holds. */
  private serverIgnoresBroadcast(engine: Engine, party: PartyState, sent: HostBroadcast): boolean {
    return party.playback_updated_at !== null
      && party.playback_changed_by === party.viewer_key
      && party.is_playing === sent.playing
      && sent.itemId === currentItemId(party)
      && Math.abs(sent.positionSec - this.serverExpectedPosition(engine, party)) < MAX_PARTY_DRIFT_SEC;
  }

  private broadcast(engine: Engine, snapshot: Readonly<PlayerSnapshot>): void {
    const party = this.state.party;
    if (party === null || party.current_index < 0) return;
    const sent: HostBroadcast = {
      atMs: this.deps.now(),
      positionSec: Math.max(0, snapshot.progress.position),
      playing: intendsToPlay(snapshot),
      itemId: this.deps.activePartyItemId(engine.code),
    };
    engine.lastBroadcast = sent;
    const pending = engine.unconfirmedBroadcast;
    // A broadcast still unconfirmed after a keep-alive period was ignored by
    // the server (no frame followed): the latest frame is the baseline again.
    const pendingLive = pending !== null
      && sent.atMs - pending.sent.atMs < PARTY_BROADCAST_KEEPALIVE_MS;
    // While one is pending the frame is out of date, so predicting a no-op
    // against it would be wrong: the newer send becomes the baseline instead.
    engine.unconfirmedBroadcast = pendingLive || !this.serverIgnoresBroadcast(engine, party, sent)
      ? { sent, revision: party.playback_revision }
      : null;
    const request = this.deps.repository.partySetPlayback(engine.code, {
      is_playing: sent.playing,
      position_sec: sent.positionSec,
    });
    // A failed broadcast never reached the guests: the next tick sends again.
    request.catch(() => {
      if (engine.lastBroadcast === sent) engine.lastBroadcast = null;
      if (engine.unconfirmedBroadcast?.sent === sent) engine.unconfirmedBroadcast = null;
    });
    this.report(request, strings.party.broadcastFailed);
  }

  /** Followers: track the host's entry, play state and position. */
  private follow(engine: Engine): void {
    const party = this.state.party;
    if (
      this.engine !== engine
      || engine.exiting
      || party === null
      || party.is_host
      || this.state.detached
      || this.state.controlOnly
    ) {
      return;
    }
    if (engine.syncing || !engine.synced) return;
    const current = currentItemId(party);
    if (current === null) return;
    const playedOn = this.playedOnIndex(engine, party) !== null;
    if (!playedOn && this.deps.activePartyItemId(engine.code) !== current) {
      this.scheduleSync(engine);
      return;
    }
    const snapshot = this.deps.player.getSnapshot();
    const wants = intendsToPlay(snapshot);
    if (party.is_playing && !wants) this.deps.player.play();
    else if (!party.is_playing && wants) this.deps.player.pause();
    // The party's position belongs to the finished entry, not to this one.
    if (playedOn) return;
    if (snapshot.playbackState !== PlaybackState.Ready) return;
    const expected = expectedHostPosition(party, this.deps.now());
    const duration = snapshot.progress.duration;
    if (duration > 0 && expected >= duration) return;
    if (Math.abs(snapshot.progress.position - expected) > MAX_PARTY_DRIFT_SEC) {
      this.deps.player.seekTo(expected);
    }
  }

  private report(request: Promise<void>, message: (detail: string) => string): void {
    const engine = this.engine;
    request.then(
      () => {
        if (this.engine === engine && this.state.playbackError !== null) {
          this.publish({ ...this.state, playbackError: null });
        }
      },
      (error: unknown) => {
        if (this.engine === engine) {
          this.publish({ ...this.state, playbackError: message(partyErrorDetail(error)) });
        }
      },
    );
  }
}

/** Subscribe a component to a session's snapshot. */
export function usePartySessionSnapshot(session: PartySession): PartySessionSnapshot {
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}
