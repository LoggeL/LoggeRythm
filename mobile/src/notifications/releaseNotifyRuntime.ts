import AsyncStorage from '@react-native-async-storage/async-storage';
import { hasSession, hydrateApiBaseFromStoredSession } from '../api/client';
import { getReleaseRadar, me } from '../api/endpoints';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data/queryClient';
import { activateLocale, strings } from '../localization';
import { readPersistedLocale } from '../localization/localeStorage';
import { finishReleaseNotifyRun, postReleaseNotifications } from '../player/nativeAudioCraft';
import {
  albumDeepLink,
  decodeReleaseNotifyState,
  planReleaseNotifications,
  RADAR_DEEP_LINK,
  releaseNotifyStorageKey,
  type NewRelease,
} from './releaseNotify';

export const RELEASE_NOTIFY_HEADLESS_TASK = 'LoggeRythmReleaseNotify';

export interface ReleaseNotifyDeps {
  prepare(): Promise<void>;
  hasSession(): Promise<boolean>;
  accountScope(): Promise<string>;
  fetchRadar: typeof getReleaseRadar;
  readState(key: string): Promise<string | null>;
  writeState(key: string, value: string): Promise<void>;
  post(releases: NewRelease[]): Promise<number>;
  /** The check's clock; a release older than a week is not announced. */
  now(): Date;
}

export type ReleaseNotifyResult =
  | { kind: 'no-session' }
  | { kind: 'seeded'; remembered: number }
  | { kind: 'checked'; posted: number };

/**
 * One background check. Notifications are posted before the state is saved: a failed save
 * repeats them on the next run instead of silently losing releases, and the failure is reported.
 */
export async function checkNewReleases(deps: ReleaseNotifyDeps): Promise<ReleaseNotifyResult> {
  await deps.prepare();
  // Logged out: nothing to check until someone signs in again; not a failure.
  if (!(await deps.hasSession())) return { kind: 'no-session' };
  const scope = await deps.accountScope();
  const key = releaseNotifyStorageKey(scope);
  const state = decodeReleaseNotifyState(await deps.readState(key));
  const plan = planReleaseNotifications(await deps.fetchRadar(), state, deps.now());
  // A full radar batch can outlive a session or server switch. Neither post
  // nor seed possibly foreign releases into the previous account's state.
  if (!(await deps.hasSession())) return { kind: 'no-session' };
  if (await deps.accountScope() !== scope) throw new Error('Release notification account changed during refresh');
  const posted = plan.releases.length > 0 ? await deps.post(plan.releases) : 0;
  if (posted !== plan.releases.length) {
    throw new Error(`Posted ${posted} of ${plan.releases.length} release notifications`);
  }
  await deps.writeState(key, JSON.stringify(plan.nextState));
  return plan.seeded
    ? { kind: 'seeded', remembered: plan.nextState.notifiedAlbumIds.length }
    : { kind: 'checked', posted };
}

export function releaseNotificationBatch(releases: NewRelease[]) {
  const copy = strings.profile.releaseNotifications;
  return {
    channelName: copy.channelName,
    channelDescription: copy.channelDescription,
    summaryTitle: copy.summaryTitle(releases.length),
    summaryUrl: RADAR_DEEP_LINK,
    items: releases.map((release) => ({
      albumId: release.albumId,
      title: copy.notificationTitle(release.artist),
      text: release.album,
      url: albumDeepLink(release.albumId),
    })),
  };
}

const appDeps: ReleaseNotifyDeps = {
  prepare: async () => {
    activateLocale(await readPersistedLocale(AsyncStorage));
    await hydrateApiBaseFromStoredSession();
  },
  hasSession,
  accountScope: async () => musicCacheScope(getCurrentApiBase(), (await me()).id),
  fetchRadar: (signal) => getReleaseRadar(signal, true),
  readState: (key) => AsyncStorage.getItem(key),
  writeState: (key, value) => AsyncStorage.setItem(key, value),
  post: (releases) => postReleaseNotifications(releaseNotificationBatch(releases)),
  now: () => new Date(),
};

function headlessRunId(data: unknown): string {
  const runId = (data as { runId?: unknown } | null | undefined)?.runId;
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('Release notify headless task started without a runId');
  }
  return runId;
}

/**
 * Headless task "LoggeRythmReleaseNotify" (started by LoggeRythmReleaseNotifyWorker). A failure
 * is reported as "retry" with its message: native records it in the diagnostics outbox and
 * WorkManager backs off. It is logged and rethrown, never shown to the listener as a toast.
 */
export async function runReleaseNotifyHeadlessTask(
  data: unknown,
  deps: ReleaseNotifyDeps = appDeps,
  finish: typeof finishReleaseNotifyRun = finishReleaseNotifyRun,
): Promise<void> {
  const runId = headlessRunId(data);
  try {
    await checkNewReleases(deps);
  } catch (error) {
    console.error('[LoggeRythm] Release notification check failed; WorkManager retries it:', error);
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    await finish(runId, 'retry', message);
    throw error;
  }
  await finish(runId, 'done', null);
}
