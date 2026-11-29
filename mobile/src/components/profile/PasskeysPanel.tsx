import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/error';
import type { Passkey } from '../../api/types';
import {
  createPasskeyCredential,
  defaultPasskeyName,
  isPasskeyCancellation,
  passkeyErrorMessage,
} from '../../auth/passkeys';
import { presentError } from '../../auth/presentationError';
import { musicQueries, musicRepository, queryKeys } from '../../data';
import { getActiveLocale, strings } from '../../localization';
import { colors, spacing } from '../../theme';
import { FormField } from '../FormField';
import { ActionButton, AppText, BottomSheet, ErrorState, IconButton, Skeleton } from '../ui';
import { useAuthProviderLookup } from '../useAuthProviderLookup';
import { ProfileGroup } from './ProfileGroup';

export interface PasskeysPanelProps {
  /** Account cache scope (musicCacheScope); the list is account-private. */
  scope: string;
}

export interface PasskeysSectionProps extends PasskeysPanelProps {
  /** Session origin; the section only appears when it offers passkeys. */
  apiBase: string;
}

/** Shows the passkey panel only for servers whose /api/auth/providers offers passkeys. */
export function PasskeysSection({ scope, apiBase }: PasskeysSectionProps) {
  const lookup = useAuthProviderLookup(apiBase, 'passkey', strings.auth.passkeysLoadFailed);
  if (lookup === null || lookup.kind === 'hidden') return null;
  if (lookup.kind === 'error') {
    return (
      <ProfileGroup testID="profile-passkeys" icon="fingerprint" title={strings.auth.passkeysTitle}>
        <AppText testID="passkeys-provider-error" variant="callout" color="danger" accessibilityRole="alert">
          {lookup.message}
        </AppText>
      </ProfileGroup>
    );
  }
  return <PasskeysPanel scope={scope} />;
}

type Status =
  | { kind: 'idle' }
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string };

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Passkey timestamp must be ISO-8601, got "${iso}"`);
  return new Intl.DateTimeFormat(getActiveLocale() === 'de' ? 'de-DE' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(ms));
}

/** Account settings section: list, add, rename and remove the account's passkeys. */
export function PasskeysPanel({ scope }: PasskeysPanelProps) {
  const queryClient = useQueryClient();
  const query = useQuery(musicQueries.passkeys(scope));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.profile.passkeys(scope) });

  const add = async () => {
    if (busy) return;
    setBusy(true);
    setStatus({ kind: 'idle' });
    try {
      const started = await musicRepository.startPasskeyRegistration();
      const credential = await createPasskeyCredential(started.options);
      await musicRepository.finishPasskeyRegistration(
        started.challenge_id,
        credential,
        defaultPasskeyName(),
      );
      await refresh();
      setStatus({ kind: 'success', message: strings.auth.passkeyAdded });
    } catch (cause) {
      setStatus({
        kind: 'error',
        message: isPasskeyCancellation(cause)
          ? strings.auth.passkeyCancelled
          : passkeyErrorMessage(cause, strings.auth.passkeyAddFailed),
      });
    } finally {
      setBusy(false);
    }
  };

  const saveName = async () => {
    if (renaming === null || busy) return;
    const name = renaming.name.trim();
    if (!name) return;
    setBusy(true);
    setStatus({ kind: 'idle' });
    try {
      await musicRepository.renamePasskey(renaming.id, name.slice(0, 80));
      await refresh();
      setRenaming(null);
    } catch (cause) {
      setStatus({ kind: 'error', message: presentError(cause, strings.auth.passkeyRenameFailed).message });
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (removing === null || busy) return;
    setBusy(true);
    setRemoveError(null);
    try {
      await musicRepository.deletePasskey(removing.id);
      await refresh();
      setRemoving(null);
    } catch (cause) {
      setRemoveError(
        cause instanceof ApiError && cause.status === 409
          ? strings.auth.passkeyLastMethod
          : presentError(cause, strings.auth.passkeyRemoveFailed).message,
      );
    } finally {
      setBusy(false);
    }
  };

  const closeRemove = () => {
    if (busy) return;
    setRemoving(null);
    setRemoveError(null);
  };

  let body: React.ReactNode;
  if (query.isPending) {
    body = <Skeleton testID="passkeys-loading" height={48} />;
  } else if (query.isError) {
    body = (
      <ErrorState
        layout="inline"
        message={presentError(query.error, strings.auth.passkeysLoadFailed).message}
        onRetry={() => void query.refetch()}
        retryBusy={query.isFetching}
      />
    );
  } else if (query.data.length === 0) {
    body = (
      <AppText testID="passkeys-empty" color="secondary">
        {strings.auth.passkeysEmpty}
      </AppText>
    );
  } else {
    body = query.data.map((passkey) => {
      const editing = renaming?.id === passkey.id;
      const meta = [
        strings.auth.passkeyCreated(formatDate(passkey.created_at)),
        passkey.last_used_at === null
          ? strings.auth.passkeyNeverUsed
          : strings.auth.passkeyLastUsed(formatDate(passkey.last_used_at)),
        ...(passkey.backed_up ? [strings.auth.passkeySynced] : []),
      ].join(' · ');
      return (
        <View key={passkey.id} testID={`passkey-row-${passkey.id}`} style={styles.row}>
          {editing ? (
            <View style={styles.rename}>
              <FormField
                testID={`passkey-name-${passkey.id}`}
                label={strings.auth.passkeyName}
                value={renaming.name}
                maxLength={80}
                editable={!busy}
                onChangeText={(name) => setRenaming({ id: passkey.id, name })}
                onSubmitEditing={() => void saveName()}
              />
              <View style={styles.renameActions}>
                <ActionButton
                  testID={`passkey-save-${passkey.id}`}
                  label={strings.auth.passkeySaveName}
                  busy={busy}
                  disabled={busy || !renaming.name.trim()}
                  onPress={() => void saveName()}
                />
                <ActionButton
                  variant="ghost"
                  label={strings.auth.passkeyCancel}
                  disabled={busy}
                  onPress={() => setRenaming(null)}
                />
              </View>
            </View>
          ) : (
            <>
              <View style={styles.rowText}>
                <AppText variant="label">{passkey.name}</AppText>
                <AppText variant="caption" color="secondary">{meta}</AppText>
              </View>
              <IconButton
                testID={`passkey-rename-${passkey.id}`}
                icon="pencil-outline"
                accessibilityLabel={`${strings.auth.passkeyRename}: ${passkey.name}`}
                disabled={busy}
                onPress={() => {
                  setStatus({ kind: 'idle' });
                  setRenaming({ id: passkey.id, name: passkey.name });
                }}
              />
              <IconButton
                testID={`passkey-remove-${passkey.id}`}
                icon="delete-outline"
                color={colors.danger}
                accessibilityLabel={`${strings.auth.passkeyRemove}: ${passkey.name}`}
                disabled={busy}
                onPress={() => {
                  setRemoveError(null);
                  setRemoving(passkey);
                }}
              />
            </>
          )}
        </View>
      );
    });
  }

  return (
    <ProfileGroup
      testID="profile-passkeys"
      icon="fingerprint"
      title={strings.auth.passkeysTitle}
      description={strings.auth.passkeysDescription}
    >
      {body}
      {status.kind !== 'idle' ? (
        <AppText
          testID={status.kind === 'error' ? 'passkeys-error' : 'passkeys-success'}
          variant="callout"
          color={status.kind === 'error' ? 'danger' : 'secondary'}
          accessibilityRole={status.kind === 'error' ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
        >
          {status.message}
        </AppText>
      ) : null}
      <ActionButton
        testID="passkey-add"
        icon="fingerprint"
        variant="secondary"
        label={busy && renaming === null && removing === null ? strings.auth.passkeyAdding : strings.auth.passkeyAdd}
        busy={busy && renaming === null && removing === null}
        disabled={busy}
        fullWidth
        onPress={() => void add()}
      />
      <BottomSheet
        testID="passkey-remove-confirmation"
        visible={removing !== null}
        onClose={closeRemove}
        closeLabel={strings.auth.passkeyCancel}
        title={strings.auth.passkeyRemoveConfirmTitle}
        contentStyle={styles.sheet}
      >
        <AppText color="secondary">
          {removing === null ? '' : strings.auth.passkeyRemoveConfirmBody(removing.name)}
        </AppText>
        {removeError ? (
          <AppText
            testID="passkey-remove-error"
            variant="callout"
            color="danger"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
          >
            {removeError}
          </AppText>
        ) : null}
        <ActionButton
          testID="passkey-remove-confirm"
          variant="danger"
          label={strings.auth.passkeyRemove}
          busy={busy}
          disabled={busy}
          fullWidth
          onPress={() => void confirmRemove()}
        />
        <ActionButton
          variant="secondary"
          label={strings.auth.passkeyCancel}
          disabled={busy}
          fullWidth
          onPress={closeRemove}
        />
      </BottomSheet>
    </ProfileGroup>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  rowText: { flex: 1, gap: spacing.xxs },
  rename: { flex: 1, gap: spacing.xs },
  renameActions: { flexDirection: 'row', gap: spacing.xs },
  sheet: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xxs },
});
