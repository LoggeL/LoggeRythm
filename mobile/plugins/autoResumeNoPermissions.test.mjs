import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.join(here, '..');
const moduleRoot = path.join(mobileRoot, 'modules', 'loggerythm-player', 'android', 'src', 'main');
const javaRoot = path.join(moduleRoot, 'java', 'top', 'logge', 'loggerythm', 'player');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

/**
 * "Weiterspielen, wenn Kopfhörer verbunden werden" works only while the playback service is
 * alive: it must not add a Bluetooth receiver, a Bluetooth permission or any other permission.
 */
describe('auto-resume on headphones adds no permissions', () => {
  it('keeps the module manifest permission set unchanged', () => {
    const manifest = read(moduleRoot, 'AndroidManifest.xml');
    const permissions = [...manifest.matchAll(/<uses-permission\s+android:name="([^"]+)"/g)].map((m) => m[1]).sort();
    expect(permissions).toEqual([
      // The Wi-Fi download worker checks connectivity. withOfflineDownloads also declares it.
      'android.permission.ACCESS_NETWORK_STATE',
      'android.permission.ACCESS_WIFI_STATE',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'android.permission.INTERNET',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.RECEIVE_BOOT_COMPLETED',
      'android.permission.RECORD_AUDIO',
      'android.permission.VIBRATE',
      'android.permission.WAKE_LOCK',
    ]);
    expect(manifest).not.toMatch(/BLUETOOTH/);
    expect(manifest).not.toMatch(/ACL_CONNECTED|HEADSET_PLUG|AUDIO_BECOMING_NOISY/);
  });

  it('keeps the app config permission list unchanged and Bluetooth-free', () => {
    const app = JSON.parse(read(mobileRoot, 'app.json'));
    expect(app.expo.android.permissions).toEqual([
      'INTERNET',
      'WAKE_LOCK',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'POST_NOTIFICATIONS',
    ]);
    for (const file of fs.readdirSync(here).filter((name) => name.endsWith('.js'))) {
      expect(read(here, file), file).not.toMatch(/BLUETOOTH_CONNECT|BLUETOOTH_SCAN|android\.permission\.BLUETOOTH/);
    }
  });

  it('uses the service device callback, not a receiver or a second callback', () => {
    const controller = read(javaRoot, 'LoggeRythmAutoResumeController.kt');
    const policy = read(javaRoot, 'LoggeRythmAutoResumePolicy.kt');
    const service = read(javaRoot, 'LoggeRythmMediaLibraryService.kt');
    for (const source of [controller, policy]) {
      expect(source).not.toMatch(/BroadcastReceiver|registerReceiver|BluetoothAdapter|registerAudioDeviceCallback/);
    }
    expect(service).toContain('soundRoutes.onOutputDevicesAdded = autoResume::onOutputDevicesAdded');
    expect(service).not.toContain('registerAudioDeviceCallback');
    const routes = read(javaRoot, 'LoggeRythmSoundRouteManager.kt');
    expect(routes.match(/\.registerAudioDeviceCallback\(/g)).toHaveLength(1);
  });
});
