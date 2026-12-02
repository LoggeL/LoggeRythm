import { AppState } from 'react-native';
import {
  captureSessionGuard,
  hasSession,
  hydrateApiBaseFromStoredSession,
} from '../api/client';
import { getPlaybackSettings, uploadDiagnosticEvents } from '../api/endpoints';
import { musicQueryClient, queryKeys } from '../data';
import {
  acknowledgeDiagnosticsOutbox,
  clearDiagnosticsOutbox,
  enqueueDiagnosticsUpload,
  finishDiagnosticsUploadRun,
  getDiagnosticsConsent,
  readDiagnosticsOutbox,
  setDiagnosticsConsent,
} from '../player/nativeAudioCraft';
import {
  createDiagnosticsUploader,
  type DiagnosticsUploader,
  type DiagnosticsUploadOutcome,
} from './diagnosticsUploader';

/*
 * The app's wiring of the diagnostics uploader: native outbox, cookie-session API client, and the
 * three triggers (settings sync with consent on, app foreground, WorkManager headless task).
 */

let uploader: DiagnosticsUploader | null = null;

function isProfileSettingsKey(queryKey: readonly unknown[]): boolean {
  const privateRoot = queryKeys.profile.privateRoot();
  return (
    privateRoot.every((part, index) => queryKey[index] === part)
    && queryKey[queryKey.length - 1] === 'settings'
  );
}

export function diagnosticsUploader(): DiagnosticsUploader {
  uploader ??= createDiagnosticsUploader({
    getConsent: getDiagnosticsConsent,
    setConsent: setDiagnosticsConsent,
    readBatch: readDiagnosticsOutbox,
    acknowledge: acknowledgeDiagnosticsOutbox,
    upload: uploadDiagnosticEvents,
    fetchSettings: () => getPlaybackSettings(),
    onServerSettings: () => {
      // the profile toggles must show the server's consent, not the one the server refused
      void musicQueryClient.invalidateQueries({
        predicate: (query) => isProfileSettingsKey(query.queryKey),
      });
    },
    // hasSession first: without a session there is nothing to capture, which is not an error
    captureSession: async () => ((await hasSession()) ? captureSessionGuard() : null),
    now: () => Date.now(),
    error: (message, ...details) => console.error(message, ...details),
  });
  return uploader;
}

/** Hands the outbox to native WorkManager (network constraint, backoff); failures are logged. */
function scheduleBackgroundUpload(trigger: string, why: string): void {
  void Promise.resolve()
    .then(() => enqueueDiagnosticsUpload())
    .catch((cause: unknown) => {
      console.error(
        `[LoggeRythm] Diagnostics upload (${trigger}) ${why}, and scheduling the background retry failed; `
          + 'events stay in the outbox until the next trigger:',
        cause,
      );
    });
}

/**
 * Foreground trigger: runs one upload pass and logs its failure loudly. Listeners never see
 * diagnostics problems; the events stay in the outbox. A pass that ends in "retry" or fails is
 * handed to native WorkManager, which retries with backoff.
 */
export function requestDiagnosticsUpload(trigger: 'settings-sync' | 'foreground'): void {
  void diagnosticsUploader()
    .upload()
    .then(
      (outcome) => {
        if (outcome.kind === 'retry') scheduleBackgroundUpload(trigger, `ended in retry (${outcome.reason})`);
      },
      (cause: unknown) => {
        console.error(`[LoggeRythm] Diagnostics upload (${trigger}) failed; events stay in the outbox:`, cause);
        scheduleBackgroundUpload(trigger, 'failed');
      },
    );
}

/** Uploads whenever the app comes to the foreground; returns the unsubscribe function. */
export function startDiagnosticsForegroundUploads(): () => void {
  const subscription = AppState.addEventListener('change', (state) => {
    if (state === 'active') requestDiagnosticsUpload('foreground');
  });
  return () => subscription.remove();
}

function headlessRunId(data: unknown): string {
  const runId = (data as { runId?: unknown } | null | undefined)?.runId;
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('Diagnostics upload headless task started without a runId');
  }
  return runId;
}

function runOutcome(outcome: DiagnosticsUploadOutcome): 'done' | 'retry' {
  return outcome.kind === 'retry' ? 'retry' : 'done';
}

/**
 * Headless task "LoggeRythmDiagnosticsUpload" (started by LoggeRythmDiagnosticsUploadWorker).
 * Reports "done" or "retry" to the waiting worker. A failure is logged, reported as "retry" (so
 * WorkManager backs off and tries again) and rethrown; it is never swallowed.
 */
export async function runDiagnosticsUploadHeadlessTask(data: unknown): Promise<void> {
  const runId = headlessRunId(data);
  let outcome: DiagnosticsUploadOutcome;
  try {
    await hydrateApiBaseFromStoredSession();
    outcome = await diagnosticsUploader().upload();
  } catch (error) {
    console.error('[LoggeRythm] Background diagnostics upload failed; WorkManager retries it:', error);
    await finishDiagnosticsUploadRun(runId, 'retry');
    throw error;
  }
  await finishDiagnosticsUploadRun(runId, runOutcome(outcome));
}

/**
 * "Diagnosedaten löschen": with the uploader held (no pass running, none starting), empties the
 * native outbox and then runs [deleteOnServer]. Local first, so nothing still waiting in the
 * outbox is uploaded after the server delete; held, so a batch read before the clear cannot be
 * POSTed after it. A failed local clear rejects before the server is asked.
 */
export function deleteDiagnosticsEverywhere<T>(deleteOnServer: () => Promise<T>): Promise<T> {
  return diagnosticsUploader().runExclusive(async () => {
    await clearDiagnosticsOutbox();
    return deleteOnServer();
  });
}
