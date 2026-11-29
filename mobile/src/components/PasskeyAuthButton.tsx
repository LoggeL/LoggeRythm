import React from 'react';
import { strings } from '../localization';
import { ActionButton } from './ui';
import { useAuthProviderLookup } from './useAuthProviderLookup';

export interface PasskeyAuthButtonProps {
  serverUrl: string;
  creatingAccount: boolean;
  disabled?: boolean;
  onPress: () => void;
}

/**
 * Passkey sign-in / passwordless sign-up, shown only when the server typed
 * into the form reports passkeys in /api/auth/providers.
 */
export function PasskeyAuthButton({
  serverUrl,
  creatingAccount,
  disabled = false,
  onPress,
}: PasskeyAuthButtonProps) {
  const state = useAuthProviderLookup(
    serverUrl,
    'passkey',
    strings.auth.googleProvidersUnavailable,
  );
  // A failed lookup is the same /api/auth/providers request GoogleAuthButton
  // makes, and that button already shows its error under the form.
  if (state === null || state.kind !== 'ready') return null;

  const label = creatingAccount
    ? strings.auth.createAccountWithPasskey
    : strings.auth.signInWithPasskey;
  return (
    <ActionButton
      testID={creatingAccount ? 'passkey-register-submit' : 'passkey-login-submit'}
      label={label}
      accessibilityLabel={label}
      icon="fingerprint"
      variant="secondary"
      fullWidth
      disabled={disabled}
      onPress={onPress}
    />
  );
}
