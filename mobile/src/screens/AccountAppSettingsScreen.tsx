import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import type { MeUpdateRequest } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import AndroidUpdateCard from '../components/profile/AndroidUpdateCard';
import { GoogleLinkSection } from '../components/profile/GoogleLinkPanel';
import LanguageSelector from '../components/profile/LanguageSelector';
import { PasskeysSection } from '../components/profile/PasskeysPanel';
import PrivacySettingsPanel from '../components/profile/PrivacySettingsPanel';
import { PrivateSessionTvSetting } from '../components/profile/PrivateSessionSetting';
import ReleaseNotificationsPanel from '../components/profile/ReleaseNotificationsPanel';
import { ProfileSettingsShell } from '../components/profile/ProfileChrome';
import { ProfileGroup } from '../components/profile/ProfileGroup';
import {
  ProfileAccountDetailsCard,
  ProfileEditForm,
} from '../components/profile/ProfileSections';
import { ActionButton, AppText, BottomSheet, SectionHeader } from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicRepository, queryKeys } from '../data';
import { strings } from '../localization';
import { layout, spacing } from '../theme';
import { profileDeleteFailureMessage } from './profileFeedback';
import { persistProfileUpdate } from './profileUpdate';

/**
 * Thematic Account & App settings screen in two groups: "Konto" (details, the
 * edit form on request, passkeys, Google) and "App" (privacy, new-release
 * notifications, language, version & updates), then account deletion with its
 * confirmation. Android TV keeps language, the private session and app
 * updates only.
 */
export default function AccountAppSettingsScreen() {
  const { user, refreshUser, deleteAccount } = useAuth();
  if (user === null) throw new Error('AccountAppSettingsScreen requires an authenticated user');

  const queryClient = useQueryClient();
  const apiBase = getCurrentApiBase();
  // Hook order of these 3 useState cells is pinned by ProfileSettingsScreens.test.tsx.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // The edit form is folded away behind „Profil bearbeiten".
  const [editing, setEditing] = useState(false);

  const saveProfile = async (patch: MeUpdateRequest) => {
    await persistProfileUpdate(patch, user.id, {
      updateMe: musicRepository.updateMe,
      refreshUser,
      invalidatePublicProfile: (userId) =>
        queryClient.invalidateQueries({ queryKey: queryKeys.profile.public(userId) }),
    });
  };

  const confirmDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAccount();
    } catch (error) {
      setDeleteError(profileDeleteFailureMessage(error, strings.profile));
      setDeleting(false);
    }
  };

  const openDelete = () => {
    setDeleteError(null);
    setConfirmingDelete(true);
  };

  const closeDelete = () => {
    if (deleting) return;
    setDeleteError(null);
    setConfirmingDelete(false);
  };

  const accountDetailsCard = (
    <ProfileAccountDetailsCard
      user={user}
      serverOrigin={apiBase}
      onEdit={editing ? undefined : () => setEditing(true)}
    />
  );
  // No key on the account data: a save changes it, and the form has to stay to confirm the save.
  const editForm = editing ? (
    <ProfileEditForm user={user} onSave={saveProfile} onClose={() => setEditing(false)} />
  ) : null;
  const passkeysSection = (
    <PasskeysSection scope={musicCacheScope(apiBase, user.id)} apiBase={apiBase} />
  );
  const googleLinkSection = <GoogleLinkSection apiBase={apiBase} />;
  const privacyPanel = <PrivacySettingsPanel />;
  const releaseNotificationsPanel = <ReleaseNotificationsPanel />;
  const languagePanel = <LanguageSelector />;
  const updateCard = <AndroidUpdateCard />;
  const dangerGroup = (
    <ProfileGroup
      testID="profile-danger"
      tone="danger"
      icon="delete-outline"
      title={strings.profile.dangerTitle}
    >
      <ActionButton
        testID="profile-delete"
        variant="danger"
        label={strings.profile.deleteAccount}
        fullWidth
        onPress={openDelete}
      />
    </ProfileGroup>
  );

  const deleteSheet = (
    <BottomSheet
      testID="profile-delete-confirmation"
      visible={confirmingDelete}
      onClose={closeDelete}
      closeLabel={strings.profile.deleteCancel}
      title={strings.profile.deleteTitle}
      contentStyle={styles.sheet}
    >
      <AppText color="secondary">{strings.profile.deleteWarning}</AppText>
      {deleteError ? (
        <AppText
          testID="profile-delete-error"
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          {deleteError}
        </AppText>
      ) : null}
      <ActionButton
        testID="profile-delete-confirm"
        variant="danger"
        icon="delete-forever-outline"
        label={deleting ? strings.profile.deleting : strings.profile.deleteConfirm}
        disabled={deleting}
        busy={deleting}
        fullWidth
        onPress={() => void confirmDelete()}
      />
      <ActionButton
        testID="profile-delete-cancel"
        variant="secondary"
        label={strings.profile.deleteCancel}
        disabled={deleting}
        fullWidth
        onPress={closeDelete}
      />
    </BottomSheet>
  );

  return (
    <ProfileSettingsShell
      testID="profile-account-app-screen"
      scrollTestID="profile-account-app-scroll"
      tvScope="profile-account-app"
      tvContent={(
        <>
          <LanguageSelector tvPreferredFocus />
          <PrivateSessionTvSetting />
          {/* Last: the tallest card, and its check runs while the page opens. */}
          <AndroidUpdateCard tv />
        </>
      )}
      overlay={deleteSheet}
    >
      <View testID="profile-section-account" style={styles.section}>
        <SectionHeader title={strings.profile.accountSection} padded={false} />
        {accountDetailsCard}
        {editForm}
        {passkeysSection}
        {googleLinkSection}
      </View>
      <View testID="profile-section-app" style={styles.section}>
        <SectionHeader title={strings.profile.appSection} padded={false} />
        {privacyPanel}
        {releaseNotificationsPanel}
        {languagePanel}
        {updateCard}
      </View>
      {dangerGroup}
    </ProfileSettingsShell>
  );
}

const styles = StyleSheet.create({
  section: { gap: layout.stackGap },
  sheet: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xxs },
});
