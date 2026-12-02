const { withAndroidManifest } = require('expo/config-plugins');

const RECEIVER_NAME = 'top.logge.loggerythm.player.LoggeRythmAlarmReceiver';
const SERVICE_NAME = 'top.logge.loggerythm.player.LoggeRythmAlarmService';

// setAlarmClock needs no exact-alarm permission. Full-screen intent lets the alarm notification
// light up the lock screen; POST_NOTIFICATIONS carries Schlummern/Aus and the failure text.
const PERMISSIONS = Object.freeze([
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.WAKE_LOCK',
]);

// Every event after which the AlarmManager trigger must be armed again.
const RESCHEDULE_ACTIONS = Object.freeze([
  'android.intent.action.BOOT_COMPLETED',
  'android.intent.action.MY_PACKAGE_REPLACED',
  'android.intent.action.TIME_SET',
  'android.intent.action.TIMEZONE_CHANGED',
]);

function upsertPermissions(manifest) {
  manifest['uses-permission'] = manifest['uses-permission'] || [];
  for (const name of PERMISSIONS) {
    const present = manifest['uses-permission'].some((entry) => entry.$?.['android:name'] === name);
    if (!present) manifest['uses-permission'].push({ $: { 'android:name': name } });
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
  receiver.$ = { 'android:name': RECEIVER_NAME, 'android:exported': 'false' };
  receiver['intent-filter'] = [
    { action: RESCHEDULE_ACTIONS.map((name) => ({ $: { 'android:name': name } })) },
  ];

  application.service = application.service || [];
  const service = upsertByName(application.service, SERVICE_NAME);
  service.$ = {
    'android:name': SERVICE_NAME,
    'android:exported': 'false',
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
module.exports.RESCHEDULE_ACTIONS = RESCHEDULE_ACTIONS;
