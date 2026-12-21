import React from 'react';
import { useAuth } from '../auth/AuthContext';
import AdminHubPanel from '../components/profile/AdminHubPanel';
import { ProfileSettingsShell } from '../components/profile/ProfileChrome';
import { EmptyState } from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data';
import { strings } from '../localization';

/**
 * The administration hub on its own page, opened from the "Verwaltung" row
 * that Profile shows to administrators on the phone. An account that lost its
 * admin rights while the page is open sees why it is empty.
 */
export default function AdministrationScreen() {
  const { user } = useAuth();
  if (user === null) throw new Error('AdministrationScreen requires an authenticated user');

  const apiBase = getCurrentApiBase();
  const content = user.is_admin ? (
    <AdminHubPanel
      scope={musicCacheScope(apiBase, user.id)}
      apiBase={apiBase}
      currentUserId={user.id}
    />
  ) : (
    <EmptyState
      testID="profile-admin-denied"
      icon="shield-account-outline"
      title={strings.admin.adminsOnly}
    />
  );

  return (
    <ProfileSettingsShell
      testID="profile-admin-screen"
      scrollTestID="profile-admin-scroll"
      tvScope="profile-admin"
      tvContent={content}
    >
      {content}
    </ProfileSettingsShell>
  );
}
