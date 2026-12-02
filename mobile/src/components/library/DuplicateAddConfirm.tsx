import React from 'react';
import type { TrackInput } from '../../api/types';
import { StyleSheet, View } from 'react-native';
import { duplicateAddStrings } from '../../localization/duplicateAddStrings';
import { spacing } from '../../theme';
import { ActionButton, AppText, BottomSheet } from '../ui';
import type { DuplicateAddPrompt } from './duplicateAddModel';

export interface DuplicateAddConfirmProps {
  prompt: DuplicateAddPrompt<TrackInput>;
  busy?: boolean;
  /** Single: "Trotzdem hinzufügen". Multi: "Alle hinzufügen". */
  onAddAll: () => void;
  /** Multi only: "Nur neue hinzufügen" (the default choice). */
  onAddNew: () => void;
  onCancel: () => void;
  testID?: string;
}

/**
 * "Schon in <Playlist>" / "N von M schon vorhanden". The safe choice (no new
 * duplicate) is the primary button; adding duplicates needs a deliberate tap.
 */
export function DuplicateAddConfirm({
  prompt,
  busy = false,
  onAddAll,
  onAddNew,
  onCancel,
  testID = 'duplicate-add-confirm',
}: DuplicateAddConfirmProps) {
  const copy = duplicateAddStrings;
  return (
    <View testID={testID} style={styles.container}>
      <AppText variant="section" accessibilityRole="header">
        {prompt.title}
      </AppText>
      <AppText variant="callout" color="secondary">
        {prompt.message}
      </AppText>
      <View style={styles.actions}>
        {prompt.kind === 'single' ? (
          <>
            <ActionButton
              testID={`${testID}-cancel`}
              variant="primary"
              label={copy.cancel}
              disabled={busy}
              fullWidth
              onPress={onCancel}
            />
            <ActionButton
              testID={`${testID}-add-anyway`}
              variant="secondary"
              label={copy.addAnyway}
              busy={busy}
              disabled={busy}
              fullWidth
              onPress={onAddAll}
            />
          </>
        ) : (
          <>
            {prompt.newTracks.length > 0 ? (
              <ActionButton
                testID={`${testID}-add-new`}
                variant="primary"
                label={copy.addOnlyNew(prompt.newTracks.length)}
                busy={busy}
                disabled={busy}
                fullWidth
                onPress={onAddNew}
              />
            ) : null}
            <ActionButton
              testID={`${testID}-add-all`}
              variant="secondary"
              label={copy.addAll(prompt.total)}
              disabled={busy}
              fullWidth
              onPress={onAddAll}
            />
            <ActionButton
              testID={`${testID}-cancel`}
              variant="ghost"
              label={copy.cancel}
              disabled={busy}
              fullWidth
              onPress={onCancel}
            />
          </>
        )}
      </View>
    </View>
  );
}

export interface DuplicateAddConfirmSheetProps
  extends Omit<DuplicateAddConfirmProps, 'prompt'> {
  prompt: DuplicateAddPrompt<TrackInput> | null;
}

/** Standalone sheet for add flows that are not already inside a sheet. */
export function DuplicateAddConfirmSheet({ prompt, onCancel, busy, ...rest }: DuplicateAddConfirmSheetProps) {
  return (
    <BottomSheet
      visible={prompt !== null}
      onClose={() => {
        if (!busy) onCancel();
      }}
      closeLabel={duplicateAddStrings.cancel}
      testID="duplicate-add-sheet"
    >
      {prompt !== null ? (
        <DuplicateAddConfirm prompt={prompt} onCancel={onCancel} busy={busy} {...rest} />
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.sm, paddingBottom: spacing.md },
  actions: { gap: spacing.xs, paddingTop: spacing.xs },
});
