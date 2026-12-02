import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { PlaylistFolder } from '../../api/types';
import { folderStrings } from '../../localization/folderStrings';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { AppText, BottomSheet } from '../ui';
import { PlaylistFormSheet } from './PlaylistFormSheet';
import { SheetActionRow } from './SheetActionRow';

/** Trimmed folder name, or the localized validation message when it is blank. */
export function folderNameValidation(name: string): string | null {
  return name.trim().length === 0 ? folderStrings.nameRequired : null;
}

export interface FolderNameForm {
  visible: boolean;
  name: string;
  error: string | null;
  setName: (value: string) => void;
  open: (initialName?: string) => void;
  close: () => void;
  /** Validates and returns the trimmed name, or null after showing the error. */
  validated: () => string | null;
  setError: (message: string | null) => void;
}

export function useFolderNameForm(): FolderNameForm {
  const [visible, setVisible] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  return {
    visible,
    name,
    error,
    setName,
    setError,
    open: (initialName = '') => {
      setName(initialName);
      setError(null);
      setVisible(true);
    },
    close: () => {
      setVisible(false);
      setError(null);
    },
    validated: () => {
      const invalid = folderNameValidation(name);
      setError(invalid);
      return invalid === null ? name.trim() : null;
    },
  };
}

/** Name-only form for "new folder" and "rename folder": the shared playlist form without a description. */
export function FolderNameSheet({
  form,
  mode,
  busy,
  onSubmit,
}: {
  form: FolderNameForm;
  mode: 'create' | 'rename';
  busy: boolean;
  onSubmit: () => void;
}) {
  const create = mode === 'create';
  return (
    <PlaylistFormSheet
      visible={form.visible}
      testIDPrefix={create ? 'folder-create' : 'folder-rename'}
      title={create ? folderStrings.createTitle : folderStrings.renameTitle}
      name={form.name}
      error={form.error}
      busy={busy}
      submitLabel={create ? folderStrings.create : libraryStrings.common.save}
      busyLabel={create ? folderStrings.creating : libraryStrings.common.saving}
      submitIcon={create ? 'folder-plus-outline' : 'check'}
      onNameChange={form.setName}
      onClose={() => {
        if (!busy) form.close();
      }}
      onSubmit={onSubmit}
    />
  );
}

/** The Library's + menu: the single entry point for creating a playlist or a folder. */
export function LibraryCreateMenuSheet({
  visible,
  onClose,
  onCreatePlaylist,
  onCreateFolder,
}: {
  visible: boolean;
  onClose: () => void;
  onCreatePlaylist: () => void;
  onCreateFolder: () => void;
}) {
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={libraryStrings.common.dismiss}
      title={folderStrings.createMenuTitle}
      testID="library-create-menu"
      contentStyle={styles.sheet}
    >
      <SheetActionRow
        testID="library-create-menu-playlist"
        icon="playlist-plus"
        label={libraryStrings.library.createPlaylist}
        description={folderStrings.createPlaylistHint}
        onPress={onCreatePlaylist}
      />
      <SheetActionRow
        testID="library-create-menu-folder"
        icon="folder-plus-outline"
        label={folderStrings.newFolder}
        description={folderStrings.newFolderHint}
        onPress={onCreateFolder}
      />
    </BottomSheet>
  );
}

/** Picker opened from the playlist ⋯ menu: file the playlist into a folder or back to the top level. */
export function PlaylistFolderPickerSheet({
  visible,
  onClose,
  folders,
  currentFolderId,
  busy,
  error,
  onPick,
  onRemove,
}: {
  visible: boolean;
  onClose: () => void;
  folders: readonly PlaylistFolder[];
  currentFolderId: number | null;
  busy: boolean;
  error: string | null;
  onPick: (folder: PlaylistFolder) => void;
  onRemove: () => void;
}) {
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={libraryStrings.common.dismiss}
      title={folderStrings.pickerTitle}
      testID="playlist-folder-picker"
      contentStyle={styles.sheet}
    >
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {folders.length === 0 ? (
          <AppText
            testID="playlist-folder-picker-empty"
            variant="callout"
            color="secondary"
            style={styles.notice}
          >
            {folderStrings.pickerEmpty}
          </AppText>
        ) : (
          folders.map((folder) => {
            const current = folder.id === currentFolderId;
            return (
              <SheetActionRow
                key={folder.id}
                testID={`playlist-folder-picker-${folder.id}`}
                icon={current ? 'folder' : 'folder-outline'}
                label={folder.name}
                description={current
                  ? folderStrings.currentFolder
                  : folderStrings.playlistCount(folder.playlist_ids.length)}
                disabled={busy || current}
                onPress={() => onPick(folder)}
                trailing={current
                  ? <AppIcon name="check" color={colors.accent} size={22} />
                  : undefined}
              />
            );
          })
        )}
        {currentFolderId === null ? null : (
          <SheetActionRow
            testID="playlist-folder-picker-remove"
            icon="folder-remove-outline"
            label={folderStrings.removeFromFolder}
            description={folderStrings.removeFromFolderHint}
            disabled={busy}
            onPress={onRemove}
          />
        )}
        {error === null ? null : (
          <AppText
            testID="playlist-folder-picker-error"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            variant="callout"
            color="danger"
            style={styles.notice}
          >
            {error}
          </AppText>
        )}
      </ScrollView>
    </BottomSheet>
  );
}

/** ⋯ menu of a folder screen: rename and delete (playlists are kept). */
export function FolderActionsSheet({
  visible,
  onClose,
  busy,
  error,
  onRename,
  onDelete,
}: {
  visible: boolean;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={libraryStrings.common.dismiss}
      title={folderStrings.actionsTitle}
      testID="folder-actions"
      contentStyle={styles.sheet}
    >
      <View style={styles.content}>
        <SheetActionRow
          testID="folder-rename"
          icon="pencil-outline"
          label={folderStrings.rename}
          disabled={busy}
          onPress={onRename}
        />
        <SheetActionRow
          testID="folder-delete"
          icon="delete-outline"
          tone="danger"
          label={folderStrings.delete}
          description={folderStrings.deleteHint}
          disabled={busy}
          onPress={onDelete}
        />
        {error === null ? null : (
          <AppText
            testID="folder-actions-error"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            variant="callout"
            color="danger"
            style={styles.notice}
          >
            {error}
          </AppText>
        )}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.sm },
  content: { gap: spacing.xs, paddingBottom: spacing.xs },
  notice: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
});
