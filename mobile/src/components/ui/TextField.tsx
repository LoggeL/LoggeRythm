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
import { colors, metrics, opacity, radii, spacing, typography } from '../../theme';
import { createFocusRingController, FocusRingOverlay } from './PressableScale';

export interface TextFieldProps extends Omit<TextInputProps, 'style' | 'accessibilityLabel'> {
  /** Accessible name; put a visible label above the field when the placeholder is not enough. */
  label: string;
  /** Layout of the field in its row or form. */
  style?: StyleProp<ViewStyle>;
  /** Text and height of the input itself (e.g. a multiline description). */
  inputStyle?: StyleProp<TextStyle>;
}

/**
 * TextField is the one outlined 48dp text input for names, codes and links.
 * `testID` and every other TextInput prop land on the native input. Use
 * SearchField for searching and filtering, FormField for a labelled form.
 */
export function TextField({ label, style, inputStyle, editable, onFocus, onBlur, ...input }: TextFieldProps) {
  const focusController = createFocusRingController();
  return (
    <View style={[styles.field, editable === false ? styles.disabled : null, style]}>
      <TextInput
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.accent}
        {...input}
        accessibilityLabel={label}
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
      <FocusRingOverlay controller={focusController} borderRadius={radii.md} fill={false} />
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.backgroundElevated,
  },
  input: {
    ...typography.body,
    minHeight: metrics.minimumTouchTarget,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    color: colors.textPrimary,
  },
  disabled: { opacity: opacity.disabled },
});
