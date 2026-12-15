import { registerRootComponent } from 'expo';
import { AppRegistry } from 'react-native';
import Player from './src/player/player';
import { hydrateApiBaseFromStoredSession } from './src/api/client';

import App from './App';
import {
  drainDurablePlaybackEvents,
  handleBackgroundPlaybackEvent,
} from './src/player/controller';
import { PLAYBACK_EVENT_HEADLESS_TASK } from './src/player/playbackEventJournal';
import { runDiagnosticsUploadHeadlessTask } from './src/diagnostics/diagnosticsRuntime';
import { DIAGNOSTICS_UPLOAD_HEADLESS_TASK } from './src/diagnostics/diagnosticsUploader';
import {
  RELEASE_NOTIFY_HEADLESS_TASK,
  runReleaseNotifyHeadlessTask,
} from './src/notifications/releaseNotifyRuntime';
import {
  INBOX_NOTIFY_HEADLESS_TASK,
  runInboxNotifyHeadlessTask,
} from './src/notifications/inboxNotifyRuntime';

// Native owns scheduling and the durable lease. Foreground requests coalesce
// with this same drain, so React startup cannot process one event twice.
AppRegistry.registerHeadlessTask(
  PLAYBACK_EVENT_HEADLESS_TASK,
  () => async () => {
    try {
      await hydrateApiBaseFromStoredSession();
      await drainDurablePlaybackEvents();
    } catch {
      // Native owns the encrypted event, lease, and an already committed WorkManager successor.
      // Finishing this attempt immediately avoids React Native holding the worker/service until
      // its task timeout; the event remains unacknowledged and is retried by native scheduling.
    }
  },
);

// Native WorkManager starts this when the diagnostics outbox holds consented events. Unlike the
// playback drain it does not swallow failures: the task reports "retry" to the waiting worker,
// logs the error and rethrows, so WorkManager backs off and tries again.
AppRegistry.registerHeadlessTask(
  DIAGNOSTICS_UPLOAD_HEADLESS_TASK,
  () => runDiagnosticsUploadHeadlessTask,
);

// Native WorkManager starts this about every 12 hours while "Benachrichtigungen bei
// Neuerscheinungen" is on. Failures are reported to the worker (diagnostics outbox + backoff).
AppRegistry.registerHeadlessTask(
  RELEASE_NOTIFY_HEADLESS_TASK,
  () => (data: unknown) => runReleaseNotifyHeadlessTask(data),
);

// Native WorkManager starts this about every 30 minutes while "Benachrichtigungen bei
// Empfehlungen von Freund:innen" is on. Failures are reported like the release check's.
AppRegistry.registerHeadlessTask(
  INBOX_NOTIFY_HEADLESS_TASK,
  () => (data: unknown) => runInboxNotifyHeadlessTask(data),
);

AppRegistry.registerHeadlessTask('LoggeRythmWifiDownload', () => async (data) => {
  const { runWifiDownload } = await import('./src/offline/wifiQueueTask');
  await runWifiDownload(data);
});

// Android: register before the app. Transport controls remain native,
// while progress/error compatibility events retain recovery behavior.
Player.registerBackgroundEventHandler(
  () => async (event) => {
    await hydrateApiBaseFromStoredSession();
    await handleBackgroundPlaybackEvent(event);
  },
);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
