import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = require('./withAndroidMusicAlarm');

describe('withAndroidMusicAlarm', () => {
  it('declares the alarm receiver, foreground service and permissions idempotently', () => {
    const manifest = {
      'uses-permission': [{ $: { 'android:name': 'android.permission.WAKE_LOCK' } }],
      application: [{ $: {}, activity: [] }],
    };
    plugin.configureManifestObject(manifest);
    plugin.configureManifestObject(manifest);

    const permissions = manifest['uses-permission'].map((entry) => entry.$['android:name']);
    expect(new Set(permissions).size).toBe(permissions.length);
    for (const name of plugin.PERMISSIONS) expect(permissions).toContain(name);
    // setAlarmClock is an exact alarm on Android 12+ (targetSdk 36).
    const permission = (name) => manifest['uses-permission'].find((entry) => entry.$['android:name'] === name).$;
    expect(permission('android.permission.USE_EXACT_ALARM')).toEqual({
      'android:name': 'android.permission.USE_EXACT_ALARM',
    });
    expect(permission('android.permission.SCHEDULE_EXACT_ALARM')).toEqual({
      'android:name': 'android.permission.SCHEDULE_EXACT_ALARM',
      'android:maxSdkVersion': '32',
    });

    const [application] = manifest.application;
    expect(application.receiver).toHaveLength(1);
    expect(application.receiver[0].$).toEqual({
      'android:name': 'top.logge.loggerythm.player.LoggeRythmAlarmReceiver',
      'android:exported': 'false',
      'android:directBootAware': 'true',
    });
    const actions = application.receiver[0]['intent-filter'][0].action.map((entry) => entry.$['android:name']);
    expect(actions).toEqual([...plugin.RESCHEDULE_ACTIONS]);
    expect(actions).toContain('android.intent.action.LOCKED_BOOT_COMPLETED');

    expect(application.service).toHaveLength(1);
    expect(application.service[0].$['android:foregroundServiceType']).toBe('mediaPlayback');
    expect(application.service[0].$['android:exported']).toBe('false');
    expect(application.service[0].$['android:directBootAware']).toBe('true');
  });

  it('caps an existing SCHEDULE_EXACT_ALARM declaration at API 32', () => {
    const manifest = {
      'uses-permission': [{ $: { 'android:name': 'android.permission.SCHEDULE_EXACT_ALARM' } }],
      application: [{ $: {} }],
    };
    plugin.configureManifestObject(manifest);
    const entries = manifest['uses-permission']
      .filter((entry) => entry.$['android:name'] === 'android.permission.SCHEDULE_EXACT_ALARM');
    expect(entries).toEqual([{ $: {
      'android:name': 'android.permission.SCHEDULE_EXACT_ALARM',
      'android:maxSdkVersion': '32',
    } }]);
  });

  it('fails loudly without an <application>', () => {
    expect(() => plugin.configureManifestObject({})).toThrow('<application> not found');
  });
});
