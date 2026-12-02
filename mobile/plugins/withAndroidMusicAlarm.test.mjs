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

    const [application] = manifest.application;
    expect(application.receiver).toHaveLength(1);
    expect(application.receiver[0].$).toEqual({
      'android:name': 'top.logge.loggerythm.player.LoggeRythmAlarmReceiver',
      'android:exported': 'false',
    });
    const actions = application.receiver[0]['intent-filter'][0].action.map((entry) => entry.$['android:name']);
    expect(actions).toEqual([...plugin.RESCHEDULE_ACTIONS]);

    expect(application.service).toHaveLength(1);
    expect(application.service[0].$['android:foregroundServiceType']).toBe('mediaPlayback');
    expect(application.service[0].$['android:exported']).toBe('false');
  });

  it('fails loudly without an <application>', () => {
    expect(() => plugin.configureManifestObject({})).toThrow('<application> not found');
  });
});
