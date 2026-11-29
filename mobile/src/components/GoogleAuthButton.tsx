import React from 'react';
import { StyleSheet, View } from 'react-native';
import { strings } from '../localization';
import { colors, spacing } from '../theme';
import { ActionButton, AppText } from './ui';
import { useAuthProviderLookup } from './useAuthProviderLookup';

export interface GoogleAuthButtonProps {
  serverUrl: string;
  creatingAccount: boolean;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
}

export function GoogleAuthButton({
  serverUrl,
  creatingAccount,
  disabled = false,
  busy = false,
  onPress,
}: GoogleAuthButtonProps) {
  const state = useAuthProviderLookup(
    serverUrl,
    'google',
    strings.auth.googleProvidersUnavailable,
  );
  if (state === null || state.kind === 'hidden') return null;

  if (state.kind === 'error') {
    return (
      <AppText
        testID="google-auth-provider-error"
        variant="caption"
        color="danger"
        align="center"
        accessibilityRole="alert"
      >
        {state.message}
      </AppText>
    );
  }

  const label = creatingAccount
    ? strings.auth.registerWithGoogle
    : strings.auth.continueWithGoogle;

  return (
    <View style={styles.container}>
      <View style={styles.dividerRow} accessible={false} importantForAccessibility="no-hide-descendants">
        <View style={styles.dividerLine} />
        <AppText variant="caption" color="muted">
          {strings.auth.orDivider}
        </AppText>
        <View style={styles.dividerLine} />
      </View>
      <ActionButton
        testID="google-auth-submit"
        label={label}
        accessibilityLabel={label}
        icon="google"
        variant="secondary"
        fullWidth
        busy={busy}
        disabled={disabled}
        onPress={onPress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: colors.hairline,
  },
});
