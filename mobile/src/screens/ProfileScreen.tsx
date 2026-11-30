import React, { useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { resolveServerUrl } from '../api/url';
import { useAuth } from '../auth/AuthContext';
import AdminHubPanel from '../components/profile/AdminHubPanel';
import AndroidUpdateCard from '../components/profile/AndroidUpdateCard';
import { ProfileBottomSafeSpacer } from '../components/profile/ProfileChrome';
import { ProfileSettingsMenu } from '../components/profile/ProfileOverviewNavigation';
import { ProfileIdentityCard } from '../components/profile/ProfileSections';
import { useAndroidUpdatePlacement } from '../components/profile/useAndroidUpdatePlacement';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data';
import { useBottomInset } from '../hooks/useBottomInset';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, tvFocusRegistry, useTvEnvironment, useTvFocusReturn } from '../tv';
import { androidUpdateStore } from '../update/androidUpdateStore';

export { ProfileBottomSafeSpacer };

export interface ProfileScreenProps {
  onOpenPlaybackSettings: () => void;
  onOpenDevicesStorageSettings: () => void;
  onOpenAccountAppSettings: () => void;
  onOpenInsights: () => void;
}

function safeAvatarUri(value: string | null, apiBase: string): string | null {
  if (!value) return null;
  try {
    return resolveServerUrl(value, apiBase);
  } catch (error) {
    throw new Error('Profile avatar URL is invalid for the selected server', { cause: error });
  }
}

/**
 * Restores TV scope focus on focus changes and pops the `'tv-profile'` focus
 * checkpoint pushed by `navigation.tsx` when leaving Profile on Android TV.
 * Isolated in a child component so `ProfileScreen` keeps its hook order simple.
 */
export function ProfileTvFocusEffect() {
  const isFocused = useIsFocused();
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'profile', active: isFocused, enabled: tv.isTv });
  useEffect(() => {
    if (!tv.isTv) return undefined;
    return () => {
      tvFocusRegistry.popAndRestore();
    };
  }, [tv.isTv]);
  return null;
}

/**
 * Mounts the urgent Android update card at the top of Profile when an update
 * or unacknowledged install failure waits for the user, while suppressing
 * duplicate TalkBack announcements whenever a settings sub-screen covers Profile.
 */
export function ProfileUrgentUpdateCard() {
  const isFocused = useIsFocused();
  const focusedRef = useRef(isFocused);
  useEffect(() => {
    focusedRef.current = isFocused;
  }, [isFocused]);

  return <AndroidUpdateCard shouldAnnounce={() => focusedRef.current} />;
}

/**
 * Keeps the profile-visit background update check running when the full card
 * lives inside Account & App (placement === 'bottom'), without shifting layout.
 */
export function ProfileBackgroundUpdateCheck() {
  useEffect(() => {
    if (androidUpdateStore.getSnapshot().supported) {
      void androidUpdateStore.check('profile');
    }
  }, []);
  return null;
}

/**
 * Concise Profile overview: account identity, conditional urgent update card,
 * the Insights entry, and grouped navigation into three thematic settings
 * pages (Playback, Devices & Storage, Account & App). Listening stats live in
 * Insights; player tools (sleep timer, audio effects, devices) in the player.
 */
export default function ProfileScreen({
  onOpenPlaybackSettings,
  onOpenDevicesStorageSettings,
  onOpenAccountAppSettings,
  onOpenInsights,
}: ProfileScreenProps) {
  const { user } = useAuth();
  if (user === null) throw new Error('ProfileScreen requires an authenticated user');

  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  // Latched for this visit: urgent updates stay at top, regular version info lives in Account & App.
  const updatePlacement = useAndroidUpdatePlacement();
  const bottom = useBottomInset({ hasTabBar: false });
  const tv = useTvEnvironment();

  const avatarUri = safeAvatarUri(user.avatar_url, apiBase);

  const urgentUpdateCard = updatePlacement === 'top' ? <ProfileUrgentUpdateCard /> : null;
  const backgroundUpdateCheck = updatePlacement === 'bottom' ? <ProfileBackgroundUpdateCheck /> : null;
  const identityCard = (
    <ProfileIdentityCard
      user={user}
      avatarUri={avatarUri}
      serverOrigin={apiBase}
      compact
    />
  );
  const adminPanel = user.is_admin ? <AdminHubPanel scope={scope} apiBase={apiBase} currentUserId={user.id} /> : null;
  const settingsMenu = (
    <ProfileSettingsMenu
      onOpenInsights={onOpenInsights}
      onOpenPlaybackSettings={onOpenPlaybackSettings}
      onOpenDevicesStorageSettings={onOpenDevicesStorageSettings}
      onOpenAccountAppSettings={onOpenAccountAppSettings}
    />
  );
  if (tv.isTv) {
    return (
      <TvFocusScope scope="profile">
        <View testID="profile-screen" style={styles.container}>
          <ProfileTvFocusEffect />
          {backgroundUpdateCheck}
          <ScrollView
            testID="profile-scroll"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.content,
              {
                paddingHorizontal: tv.contentPaddingHorizontal,
                paddingBottom: bottom,
              },
            ]}
          >
            {urgentUpdateCard}
            <View testID="profile-tv-columns" style={[styles.tvColumns, { gap: tv.gridGap }]}>
              <View style={styles.tvColumn}>
                {identityCard}
                {settingsMenu}
              </View>
              <View style={styles.tvColumn}>
                {adminPanel}
              </View>
            </View>
          </ScrollView>
        </View>
      </TvFocusScope>
    );
  }

  return (
    <View testID="profile-screen" style={styles.container}>
      {backgroundUpdateCheck}
      <ScrollView
        testID="profile-scroll"
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: bottom }]}
      >
        {urgentUpdateCard}
        {identityCard}
        {settingsMenu}
        {adminPanel}
      </ScrollView>
      <ProfileBottomSafeSpacer />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1 },
  content: {
    gap: layout.stackGap,
    paddingTop: spacing.xs,
    paddingHorizontal: layout.pagePadding,
  },
  tvColumns: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  tvColumn: {
    flex: 1,
    minWidth: 0,
    gap: layout.stackGap,
  },
});
