import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { libraryStrings } from '../../screens/libraryStrings';
import { spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { ActionButton, AppText, BottomSheet, SwitchRow, TextField } from '../ui';
import { useKeyboardInset } from './useKeyboardInset';
import { InlineNotice } from './InlineNotice';

const NAME_MAX_LENGTH = 120;
const DESCRIPTION_MAX_LENGTH = 500;
const DESCRIPTION_MIN_HEIGHT = 96;

export interface PlaylistFormSheetProps {
  visible: boolean;
  /** `library-create` or `playlist-edit`: prefixes every testID of the form. */
  testIDPrefix: string;
  title: string;
  name: string;
  /** Omit (with `onDescriptionChange`) for a name-only form such as a folder. */
  description?: string;
  /** Localized validation or failure copy; null hides the alert. */
  error: string | null;
  /** The technical cause of `error`; shown on demand. */
  errorDetail?: string;
  busy: boolean;
  submitLabel: string;
  busyLabel: string;
  submitIcon: AppIconName;
  onNameChange: (value: string) => void;
  onDescriptionChange?: (value: string) => void;
  /** Optional collaborative switch shown when creating a playlist. */
  collaborative?: {
    value: boolean;
    onChange: (value: boolean) => void;
  };
  onClose: () => void;
  onSubmit: () => void;
}

/**
 * The playlist name/description form shared by "create" and "edit". It is a
 * bottom sheet whose content scrolls and which pads itself by the keyboard
 * height, so neither the fields nor the buttons are ever covered on a small
 * screen or with a large font scale.
 */
export function PlaylistFormSheet({
  visible,
  testIDPrefix,
  title,
  name,
  description,
  error,
  errorDetail,
  busy,
  submitLabel,
  busyLabel,
  submitIcon,
  onNameChange,
  onDescriptionChange,
  collaborative,
  onClose,
  onSubmit,
}: PlaylistFormSheetProps) {
  const keyboardInset = useKeyboardInset();
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={libraryStrings.common.dismiss}
      title={title}
      testID={`${testIDPrefix}-modal`}
      contentStyle={styles.sheet}
    >
      <ScrollView
        testID={`${testIDPrefix}-form-scroll`}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.form}
      >
        <View style={styles.field}>
          <AppText variant="label" color="secondary">{libraryStrings.library.name}</AppText>
          <TextField
            testID={`${testIDPrefix}-name`}
            label={libraryStrings.library.name}
            placeholder={libraryStrings.library.name}
            value={name}
            onChangeText={onNameChange}
            editable={!busy}
            autoFocus
            returnKeyType="next"
            maxLength={NAME_MAX_LENGTH}
          />
        </View>
        {description === undefined || onDescriptionChange === undefined ? null : (
        <View style={styles.field}>
          <AppText variant="label" color="secondary">
            {libraryStrings.library.description}
          </AppText>
          <TextField
            testID={`${testIDPrefix}-description`}
            label={libraryStrings.library.description}
            placeholder={libraryStrings.library.description}
            value={description}
            onChangeText={onDescriptionChange}
            editable={!busy}
            multiline
            maxLength={DESCRIPTION_MAX_LENGTH}
            inputStyle={styles.descriptionInput}
          />
        </View>
        )}
        {collaborative === undefined ? null : (
          <SwitchRow
            inset
            testID={`${testIDPrefix}-collaborative`}
            icon="account-multiple-outline"
            label={libraryStrings.library.collaborativeCreateLabel}
            hint={libraryStrings.library.collaborativeCreateHint}
            value={collaborative.value}
            busy={busy}
            onValueChange={collaborative.onChange}
          />
        )}
        {error === null ? null : (
          <InlineNotice
            testID={`${testIDPrefix}-error`}
            tone="danger"
            live="assertive"
            message={error}
            detail={errorDetail}
          />
        )}
        <View style={styles.actions}>
          <ActionButton
            testID={`${testIDPrefix}-cancel`}
            label={libraryStrings.common.cancel}
            variant="ghost"
            disabled={busy}
            onPress={onClose}
            style={styles.action}
          />
          <ActionButton
            testID={`${testIDPrefix}-submit`}
            label={busy ? busyLabel : submitLabel}
            busy={busy}
            icon={submitIcon}
            onPress={onSubmit}
            style={styles.action}
          />
        </View>
        <View testID={`${testIDPrefix}-keyboard-spacer`} style={{ height: keyboardInset }} />
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.lg },
  form: { gap: spacing.md, paddingTop: spacing.xs },
  field: { gap: spacing.xs },
  descriptionInput: { minHeight: DESCRIPTION_MIN_HEIGHT, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, paddingTop: spacing.xs },
  action: { flexGrow: 1, flexBasis: 120 },
});
