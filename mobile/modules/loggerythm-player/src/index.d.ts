export type HapticStyle = 'light' | 'selection' | 'tick' | 'medium' | 'click' | 'heavy' | 'success' | 'double' | 'confirm' | 'error' | 'reject' | 'warning';

export interface HapticResult {
  performed: boolean;
  style: string;
  reason: string | null;
}

export interface ArtworkPaletteResult {
  vibrant: string | null;
  darkVibrant: string | null;
  muted: string | null;
  darkMuted: string | null;
  dominant: string;
}

export type BrowseContentStyle = 'grid' | 'list';

export type BrowseMediaType =
  | 'mixed'
  | 'music'
  | 'artist'
  | 'album'
  | 'playlist'
  | 'genre'
  | 'radio_station'
  | 'folder_mixed'
  | 'folder_albums'
  | 'folder_artists'
  | 'folder_genres'
  | 'folder_playlists'
  | 'folder_radio_stations';

export interface NativeBrowseNodeHints {
  contentStyleBrowsable?: BrowseContentStyle;
  contentStylePlayable?: BrowseContentStyle;
  mediaType?: BrowseMediaType;
  groupTitle?: string;
}

export interface EqualizerBand {
  index: number;
  centerFreqHz: number;
  minFreqHz: number;
  maxFreqHz: number;
  levelMb: number;
}

export type EqualizerPresetName =
  | 'flat'
  | 'bass_boost'
  | 'vocal'
  | 'electronic'
  | 'rock'
  | 'jazz'
  | 'classical'
  | 'acoustic'
  | 'late_night';

export interface EqualizerState {
  supported: boolean;
  audioSessionId: number;
  enabled: boolean;
  minBandLevelMb: number;
  maxBandLevelMb: number;
  bands: EqualizerBand[];
  preset: EqualizerPresetName | 'custom';
  presets: EqualizerPresetName[];
}

export interface BassBoostState {
  supported: boolean;
  audioSessionId: number;
  enabled: boolean;
  strength: number;
}

export type SoundRouteKind = 'speaker' | 'wired' | 'bluetooth' | 'usb' | 'hdmi' | 'car' | 'other';

/** Which output route the equalizer and bass boost currently apply to ("Klang pro Ausgabegerät"). */
export interface SoundRouteState {
  /** false: one sound profile for every output (default); true: one per output route. */
  perDevice: boolean;
  routeKey: string;
  routeKind: SoundRouteKind;
  /** The device's product name (Bluetooth/USB); empty for built-in routes. */
  routeName: string;
  hasOwnProfile: boolean;
  /** Why the remembered profiles could not be read or applied; null when they applied. */
  error: string | null;
}

export type LoudnessPresetName = 'quiet' | 'normal' | 'loud';

export interface LoudnessConfigState {
  enabled: boolean;
  preset: LoudnessPresetName;
  enhancerAttached: boolean;
  currentBoostMb: number;
  currentVolumeScale: number;
  currentGainDb: number;
}

export interface CrossfadeConfig {
  enabled: boolean;
  durationSec: number;
}

/** The account's diagnostics opt-ins as the native outbox applies (and persists) them. */
export interface DiagnosticsConsentState {
  /** Kinds smart and dj. */
  transitions: boolean;
  /** Kind mixer. */
  audioPerformance: boolean;
  /** Track ids in events. */
  includeTracks: boolean;
}

/**
 * One outbox batch, events already in the server's upload shape (snake_case keys). `token` is
 * null exactly when there is nothing to upload; otherwise it acknowledges this batch only.
 */
export interface DiagnosticsOutboxBatch {
  token: string | null;
  events: unknown[];
}

export type DiagnosticsUploadRunOutcome = 'done' | 'retry';
export type ReleaseNotifyRunOutcome = 'done' | 'retry';

/** Why Android blocks the app's notifications; `reason` is null exactly when not blocked. */
export type ReleaseNotificationsBlockedReason = 'post-notifications-not-granted' | 'notifications-disabled';
export interface ReleaseNotificationsAccess {
  blocked: boolean;
  reason: ReleaseNotificationsBlockedReason | null;
}

/** Playback ownership the auto-resume controller must respect (see setAutoResumePlaybackContext). */
export interface AutoResumePlaybackContext {
  remoteConnect: boolean;
  partyGuest: boolean;
  privateSession: boolean;
}

/** One new release; `url` must be a loggerythm:// deep link (opened on tap). */
export interface ReleaseNotificationItem {
  albumId: string;
  title: string;
  text: string;
  url: string;
}

/** Strings are localized by JS; native posts one notification per item, grouped if several. */
export interface ReleaseNotificationBatch {
  channelName: string;
  channelDescription: string;
  summaryTitle: string;
  summaryUrl: string;
  items: ReleaseNotificationItem[];
}

/** One new "Gesendet an dich" item; `url` must be a loggerythm:// deep link (opened on tap). */
export interface InboxNotificationItem {
  itemId: string;
  title: string;
  text: string;
  url: string;
}

/** Strings are localized by JS; native posts one notification per item, grouped if several. */
export interface InboxNotificationBatch {
  channelName: string;
  channelDescription: string;
  summaryTitle: string;
  summaryUrl: string;
  items: InboxNotificationItem[];
}

export interface AudioOutputSwitcherResult {
  opened: boolean;
  method:
    | 'media-router2-system-switcher'
    | 'settings-media-output-panel'
    | 'systemui-media-output-dialog'
    | 'settings-volume-panel'
    | 'bluetooth-settings';
}

export interface AudioOutputDevice {
  id: string;
  name: string;
  type: 'speaker' | 'wired_headphones' | 'bluetooth' | 'bluetooth_le' | 'usb' | 'hdmi' | 'line_out' | 'tv' | 'remote_speaker' | 'other';
  isActive: boolean;
}

export interface DeviceVolumeState {
  volume: number;
  step: number;
  maxStep: number;
  muted: boolean;
}

export interface RemoteVolumeState {
  active: boolean;
  currentVolume: number;
  maxVolume: number;
  muted: boolean;
  normalizedVolume: number;
}

export interface RemoteVolumeChangeEvent {
  volume: number;
  maxVolume: number;
  normalizedVolume: number;
  muted: boolean;
  direction: 'up' | 'down' | 'set' | 'mute' | 'unmute';
}

export interface VisualizerState {
  enabled: boolean;
  bandCount: number;
  audioSessionId: number;
  captureSize: number;
  samplingRateMilliHz: number;
}

export interface VisualizerFrameEvent {
  bands: number[];
  bass: number;
  mid: number;
  treble: number;
  rms: number;
  peak: number;
  timestampMs: number;
}

export interface RollingCacheMetrics {
  cacheBytes: number;
  maxCacheBytes: number;
  entryCount: number;
  isClearing: boolean;
}

export interface RollingCacheClearResult {
  bytesBefore: number;
  bytesAfter: number;
  resourcesRemoved: number;
  verified: boolean;
}

export interface OfflineStorageMetrics {
  scope: string;
  scopeBytes: number;
  scopeTrackCount: number;
  allDownloadsBytes: number;
  rollingCacheBytes: number;
  rollingCacheMaxBytes: number;
  rollingCacheEntryCount: number;
  availableDiskBytes: number;
  wifiOnly: boolean;
}

export interface LoggeRythmPlayerConstants {
  snapshotEvent: 'LoggeRythmPlayerSnapshot';
  playerEvent: 'LoggeRythmPlayerEvent';
  progressEvent: 'LoggeRythmPlayerProgress';
  visualizerEvent: 'LoggeRythmVisualizerFrame';
  remoteVolumeEvent: 'LoggeRythmRemoteVolume';
  deviceVolumeEvent: 'LoggeRythmDeviceVolume';
}

/** Detail fields of a JS-recorded "background" diagnostics event. */
export type BackgroundDiagnosticDetail = Readonly<Record<string, string | number | boolean | null>>;

export interface LoggeRythmPlayerNativeSpec {
  getConstants(): LoggeRythmPlayerConstants;
  setup(optionsJson: string): Promise<{ snapshotJson: string }>;
  command(name: string, payloadJson: string): Promise<{ snapshotJson: string }>;
  setBrowseTree(treeJson: string): Promise<{ revision: number }>;
  setNotificationFavoriteState(mediaId: string | null, liked: boolean | null): Promise<null>;
  setLikedTrackIds(trackIdsJson: string | null): Promise<null>;
  clearPersistedState(): Promise<{ snapshotJson: string; cleared: boolean; cacheVerified: boolean }>;
  clearCache(): Promise<{
    snapshotJson: string;
    cleared: boolean;
    cacheBytesBefore: number;
    cacheBytesAfter: number;
    cacheResourcesRemoved: number;
    cacheVerified: boolean;
  }>;
  getSnapshot(): Promise<{ snapshotJson: string }>;
  claimPlaybackEvents(maxEvents: number, leaseMs: number): Promise<string>;
  ackPlaybackEvent(leaseId: string, eventId: string): Promise<null>;
  retryPlaybackEvent(leaseId: string, eventId: string, notBeforeEpochMs: number): Promise<null>;
  completeRadioPlaybackEvent(leaseId: string, eventId: string, payloadJson: string): Promise<null>;
  completeFavoritePlaybackEvent(leaseId: string, eventId: string): Promise<null>;
  failFavoritePlaybackEvent(leaseId: string, eventId: string): Promise<null>;

  // Wave 1 native extensions
  performHaptic(style: HapticStyle): Promise<HapticResult>;
  extractArtworkPalette(uri: string): Promise<ArtworkPaletteResult>;
  /** Render the lyrics share card PNG natively and open the Android share sheet. */
  shareLyricsCard(
    lines: string[],
    title: string,
    artist: string,
    backgroundColor: string,
    shareText: string,
    chooserTitle: string,
  ): Promise<void>;
  /** Hörjahr: strict parse of the exhibition payload + copy catalog; resolves the snapshot id. */
  wrappedLoadExhibition(payloadJson: string, stringsJson: string): Promise<string>;
  /** Hörjahr: resolves JSON `{frames, imageFailures, alt, finalArt, finalText}` (file:// URIs). */
  wrappedRenderFrames(
    snapshotId: string,
    exhibitId: string,
    width: number,
    height: number,
    frameCount: number,
    optionsJson: string,
  ): Promise<string>;
  /** Hörjahr: renders posters as PNG, opens one share sheet; resolves JSON `{shared, imageFailures}`. */
  wrappedSharePosters(
    snapshotId: string,
    postersJson: string,
    optionsJson: string,
    shareText: string,
    chooserTitle: string,
  ): Promise<string>;
  wrappedRelease(): Promise<null>;
  getAudioSessionId(): Promise<number>;
  getEqualizerState(): Promise<EqualizerState>;
  setEqualizerEnabled(enabled: boolean): Promise<EqualizerState>;
  setEqualizerBandLevel(bandIndex: number, levelMb: number): Promise<EqualizerState>;
  setEqualizerBandLevels(levelsMb: number[]): Promise<EqualizerState>;
  setEqualizerPreset(presetName: EqualizerPresetName): Promise<EqualizerState>;
  getBassBoostState(): Promise<BassBoostState>;
  setBassBoost(enabled: boolean, strength: number): Promise<BassBoostState>;
  getSoundRouteState(): Promise<SoundRouteState>;
  setSoundProfilePerDevice(perDevice: boolean): Promise<SoundRouteState>;
  getLoudnessConfig(): Promise<LoudnessConfigState>;
  setLoudnessConfig(enabled: boolean, preset: LoudnessPresetName): Promise<LoudnessConfigState>;
  getCrossfadeConfig(): Promise<CrossfadeConfig>;
  setCrossfadeConfig(enabled: boolean, durationSec: number): Promise<CrossfadeConfig>;
  getDjTransitionsEnabled(): Promise<boolean>;
  setDjTransitionsEnabled(enabled: boolean): Promise<boolean>;
  getGaplessAlbumsEnabled(): Promise<boolean>;
  setGaplessAlbumsEnabled(enabled: boolean): Promise<boolean>;
  getDiagnosticsConsent(): Promise<DiagnosticsConsentState>;
  setDiagnosticsConsent(
    transitions: boolean,
    audioPerformance: boolean,
    includeTracks: boolean,
  ): Promise<DiagnosticsConsentState>;
  readDiagnosticsOutbox(maxEvents: number): Promise<DiagnosticsOutboxBatch>;
  /** Resolves with the number of uploaded events the batch held; a stale token rejects. */
  acknowledgeDiagnosticsOutbox(token: string): Promise<number>;
  clearDiagnosticsOutbox(): Promise<boolean>;
  /** Hands the outbox to WorkManager (KEEP, network constraint, backoff). */
  enqueueDiagnosticsUpload(): Promise<boolean>;
  finishDiagnosticsUploadRun(runId: string, outcome: DiagnosticsUploadRunOutcome): Promise<boolean>;
  /**
   * One "background" outbox event for a failed JS background job (stable kebab-case code; detail
   * values are whole numbers, booleans or short single-line strings). Dropped without consent.
   */
  recordBackgroundDiagnostic(code: string, detail: BackgroundDiagnosticDetail): Promise<boolean>;
  /** "Benachrichtigungen bei Neuerscheinungen" (device-local, default off). */
  getReleaseNotificationsEnabled(): Promise<boolean>;
  /** Persists the switch and schedules or cancels the ~12-hourly WorkManager release check. */
  setReleaseNotificationsEnabled(enabled: boolean): Promise<boolean>;
  /**
   * "Weiterspielen, wenn Kopfhörer verbunden werden" (device-local, default off). Resumes a
   * playback paused by unplugging headphones within 30 minutes, only while the playback service
   * is alive.
   */
  getAutoResumeOnHeadphones(): Promise<boolean>;
  setAutoResumeOnHeadphones(enabled: boolean): Promise<boolean>;
  /** Remote Connect target, Jam guest role, private session; a private-session toggle voids a pending resume. */
  setAutoResumePlaybackContext(
    remoteConnect: boolean,
    partyGuest: boolean,
    privateSession: boolean,
  ): Promise<AutoResumePlaybackContext>;
  /** Whether Android currently blocks the app's notifications (permission or app switch). */
  getReleaseNotificationsAccess(): Promise<ReleaseNotificationsAccess>;
  /** Posts the batch; rejects when notifications are not permitted. Resolves to the count posted. */
  postReleaseNotifications(batch: ReleaseNotificationBatch): Promise<number>;
  finishReleaseNotifyRun(
    runId: string,
    outcome: ReleaseNotifyRunOutcome,
    error: string | null,
  ): Promise<boolean>;
  /** "Benachrichtigungen bei Empfehlungen von Freund:innen" (device-local, default off). */
  getInboxNotificationsEnabled(): Promise<boolean>;
  /** Persists the switch and schedules or cancels the 30-minute WorkManager inbox check. */
  setInboxNotificationsEnabled(enabled: boolean): Promise<boolean>;
  /** Posts the batch on the "Von Freund:innen" channel; rejects when notifications are not permitted. */
  postInboxNotifications(batch: InboxNotificationBatch): Promise<number>;
  enqueueWifiDownload(snapshot: string): Promise<boolean>;
  finishWifiDownload(runId: string, outcome: ReleaseNotifyRunOutcome): Promise<boolean>;
  finishInboxNotifyRun(
    runId: string,
    outcome: ReleaseNotifyRunOutcome,
    error: string | null,
  ): Promise<boolean>;
  openAudioOutputSwitcher(): Promise<AudioOutputSwitcherResult>;
  getAudioOutputDevices(): Promise<AudioOutputDevice[]>;
  getDeviceVolume(): Promise<DeviceVolumeState>;
  setDeviceVolume(volume: number, muted: boolean | null): Promise<DeviceVolumeState>;
  setRemoteVolumeControl(
    active: boolean,
    currentVolume: number,
    maxVolume: number,
    muted: boolean | null,
  ): Promise<RemoteVolumeState>;
  setVisualizerEnabled(enabled: boolean): Promise<VisualizerState>;
  getVisualizerState(): Promise<VisualizerState>;
  getRollingCacheMetrics(): Promise<RollingCacheMetrics>;
  clearRollingCache(): Promise<RollingCacheClearResult>;
  /** Music alarm: each resolves the alarm status as JSON (decoded by src/player/musicAlarm.ts). */
  getMusicAlarm(): Promise<string>;
  setMusicAlarm(configJson: string): Promise<string>;
  disableMusicAlarm(): Promise<string>;

  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export interface OfflineDownloadsNativeSpec {
  getConstants(): { progressEvent: 'OfflineDownloadProgress' };
  hydrate(scope: string): Promise<unknown>;
  persistManifest(scope: string, generation: number, manifestJson: string): Promise<null>;
  startPlaylistDownload(
    scope: string,
    generation: number,
    playlistId: string,
    tracks: { trackId: string; fileName: string; url: string; headers: { Cookie: string } }[],
  ): Promise<unknown>;
  removeFiles(scope: string, generation: number, fileNames: string[]): Promise<{ availableDiskBytes: number }>;
  clearScope(scope: string): Promise<{ generation: number }>;
  clearAllScopes(): Promise<{ cleanupGeneration: number; cleared: true }>;

  // Wave 1 native extensions
  setWifiOnly(enabled: boolean): Promise<{ wifiOnly: boolean }>;
  getWifiOnly(): Promise<{ wifiOnly: boolean }>;
  cancelDownload(): Promise<{ cancelled: boolean }>;
  getStorageMetrics(scope: string): Promise<OfflineStorageMetrics>;
  clearRollingCache(): Promise<RollingCacheClearResult>;

  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

declare const emptyExport: Record<string, never>;
export default emptyExport;
