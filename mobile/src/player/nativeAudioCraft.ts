import * as ReactNative from 'react-native';
import type {
  ArtworkPaletteResult,
  AudioOutputDevice,
  AutoResumePlaybackContext,
  AudioOutputSwitcherResult,
  BackgroundDiagnosticDetail,
  BassBoostState,
  CrossfadeConfig,
  DeviceVolumeState,
  DiagnosticsConsentState,
  DiagnosticsOutboxBatch,
  DiagnosticsUploadRunOutcome,
  EqualizerPresetName,
  EqualizerState,
  InboxNotificationBatch,
  LoggeRythmPlayerNativeSpec,
  LoudnessConfigState,
  LoudnessPresetName,
  ReleaseNotificationBatch,
  ReleaseNotificationsAccess,
  ReleaseNotifyRunOutcome,
  RemoteVolumeChangeEvent,
  RemoteVolumeState,
  SoundRouteKind,
  SoundRouteState,
  VisualizerFrameEvent,
  VisualizerState,
} from '../../modules/loggerythm-player/src';

export type ArtworkPalette = ArtworkPaletteResult;
export type LoudnessConfig = LoudnessConfigState;
export type LoudnessPreset = LoudnessPresetName;
export type RemoteVolumeControlState = RemoteVolumeState;
export type RemoteVolumeEvent = RemoteVolumeChangeEvent;

export type {
  ArtworkPaletteResult,
  AudioOutputDevice,
  AutoResumePlaybackContext,
  AudioOutputSwitcherResult,
  BackgroundDiagnosticDetail,
  BassBoostState,
  CrossfadeConfig,
  DeviceVolumeState,
  DiagnosticsConsentState,
  DiagnosticsOutboxBatch,
  DiagnosticsUploadRunOutcome,
  EqualizerPresetName,
  EqualizerState,
  LoudnessConfigState,
  LoudnessPresetName,
  ReleaseNotificationsAccess,
  RemoteVolumeChangeEvent,
  RemoteVolumeState,
  SoundRouteKind,
  SoundRouteState,
  VisualizerFrameEvent,
  VisualizerState,
};

export const EQUALIZER_PRESET_NAMES: readonly EqualizerPresetName[] = [
  'flat',
  'bass_boost',
  'vocal',
  'electronic',
  'rock',
  'jazz',
  'classical',
  'acoustic',
  'late_night',
] as const;

export const LOUDNESS_PRESETS: readonly LoudnessPreset[] = ['quiet', 'normal', 'loud'] as const;

function resolveNativePlayer(): Partial<LoggeRythmPlayerNativeSpec> | null {
  if (!Object.keys(ReactNative).includes('NativeModules')) return null;
  const modules = (ReactNative as { NativeModules?: Record<string, unknown> }).NativeModules;
  const mod = modules?.LoggeRythmPlayer as Partial<LoggeRythmPlayerNativeSpec> | undefined;
  return mod && typeof mod === 'object' ? mod : null;
}

function requireMethod<K extends keyof LoggeRythmPlayerNativeSpec>(
  name: K,
): LoggeRythmPlayerNativeSpec[K] {
  const mod = resolveNativePlayer();
  const fn = mod?.[name];
  if (typeof fn !== 'function') {
    throw new Error(`NativeModules.LoggeRythmPlayer.${String(name)} is not available`);
  }
  return fn.bind(mod) as LoggeRythmPlayerNativeSpec[K];
}

export function isNativeAudioCraftAvailable(): boolean {
  const mod = resolveNativePlayer();
  return typeof mod?.getEqualizerState === 'function';
}

export function isNativeMethodAvailable<K extends keyof LoggeRythmPlayerNativeSpec>(
  name: K,
): boolean {
  const mod = resolveNativePlayer();
  return typeof mod?.[name] === 'function';
}

function createPlayerEventEmitter(): ReactNative.NativeEventEmitter {
  const mod = resolveNativePlayer();
  const EmitterCtor = (
    ReactNative as { NativeEventEmitter?: typeof ReactNative.NativeEventEmitter }
  ).NativeEventEmitter;
  if (!mod || typeof EmitterCtor !== 'function') {
    throw new Error('NativeModules.LoggeRythmPlayer is not available for event subscriptions');
  }
  return new EmitterCtor(mod as never);
}

export function getEqualizerState(): Promise<EqualizerState> {
  return requireMethod('getEqualizerState')();
}

export function setEqualizerEnabled(enabled: boolean): Promise<EqualizerState> {
  return requireMethod('setEqualizerEnabled')(enabled);
}

export function setEqualizerBandLevel(bandIndex: number, levelMb: number): Promise<EqualizerState> {
  return requireMethod('setEqualizerBandLevel')(bandIndex, Math.round(levelMb));
}

export function setEqualizerBandLevels(levelsMb: number[]): Promise<EqualizerState> {
  return requireMethod('setEqualizerBandLevels')(levelsMb.map((value) => Math.round(value)));
}

export function setEqualizerPreset(presetName: EqualizerPresetName): Promise<EqualizerState> {
  return requireMethod('setEqualizerPreset')(presetName);
}

export function getBassBoostState(): Promise<BassBoostState> {
  return requireMethod('getBassBoostState')();
}

export function setBassBoost(enabled: boolean, strength: number): Promise<BassBoostState> {
  const clamped = Math.max(0, Math.min(1000, Math.round(strength)));
  return requireMethod('setBassBoost')(enabled, clamped);
}

export function getSoundRouteState(): Promise<SoundRouteState> {
  return requireMethod('getSoundRouteState')();
}

/** false = one sound profile for every output; true = remembered per output route. */
export function setSoundProfilePerDevice(perDevice: boolean): Promise<SoundRouteState> {
  return requireMethod('setSoundProfilePerDevice')(perDevice);
}

/** Fires when the output route (and with per-device profiles, the sound) switched natively. */
export function subscribeSoundRouteEvents(listener: (state: SoundRouteState) => void): () => void {
  const emitter = createPlayerEventEmitter();
  const subscription = emitter.addListener('LoggeRythmSoundRoute', listener);
  return () => {
    subscription.remove();
  };
}

export function getLoudnessConfig(): Promise<LoudnessConfig> {
  return requireMethod('getLoudnessConfig')();
}

export function setLoudnessConfig(
  enabled: boolean,
  preset: LoudnessPreset,
): Promise<LoudnessConfig> {
  return requireMethod('setLoudnessConfig')(enabled, preset);
}

export function getCrossfadeConfig(): Promise<CrossfadeConfig> {
  return requireMethod('getCrossfadeConfig')();
}

export function setCrossfadeConfig(
  enabled: boolean,
  durationSec: number,
): Promise<CrossfadeConfig> {
  const clamped = Math.max(0, Math.min(12, Math.round(durationSec)));
  return requireMethod('setCrossfadeConfig')(enabled, clamped);
}

export function getDjTransitionsEnabled(): Promise<boolean> {
  return requireMethod('getDjTransitionsEnabled')();
}

export function setDjTransitionsEnabled(enabled: boolean): Promise<boolean> {
  return requireMethod('setDjTransitionsEnabled')(enabled);
}

export function getGaplessAlbumsEnabled(): Promise<boolean> {
  return requireMethod('getGaplessAlbumsEnabled')();
}

/** "Alben lückenlos abspielen": adjacent tracks of one album skip the crossfade and DJ transition. */
export function setGaplessAlbumsEnabled(enabled: boolean): Promise<boolean> {
  return requireMethod('setGaplessAlbumsEnabled')(enabled);
}

export function getDiagnosticsConsent(): Promise<DiagnosticsConsentState> {
  return requireMethod('getDiagnosticsConsent')();
}

/** Persists the opt-ins natively; anything no longer allowed is purged from the outbox. */
export function setDiagnosticsConsent(
  consent: DiagnosticsConsentState,
): Promise<DiagnosticsConsentState> {
  return requireMethod('setDiagnosticsConsent')(
    consent.transitions,
    consent.audioPerformance,
    consent.includeTracks,
  );
}

export function readDiagnosticsOutbox(maxEvents: number): Promise<DiagnosticsOutboxBatch> {
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 200) {
    throw new Error(`Diagnostics batch size must be 1..200, got ${String(maxEvents)}`);
  }
  return requireMethod('readDiagnosticsOutbox')(maxEvents);
}

export function acknowledgeDiagnosticsOutbox(token: string): Promise<number> {
  return requireMethod('acknowledgeDiagnosticsOutbox')(token);
}

export function clearDiagnosticsOutbox(): Promise<boolean> {
  return requireMethod('clearDiagnosticsOutbox')();
}

/** A foreground pass ended in "retry" or failed: WorkManager takes over (with backoff). */
export function enqueueDiagnosticsUpload(): Promise<boolean> {
  return requireMethod('enqueueDiagnosticsUpload')();
}

/** A JS background job failed or dropped data: one "background" event in the native outbox. */
export function recordBackgroundDiagnostic(
  code: string,
  detail: BackgroundDiagnosticDetail,
): Promise<boolean> {
  return requireMethod('recordBackgroundDiagnostic')(code, detail);
}

export function finishDiagnosticsUploadRun(
  runId: string,
  outcome: DiagnosticsUploadRunOutcome,
): Promise<boolean> {
  return requireMethod('finishDiagnosticsUploadRun')(runId, outcome);
}

export function getReleaseNotificationsEnabled(): Promise<boolean> {
  return requireMethod('getReleaseNotificationsEnabled')();
}

export function setReleaseNotificationsEnabled(enabled: boolean): Promise<boolean> {
  return requireMethod('setReleaseNotificationsEnabled')(enabled);
}

const RELEASE_NOTIFICATIONS_BLOCKED_REASONS = new Set<unknown>(['post-notifications-not-granted', 'notifications-disabled']);

/** Validates the native answer: `reason` is a known string exactly when `blocked` is true. */
export function decodeReleaseNotificationsAccess(value: unknown): ReleaseNotificationsAccess {
  const raw = JSON.stringify(value);
  if (typeof value !== 'object' || value === null) {
    throw new Error(`Native release notification access is not an object: ${raw}`);
  }
  const { blocked, reason } = value as Record<string, unknown>;
  if (blocked === false && reason === null) return { blocked: false, reason: null };
  if (blocked === true && RELEASE_NOTIFICATIONS_BLOCKED_REASONS.has(reason)) {
    return { blocked: true, reason: reason as NonNullable<ReleaseNotificationsAccess['reason']> };
  }
  throw new Error(`Native release notification access has an unexpected shape: ${raw}`);
}

export async function getReleaseNotificationsAccess(): Promise<ReleaseNotificationsAccess> {
  return decodeReleaseNotificationsAccess(await requireMethod('getReleaseNotificationsAccess')());
}

export function postReleaseNotifications(batch: ReleaseNotificationBatch): Promise<number> {
  return requireMethod('postReleaseNotifications')(batch);
}

export function finishReleaseNotifyRun(
  runId: string,
  outcome: ReleaseNotifyRunOutcome,
  error: string | null,
): Promise<boolean> {
  return requireMethod('finishReleaseNotifyRun')(runId, outcome, error);
}

export function getInboxNotificationsEnabled(): Promise<boolean> {
  return requireMethod('getInboxNotificationsEnabled')();
}

export function setInboxNotificationsEnabled(enabled: boolean): Promise<boolean> {
  return requireMethod('setInboxNotificationsEnabled')(enabled);
}

export function postInboxNotifications(batch: InboxNotificationBatch): Promise<number> {
  return requireMethod('postInboxNotifications')(batch);
}

export function enqueueWifiDownload(snapshot: string): Promise<boolean> {
  return requireMethod('enqueueWifiDownload')(snapshot);
}

export function finishWifiDownload(runId: string, outcome: ReleaseNotifyRunOutcome): Promise<boolean> {
  return requireMethod('finishWifiDownload')(runId, outcome);
}

export function finishInboxNotifyRun(
  runId: string,
  outcome: ReleaseNotifyRunOutcome,
  error: string | null,
): Promise<boolean> {
  return requireMethod('finishInboxNotifyRun')(runId, outcome, error);
}

/** "Weiterspielen, wenn Kopfhörer verbunden werden" (device-local, default off). */
export function isAutoResumeOnHeadphonesAvailable(): boolean {
  return isNativeMethodAvailable('getAutoResumeOnHeadphones') && isNativeMethodAvailable('setAutoResumeOnHeadphones');
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Native ${what} returned ${JSON.stringify(value)} instead of a boolean`);
  }
  return value;
}

export async function getAutoResumeOnHeadphones(): Promise<boolean> {
  return requireBoolean(await requireMethod('getAutoResumeOnHeadphones')(), 'getAutoResumeOnHeadphones');
}

export async function setAutoResumeOnHeadphones(enabled: boolean): Promise<boolean> {
  const stored = requireBoolean(await requireMethod('setAutoResumeOnHeadphones')(enabled), 'setAutoResumeOnHeadphones');
  if (stored !== enabled) {
    throw new Error(`Native player kept auto-resume on headphones ${stored ? 'on' : 'off'} after the change`);
  }
  return stored;
}

export async function setAutoResumePlaybackContext(
  context: AutoResumePlaybackContext,
): Promise<AutoResumePlaybackContext> {
  const stored = await requireMethod('setAutoResumePlaybackContext')(
    context.remoteConnect,
    context.partyGuest,
    context.privateSession,
  );
  if (
    typeof stored !== 'object'
    || stored === null
    || stored.remoteConnect !== context.remoteConnect
    || stored.partyGuest !== context.partyGuest
    || stored.privateSession !== context.privateSession
  ) {
    throw new Error(`Native auto-resume context mismatch: sent ${JSON.stringify(context)}, stored ${JSON.stringify(stored)}`);
  }
  return stored;
}

export function openAudioOutputSwitcher(): Promise<AudioOutputSwitcherResult> {
  return requireMethod('openAudioOutputSwitcher')();
}

export function getAudioOutputDevices(): Promise<AudioOutputDevice[]> {
  return requireMethod('getAudioOutputDevices')();
}

export function getDeviceVolume(): Promise<DeviceVolumeState> {
  return requireMethod('getDeviceVolume')();
}

export function setDeviceVolume(
  volume: number,
  muted: boolean | null = null,
): Promise<DeviceVolumeState> {
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
    throw new Error(`Device volume must be between 0 and 1, got ${String(volume)}`);
  }
  return requireMethod('setDeviceVolume')(volume, muted);
}

export function setRemoteVolumeControl(
  active: boolean,
  currentVolume: number,
  maxVolume = 100,
  muted: boolean | null = null,
): Promise<RemoteVolumeControlState> {
  const safeMax = Math.max(1, Math.round(maxVolume));
  const safeCurrent = Math.max(0, Math.min(safeMax, Math.round(currentVolume)));
  return requireMethod('setRemoteVolumeControl')(active, safeCurrent, safeMax, muted);
}

export function extractArtworkPalette(uri: string): Promise<ArtworkPalette> {
  const trimmed = uri.trim();
  if (trimmed.length === 0) {
    return Promise.reject(new Error('Artwork URI must not be empty'));
  }
  return requireMethod('extractArtworkPalette')(trimmed);
}

export interface LyricsShareCardRequest {
  lines: readonly string[];
  title: string;
  artist: string;
  /** `#rrggbb`, cover-derived. */
  backgroundColor: string;
  shareText: string;
  chooserTitle: string;
}

export function shareLyricsCardNative(request: LyricsShareCardRequest): Promise<void> {
  return requireMethod('shareLyricsCard')(
    [...request.lines],
    request.title,
    request.artist,
    request.backgroundColor,
    request.shareText,
    request.chooserTitle,
  );
}

/** Hörjahr renderer (raw bridge; `src/wrapped/nativeExhibition.ts` decodes the results). */
export function loadWrappedExhibitionNative(payloadJson: string, stringsJson: string): Promise<string> {
  return requireMethod('wrappedLoadExhibition')(payloadJson, stringsJson);
}

export function renderWrappedFramesNative(
  snapshotId: string,
  exhibitId: string,
  width: number,
  height: number,
  frameCount: number,
  optionsJson: string,
): Promise<string> {
  return requireMethod('wrappedRenderFrames')(snapshotId, exhibitId, width, height, frameCount, optionsJson);
}

export function shareWrappedPostersNative(
  snapshotId: string,
  postersJson: string,
  optionsJson: string,
  shareText: string,
  chooserTitle: string,
): Promise<string> {
  return requireMethod('wrappedSharePosters')(snapshotId, postersJson, optionsJson, shareText, chooserTitle);
}

export function releaseWrappedNative(): Promise<null> {
  return requireMethod('wrappedRelease')();
}

export function setVisualizerEnabled(enabled: boolean): Promise<VisualizerState> {
  return requireMethod('setVisualizerEnabled')(enabled);
}

export function getVisualizerState(): Promise<VisualizerState> {
  return requireMethod('getVisualizerState')();
}

export function subscribeVisualizerFrames(
  listener: (frame: VisualizerFrameEvent) => void,
): () => void {
  const emitter = createPlayerEventEmitter();
  const subscription = emitter.addListener('LoggeRythmVisualizerFrame', listener);
  return () => {
    subscription.remove();
  };
}

export function subscribeRemoteVolumeEvents(
  listener: (event: RemoteVolumeEvent) => void,
): () => void {
  const emitter = createPlayerEventEmitter();
  const subscription = emitter.addListener('LoggeRythmRemoteVolume', listener);
  return () => {
    subscription.remove();
  };
}

export function subscribeDeviceVolumeEvents(
  listener: (event: DeviceVolumeState) => void,
): () => void {
  const emitter = createPlayerEventEmitter();
  const subscription = emitter.addListener('LoggeRythmDeviceVolume', listener);
  return () => {
    subscription.remove();
  };
}
