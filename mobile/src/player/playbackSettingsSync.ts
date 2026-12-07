import type { PlaybackSettings } from '../api/types';
import { musicQueryClient, musicQueries } from '../data';
import {
  allowsAnyDiagnostics,
  diagnosticsConsentFromSettings,
  NO_DIAGNOSTICS_CONSENT,
} from '../diagnostics/diagnosticsConsent';
import { resetPrivateSession, setPrivateSessionFromSettings } from './privateSession';
import {
  resetAudioQualityPreference,
  setAudioQualityPreference,
} from './qualityPreference';

async function loadNativeAudioCraft(): Promise<typeof import('./nativeAudioCraft') | null> {
  try {
    return await import('./nativeAudioCraft');
  } catch (error) {
    if (process.env.VITEST === 'true') return null;
    throw new Error(
      `Failed to load nativeAudioCraft for playback settings sync: ${(error as Error).message}`,
    );
  }
}

async function loadNativePlayer(): Promise<typeof import('./player').default | null> {
  try {
    return (await import('./player')).default;
  } catch (error) {
    if (process.env.VITEST === 'true') return null;
    throw new Error(
      `Failed to load native player for playback settings sync: ${(error as Error).message}`,
    );
  }
}

async function pushNativeAutoRadio(enabled: boolean): Promise<void> {
  const player = await loadNativePlayer();
  if (player === null || typeof player.getSnapshot !== 'function' || !player.getSnapshot().isSetup) {
    return;
  }
  player.setAutoRadioEnabled(enabled);
  await player.flush();
  if (player.isAutoRadioEnabled() !== enabled) {
    throw new Error(`Native player kept Autoplay ${enabled ? 'off' : 'on'} after sync`);
  }
}

async function loadDiagnosticsRuntime(): Promise<typeof import('../diagnostics/diagnosticsRuntime')> {
  try {
    return await import('../diagnostics/diagnosticsRuntime');
  } catch (error) {
    throw new Error(
      `Failed to load the diagnostics uploader for playback settings sync: ${(error as Error).message}`,
    );
  }
}

type NativeAudioCraft = typeof import('./nativeAudioCraft');

function reportSkipped(what: string): void {
  console.error(
    `[LoggeRythm] Not applying ${what}: the account signed out or changed before they arrived`,
  );
}

async function pushDiagnosticsConsent(craft: NativeAudioCraft, settings: PlaybackSettings): Promise<void> {
  // without `privacy` the server cannot take diagnostics: all off (purges the outbox)
  const consent = diagnosticsConsentFromSettings(settings);
  await craft.setDiagnosticsConsent(consent);
  if (allowsAnyDiagnostics(consent)) {
    (await loadDiagnosticsRuntime()).requestDiagnosticsUpload('settings-sync');
  }
}

/**
 * Push only the account's diagnostics consent to native (the profile's privacy toggles await it,
 * so a save reports success only once the device applies it). With any consent on, an upload pass
 * follows. [isStillCurrent] false: the account left meanwhile and nothing is applied.
 */
export async function applyNativeDiagnosticsConsent(
  settings: PlaybackSettings,
  isStillCurrent: () => boolean = () => true,
): Promise<void> {
  const craft = await loadNativeAudioCraft();
  if (craft === null || !craft.isNativeMethodAvailable('setDiagnosticsConsent')) return;
  if (!isStillCurrent()) {
    reportSkipped('the diagnostics consent');
    return;
  }
  await pushDiagnosticsConsent(craft, settings);
}

/**
 * Push account-level playback preferences (stream quality tier, native crossfade,
 * DJ transitions, gapless albums and the diagnostics consent) into the in-memory quality store and the
 * native Media3 engines. With any diagnostics consent on, an upload pass follows.
 *
 * The diagnostics consent, crossfade and DJ transitions are applied independently: a failure of
 * one (a diagnostics fault, a missing media service) never keeps the others from being applied.
 * Every failure is rethrown together, each part named. [isStillCurrent] false (the account signed
 * out or changed while the settings were on their way): nothing is applied.
 */
export async function syncNativePlaybackSettings(
  settings: PlaybackSettings,
  isStillCurrent: () => boolean = () => true,
): Promise<void> {
  if (!isStillCurrent()) {
    reportSkipped('the account playback settings');
    return;
  }
  setPrivateSessionFromSettings(settings);
  if (settings.preferred_quality !== undefined) {
    setAudioQualityPreference(settings.preferred_quality);
  }
  const craft = await loadNativeAudioCraft();
  if (craft === null) return;
  if (!isStillCurrent()) {
    reportSkipped('the account playback settings');
    return;
  }
  const parts: { name: string; run: () => Promise<unknown> }[] = [];
  if (craft.isNativeMethodAvailable('setDiagnosticsConsent')) {
    parts.push({ name: 'diagnostics consent', run: () => pushDiagnosticsConsent(craft, settings) });
  }
  if (craft.isNativeMethodAvailable('setCrossfadeConfig')) {
    parts.push({
      name: 'crossfade',
      run: () => craft.setCrossfadeConfig(settings.crossfade_enabled, settings.crossfade_duration_sec),
    });
  }
  if (craft.isNativeMethodAvailable('setDjTransitionsEnabled')) {
    parts.push({
      name: 'DJ transitions',
      run: () => craft.setDjTransitionsEnabled(settings.dj_transitions_enabled === true),
    });
  }
  if (craft.isNativeMethodAvailable('setGaplessAlbumsEnabled')) {
    parts.push({
      name: 'gapless albums',
      // absent only from a server that predates the setting: its default, on
      run: () => craft.setGaplessAlbumsEnabled(settings.gapless_albums_enabled !== false),
    });
  }
  parts.push({
    name: 'auto radio',
    // absent only from a server that predates the setting: its default, on
    run: () => pushNativeAutoRadio(settings.auto_radio_enabled !== false),
  });
  // Promise.resolve().then: a part that throws synchronously still lets the others run
  const results = await Promise.allSettled(parts.map((part) => Promise.resolve().then(part.run)));
  const failures = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${parts[index]!.name}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`]
      : [],
  );
  if (failures.length > 0) {
    throw new Error(`Failed to apply native playback settings (${failures.join('; ')})`);
  }
}

/**
 * Reset account-scoped quality and native crossfade state on sign-out or account switch
 * so an outgoing account's preferences never leak into another session.
 */
export function resetNativePlaybackSettings(): void {
  resetAudioQualityPreference();
  resetPrivateSession();
  const craftLoad = loadNativeAudioCraft();
  void craftLoad
    .then((craft) => {
      if (craft !== null && craft.isNativeMethodAvailable('setCrossfadeConfig')) {
        return craft.setCrossfadeConfig(false, 0);
      }
      return undefined;
    })
    .then(() => loadNativeAudioCraft())
    .then((craft) => {
      if (craft !== null && craft.isNativeMethodAvailable('setDjTransitionsEnabled')) {
        return craft.setDjTransitionsEnabled(false);
      }
      return undefined;
    })
    .then(() => loadNativeAudioCraft())
    .then((craft) => {
      // back to the default (on) for whoever signs in next
      if (craft !== null && craft.isNativeMethodAvailable('setGaplessAlbumsEnabled')) {
        return craft.setGaplessAlbumsEnabled(true);
      }
      return undefined;
    })
    .catch((cause: unknown) => {
      console.error('[LoggeRythm] Failed to reset native crossfade config on sign-out:', cause);
    });
  // Separate chain: reset Auto-Radio back to its default (on) so a previous
  // account's opt-out never silences the next listener's queue.
  void pushNativeAutoRadio(true).catch((cause: unknown) => {
    console.error('[LoggeRythm] Failed to reset native Auto-Radio on sign-out:', cause);
  });
  // Separate chain: the diagnostics reset does not need the media service and must not depend on
  // the crossfade reset succeeding. All off is persisted natively and purges this account's outbox.
  void craftLoad
    .then((craft) => {
      if (craft !== null && craft.isNativeMethodAvailable('setDiagnosticsConsent')) {
        return craft.setDiagnosticsConsent({ ...NO_DIAGNOSTICS_CONSENT });
      }
      return undefined;
    })
    .catch((cause: unknown) => {
      console.error('[LoggeRythm] Failed to reset the native diagnostics consent on sign-out:', cause);
    });
}

/**
 * Hydrate account playback settings (`GET /api/me/settings`) once per approved
 * session after player bootstrap, applying `preferred_quality` and native
 * crossfade without requiring the user to visit ProfileScreen first.
 */
export async function hydrateAccountPlaybackSettings(
  accountScope: string,
  isStillCurrent: () => boolean = () => true,
): Promise<void> {
  const settings = await musicQueryClient.fetchQuery(
    musicQueries.playbackSettings(accountScope),
  );
  if (!isStillCurrent()) return;
  await syncNativePlaybackSettings(settings, isStillCurrent);
}
