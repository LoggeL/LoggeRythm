import React, { useState } from 'react';
import type { MeUpdateRequest } from '../../api/endpoints';
import type { User } from '../../api/types';
import { strings } from '../../localization';
import { isWrongCurrentPassword, profileSaveFailureMessage } from '../../screens/profileFeedback';
import {
  ProfileValidationError,
  buildProfilePatch,
  initialProfileForm,
  needsCurrentPassword,
  profilePatchHasChanges,
  type ProfileForm,
  type ProfileValidationCode,
} from '../../screens/profileModel';
import { FormField, PasswordField } from '../FormField';
import { ActionButton, AppText, IconButton } from '../ui';
import { ProfileGroup } from './ProfileGroup';

export interface ProfileEditFormProps {
  user: User;
  onSave: (patch: MeUpdateRequest) => Promise<void>;
  /** Folds the form away again, dropping what was typed. */
  onClose: () => void;
}

type FormStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'success'; message: string }
  /** `field` is set when the failure belongs to one input and is shown under it. */
  | { kind: 'error'; message: string; field: keyof ProfileForm | null };

const validationField: Record<ProfileValidationCode, keyof ProfileForm> = {
  display_name_required: 'displayName',
  display_name_too_long: 'displayName',
  email_invalid: 'email',
  password_too_short: 'password',
  password_too_long: 'password',
  password_mismatch: 'confirmPassword',
  current_password_required: 'currentPassword',
};

/**
 * ProfileEditForm edits display name, email and password. Account & App
 * mounts it on request, so it starts from the current account data. A new email
 * or password also asks for the current password. Validation failures and a
 * wrong current password appear under their field; any other rejected save and the success
 * confirmation appear above the save button.
 */
export function ProfileEditForm({ user, onSave, onClose }: ProfileEditFormProps) {
  const current = {
    displayName: user.display_name,
    email: user.email,
    hasPassword: user.has_password !== false,
  };
  const [form, setForm] = useState<ProfileForm>(() => initialProfileForm(current));
  const [status, setStatus] = useState<FormStatus>({ kind: 'idle' });
  const saving = status.kind === 'saving';

  const update = (field: keyof ProfileForm, value: string) => {
    setForm((previous) => ({ ...previous, [field]: value }));
    setStatus({ kind: 'idle' });
  };

  const submit = async () => {
    if (saving) return;
    let patch: MeUpdateRequest;
    try {
      patch = buildProfilePatch(form, current);
    } catch (error) {
      setStatus({
        kind: 'error',
        message: profileSaveFailureMessage(error, strings.profile),
        field: error instanceof ProfileValidationError ? validationField[error.code] : null,
      });
      return;
    }
    if (!profilePatchHasChanges(patch)) {
      setStatus({ kind: 'success', message: strings.profile.noChanges });
      return;
    }
    setStatus({ kind: 'saving' });
    try {
      await onSave(patch);
      setForm((previous) => ({ ...previous, password: '', confirmPassword: '', currentPassword: '' }));
      setStatus({ kind: 'success', message: strings.profile.saved });
    } catch (error) {
      setStatus({
        kind: 'error',
        message: profileSaveFailureMessage(error, strings.profile),
        field: isWrongCurrentPassword(error) ? 'currentPassword' : null,
      });
    }
  };

  const fieldError = (field: keyof ProfileForm) =>
    status.kind === 'error' && status.field === field ? status.message : null;
  const formError = status.kind === 'error' && status.field === null ? status.message : null;

  return (
    <ProfileGroup
      testID="profile-edit"
      icon="pencil-outline"
      title={strings.profile.editTitle}
      trailing={(
        <IconButton
          testID="profile-edit-close"
          icon="close"
          accessibilityLabel={strings.profile.editClose}
          disabled={saving}
          onPress={onClose}
        />
      )}
    >
      <FormField
        testID="profile-display-name"
        label={strings.profile.displayName}
        labelNativeID="profile-display-name-label"
        value={form.displayName}
        autoCapitalize="words"
        autoCorrect={false}
        editable={!saving}
        error={fieldError('displayName')}
        errorTestID="profile-save-error"
        onChangeText={(value) => update('displayName', value)}
      />
      <FormField
        testID="profile-email"
        label={strings.profile.email}
        labelNativeID="profile-email-label"
        value={form.email}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!saving}
        error={fieldError('email')}
        errorTestID="profile-save-error"
        onChangeText={(value) => update('email', value)}
      />
      <PasswordField
        testID="profile-password"
        label={strings.profile.newPassword}
        labelNativeID="profile-password-label"
        value={form.password}
        autoComplete="new-password"
        editable={!saving}
        error={fieldError('password')}
        errorTestID="profile-save-error"
        hint={strings.profile.passwordHint}
        onChangeText={(value) => update('password', value)}
      />
      <PasswordField
        testID="profile-password-confirm"
        label={strings.profile.confirmPassword}
        labelNativeID="profile-password-confirm-label"
        value={form.confirmPassword}
        autoComplete="new-password"
        editable={!saving}
        error={fieldError('confirmPassword')}
        errorTestID="profile-save-error"
        onChangeText={(value) => update('confirmPassword', value)}
      />
      {needsCurrentPassword(form, current) ? (
        <PasswordField
          testID="profile-current-password"
          label={strings.profile.currentPassword}
          labelNativeID="profile-current-password-label"
          value={form.currentPassword}
          autoComplete="current-password"
          editable={!saving}
          error={fieldError('currentPassword')}
          errorTestID="profile-save-error"
          hint={strings.profile.currentPasswordHint}
          onChangeText={(value) => update('currentPassword', value)}
        />
      ) : null}
      {formError !== null ? (
        <AppText
          testID="profile-save-error"
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          {formError}
        </AppText>
      ) : null}
      {status.kind === 'success' ? (
        <AppText
          testID="profile-save-status"
          variant="callout"
          color="success"
          accessibilityLiveRegion="polite"
        >
          {status.message}
        </AppText>
      ) : null}
      <ActionButton
        testID="profile-save"
        label={saving ? strings.profile.saving : strings.profile.save}
        busy={saving}
        fullWidth
        onPress={() => void submit()}
      />
    </ProfileGroup>
  );
}
