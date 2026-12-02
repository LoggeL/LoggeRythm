const { withAndroidManifest } = require('expo/config-plugins');

const RECEIVER_NAME = 'top.logge.loggerythm.player.LoggeRythmAlarmReceiver';
const SERVICE_NAME = 'top.logge.loggerythm.player.LoggeRythmAlarmService';

// setAlarmClock is an exact alarm: from Android 12 (API 31) it needs SCHEDULE_EXACT_ALARM, which
// the user can revoke and which is only declared up to API 32; from API 33 USE_EXACT_ALARM (an
// alarm-clock app's install-time grant) covers it. LoggeRythmMusicAlarm checks
// canScheduleExactAlarms() and fails with alarm-exact-permission-missing. Full-screen intent lets
// the alarm notification light up the lock screen; POST_NOTIFICATIONS carries Schlummern/Aus and
// the failure text.
const PERMISSIONS = Object.freeze([
  'android.permission.USE_EXACT_ALARM',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.WAKE_LOCK',
]);

// Extra attributes per permission (the whole entry is rewritten, so a stale value cannot linger).
const PERMISSION_ATTRIBUTES = Object.freeze({
  'android.permission.SCHEDULE_EXACT_ALARM': Object.freeze({ 'android:maxSdkVersion': '32' }),
});

// Every event after which the AlarmManager trigger must be armed again. LOCKED_BOOT_COMPLETED
// re-arms it before the first unlock after a reboot (receiver and service are direct-boot aware).
const RESCHEDULE_ACTIONS = Object.freeze([
  'android.intent.action.LOCKED_BOOT_COMPLETED',
  'android.intent.action.BOOT_COMPLETED',
  'android.intent.action.MY_PACKAGE_REPLACED',
  'android.intent.action.TIME_SET',
  'android.intent.action.TIMEZONE_CHANGED',
]);

function upsertPermissions(manifest) {
  manifest['uses-permission'] = manifest['uses-permission'] || [];
  for (const name of PERMISSIONS) {
    const attributes = { 'android:name': name, ...(PERMISSION_ATTRIBUTES[name] ?? {}) };
    const matches = manifest['uses-permission'].filter((entry) => entry.$?.['android:name'] === name);
    if (matches.length > 1) throw new Error(`withAndroidMusicAlarm: ${name} is declared ${matches.length} times`);
    if (matches.length === 0) manifest['uses-permission'].push({ $: attributes });
    else matches[0].$ = attributes;
  }
}

function upsertByName(list, name) {
  let entry = list.find((candidate) => candidate.$?.['android:name'] === name);
  if (!entry) {
    entry = { $: {} };
    list.push(entry);
  }
  for (const key of Object.keys(entry)) delete entry[key];
  return entry;
}

function configureManifestObject(manifest) {
  const application = manifest.application?.[0];
  if (!application) throw new Error('withAndroidMusicAlarm: <application> not found');
  upsertPermissions(manifest);

  application.receiver = application.receiver || [];
  const receiver = upsertByName(application.receiver, RECEIVER_NAME);
  // Not exported: protected system broadcasts still arrive; FIRE only via the app's PendingIntent.
  receiver.$ = { 'android:name': RECEIVER_NAME, 'android:exported': 'false', 'android:directBootAware': 'true' };
  receiver['intent-filter'] = [
    { action: RESCHEDULE_ACTIONS.map((name) => ({ $: { 'android:name': name } })) },
  ];

  application.service = application.service || [];
  const service = upsertByName(application.service, SERVICE_NAME);
  service.$ = {
    'android:name': SERVICE_NAME,
    'android:exported': 'false',
    'android:directBootAware': 'true',
    'android:foregroundServiceType': 'mediaPlayback',
  };
  return manifest;
}

function withAndroidMusicAlarm(config) {
  return withAndroidManifest(config, (cfg) => {
    configureManifestObject(cfg.modResults.manifest);
    return cfg;
  });
}

module.exports = withAndroidMusicAlarm;
module.exports.configureManifestObject = configureManifestObject;
module.exports.PERMISSIONS = PERMISSIONS;
module.exports.PERMISSION_ATTRIBUTES = PERMISSION_ATTRIBUTES;
module.exports.RESCHEDULE_ACTIONS = RESCHEDULE_ACTIONS;
