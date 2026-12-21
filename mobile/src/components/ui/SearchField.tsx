import React from 'react';
import {
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { strings } from '../../localization';
import { colors, metrics, opacity, radii, spacing, typography } from '../../theme';
import AppIcon from '../AppIcon';
import { IconButton } from './IconButton';
import { createFocusRingController, FocusRingOverlay } from './PressableScale';

export interface SearchFieldProps
  extends Omit<TextInputProps, 'style' | 'accessibilityLabel' | 'value' | 'onChangeText'> {
  /** Accessible name of the input: what is being searched. */
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  /** Android TV only: the field takes the initial D-pad focus. */
  hasTVPreferredFocus?: boolean;
  inputRef?: React.Ref<TextInput>;
  /** testID of the clear button; `${testID}-clear` by default. */
  clearTestID?: string;
  /** Layout of the pill in its row or page. */
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
}

/**
 * SearchField is the one pill for searching and filtering: a leading glyph,
 * the input and a 48dp clear button while there is text. `testID` and every
 * other TextInput prop land on the native input.
 */
export function SearchField({
  label,
  value,
  onChangeText,
  hasTVPreferredFocus,
  inputRef,
  testID,
  clearTestID = testID === undefined ? undefined : `${testID}-clear`,
  style,
  inputStyle,
  editable,
  onFocus,
  onBlur,
  ...input
}: SearchFieldProps) {
  const focusController = createFocusRingController();
  return (
    <View style={[styles.bar, editable === false ? styles.disabled : null, style]}>
      <AppIcon name="magnify" color={colors.textSecondary} size={22} />
      <TextInput
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.accent}
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
        {...input}
        {...(inputRef === undefined ? null : { ref: inputRef })}
        {...(hasTVPreferredFocus === undefined ? null : { hasTVPreferredFocus })}
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        onFocus={(event) => {
          focusController.setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          focusController.setFocused(false);
          onBlur?.(event);
        }}
        style={[styles.input, inputStyle]}
      />
      {value.length > 0 && editable !== false ? (
        <IconButton
          testID={clearTestID}
          icon="close-circle"
          size="sm"
          accessibilityLabel={strings.common.clearInput}
          onPress={() => onChangeText('')}
        />
      ) : null}
      <FocusRingOverlay controller={focusController} borderRadius={radii.pill} fill={false} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.md,
    paddingRight: spacing.xxs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surfaceElevated,
  },
  input: {
    ...typography.body,
    flex: 1,
    minWidth: 0,
    minHeight: metrics.minimumTouchTarget,
    paddingVertical: spacing.xs,
    color: colors.textPrimary,
  },
  disabled: { opacity: opacity.disabled },
});
