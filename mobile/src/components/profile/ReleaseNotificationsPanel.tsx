import React, { useEffect, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { strings } from '../../localization';
import {
  getReleaseNotificationsAccess,
  getReleaseNotificationsEnabled,
  isNativeMethodAvailable,
  setReleaseNotificationsEnabled,
} from '../../player/nativeAudioCraft';
import { AppText } from '../ui';
import { ProfileGroup } from './ProfileGroup';
import { ToggleRow } from './PrivacySettingsPanel';

/** Android 13+ needs the runtime grant; asked only when the listener switches the feature on. */
export async function ensureNotificationPermission(
  platform: { OS: string; Version: number | string } = Platform,
  permissions: Pick<typeof PermissionsAndroid, 'request' | 'PERMISSIONS' | 'RESULTS'> = PermissionsAndroid,
): Promise<boolean> {
  if (platform.OS !== 'android' || Number(platform.Version) < 33) return true;
  const result = await permissions.request(permissions.PERMISSIONS.POST_NOTIFICATIONS);
  return result === permissions.RESULTS.GRANTED;
}

export interface ReleaseNotificationsPanelViewProps {
  enabled: boolean | null;
  /** Whether Android blocks the app's notifications; null until checked. */
  blocked: boolean | null;
  saving: boolean;
  error: string | null;
  onChange: (next: boolean) => void;
}

export function ReleaseNotificationsPanelView({
  enabled,
  blocked,
  saving,
  error,
  onChange,
}: ReleaseNotificationsPanelViewProps) {
  const copy = strings.profile.releaseNotifications;
  return (
    <ProfileGroup testID="profile-release-notifications" icon="bell-outline" title={copy.title}>
      <ToggleRow
        testID="profile-release-notifications-toggle"
        label={copy.label}
        hint={copy.hint}
        value={enabled === true}
        disabled={saving || enabled === null}
        onChange={onChange}
      />
      {enabled === true && blocked === true ? (
        <AppText
          testID="profile-release-notifications-blocked"
          accessibilityRole="alert"
          variant="callout"
          color="danger"
        >
          {copy.blockedInSystem}
        </AppText>
      ) : null}
      {error !== null ? (
        <AppText
          testID="profile-release-notifications-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
        >
          {error}
        </AppText>
      ) : null}
    </ProfileGroup>
  );
}

/** "Benachrichtigungen bei Neuerscheinungen": device-local switch, default off (Android only). */
export default function ReleaseNotificationsPanel() {
  const supported = Platform.OS === 'android' && isNativeMethodAvailable('setReleaseNotificationsEnabled');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [blocked, setBlocked] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!supported) return;
    let active = true;
    getReleaseNotificationsEnabled().then(
      (value) => { if (active) setEnabled(value); },
      (cause: unknown) => {
        console.error('[LoggeRythm] Reading the release notification setting failed:', cause);
        if (active) setError(strings.profile.releaseNotifications.loadFailed);
      },
    );
    return () => { active = false; };
  }, [supported]);

  // Checked on mount and whenever the app returns to the foreground (e.g. from the system settings).
  useEffect(() => {
    if (!supported) return;
    let active = true;
    const check = () => {
      getReleaseNotificationsAccess().then(
        (access) => { if (active) setBlocked(access.blocked); },
        (cause: unknown) => {
          console.error('[LoggeRythm] Checking whether Android allows notifications failed:', cause);
          if (active) setError(strings.profile.releaseNotifications.accessCheckFailed);
        },
      );
    };
    check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [supported]);

  if (!supported) return null;

  const change = async (next: boolean) => {
    const copy = strings.profile.releaseNotifications;
    setSaving(true);
    setError(null);
    try {
      if (next && !(await ensureNotificationPermission())) {
        setError(copy.permissionDenied);
        return;
      }
      setEnabled(await setReleaseNotificationsEnabled(next));
      setBlocked((await getReleaseNotificationsAccess()).blocked);
    } catch (cause) {
      console.error('[LoggeRythm] Saving the release notification setting failed:', cause);
      setError(copy.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ReleaseNotificationsPanelView
      enabled={enabled}
      blocked={blocked}
      saving={saving}
      error={error}
      onChange={(next) => void change(next)}
    />
  );
}
