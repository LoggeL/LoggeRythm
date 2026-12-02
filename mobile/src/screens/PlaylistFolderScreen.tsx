import React, { useMemo, useState } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { PlaylistSummary } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { InlineNotice } from '../components/library/InlineNotice';
import { LibraryPlaylistRow } from '../components/library/LibraryRows';
import {
  FolderActionsSheet,
  FolderNameSheet,
  useFolderNameForm,
} from '../components/library/PlaylistFolderSheets';
import {
  groupPlaylistsByFolder,
  usePlaylistFolders,
} from '../components/library/usePlaylistFolders';
import { AppText, EmptyState, ErrorState, IconButton, TrackRowSkeleton } from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicQueries } from '../data';
import { useBottomInset } from '../hooks/useBottomInset';
import { folderStrings } from '../localization/folderStrings';
import { colors, layout, spacing } from '../theme';
import type { LibraryPlaylistRouteParams } from './libraryModel';
import { libraryStrings } from './libraryStrings';

export interface PlaylistFolderScreenProps {
  folderId: number;
  name: string;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
  /** Leaves the screen after the folder was deleted. */
  onDeleted: () => void;
}

type FolderSheet = 'actions' | null;

/** One folder of the Library: its playlists, plus rename/delete in the ⋯ sheet. */
export default function PlaylistFolderScreen({
  folderId,
  name: routeName,
  onOpenPlaylist,
  onDeleted,
}: PlaylistFolderScreenProps) {
  const { user } = useAuth();
  if (user === null) throw new Error('PlaylistFolderScreen requires an authenticated user');
  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  const bottomInset = useBottomInset();
  const playlists = useQuery(musicQueries.playlists(scope));
  const folders = usePlaylistFolders(scope);
  const nameForm = useFolderNameForm();
  const [sheet, setSheet] = useState<FolderSheet>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const group = useMemo(() => {
    if (folders.query.data === undefined || playlists.data === undefined) return undefined;
    return (
      groupPlaylistsByFolder(playlists.data, folders.query.data).folders.find(
        (entry) => entry.folder.id === folderId,
      ) ?? null
    );
  }, [folderId, folders.query.data, playlists.data]);

  const name = group?.folder.name ?? routeName;
  const busy = folders.rename.isPending || folders.remove.isPending;
  const loadError = folders.query.error ?? playlists.error;

  const submitRename = () => {
    const next = nameForm.validated();
    if (next === null) return;
    folders.rename.mutate(
      { id: folderId, name: next },
      {
        onSuccess: () => nameForm.close(),
        onError: () => nameForm.setError(folderStrings.renameFailed),
      },
    );
  };

  const deleteFolder = () => {
    setActionError(null);
    folders.remove.mutate(folderId, {
      onSuccess: () => {
        setSheet(null);
        AccessibilityInfo.announceForAccessibility(folderStrings.deleted(name));
        onDeleted();
      },
      onError: () => setActionError(folderStrings.deleteFailed),
    });
  };

  const header = (
    <View style={styles.header}>
      <AppText variant="callout" color="secondary" style={styles.count}>
        {group ? folderStrings.playlistCount(group.playlists.length) : ''}
      </AppText>
      <IconButton
        testID="folder-open-actions"
        icon="dots-horizontal"
        variant="tonal"
        accessibilityLabel={folderStrings.openActions(name)}
        disabled={group === undefined || group === null}
        onPress={() => {
          setActionError(null);
          setSheet('actions');
        }}
      />
    </View>
  );

  let empty: React.ReactElement;
  if (loadError !== null && group === undefined) {
    empty = (
      <ErrorState
        testID="folder-load-error"
        layout="page"
        message={folderStrings.loadFailed}
        onRetry={() => {
          void folders.query.refetch();
          void playlists.refetch();
        }}
        retryBusy={folders.query.isFetching || playlists.isFetching}
      />
    );
  } else if (group === undefined) {
    empty = (
      <TrackRowSkeleton
        testID="folder-loading"
        accessibilityLabel={libraryStrings.library.loadingSection(name)}
        count={4}
      />
    );
  } else if (group === null) {
    empty = <EmptyState testID="folder-not-found" layout="page" title={folderStrings.notFound} />;
  } else {
    empty = (
      <EmptyState
        testID="folder-empty"
        layout="page"
        icon="folder-outline"
        title={folderStrings.empty}
        message={folderStrings.emptyHint}
      />
    );
  }

  return (
    <View testID="playlist-folder-screen" style={styles.container}>
      <FlatList<PlaylistSummary>
        data={group?.playlists ?? []}
        keyExtractor={(playlist) => String(playlist.id)}
        renderItem={({ item }) => (
          <LibraryPlaylistRow playlist={item} apiBase={apiBase} onOpenPlaylist={onOpenPlaylist} />
        )}
        ListHeaderComponent={
          <>
            {header}
            {loadError !== null && group !== undefined ? (
              <InlineNotice
                testID="folder-refresh-error"
                tone="danger"
                message={folderStrings.loadFailed}
                style={styles.gutter}
                retry={{
                  onRetry: () => {
                    void folders.query.refetch();
                    void playlists.refetch();
                  },
                  busy: folders.query.isFetching || playlists.isFetching,
                }}
              />
            ) : null}
          </>
        }
        ListEmptyComponent={empty}
        contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
      />

      <FolderActionsSheet
        visible={sheet === 'actions'}
        onClose={() => setSheet(null)}
        busy={busy}
        error={actionError}
        onRename={() => {
          setSheet(null);
          nameForm.open(name);
        }}
        onDelete={deleteFolder}
      />
      <FolderNameSheet
        form={nameForm}
        mode="rename"
        busy={folders.rename.isPending}
        onSubmit={submitRename}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingTop: spacing.sm, gap: spacing.xxs },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.pagePadding,
    paddingBottom: spacing.sm,
  },
  count: { flex: 1 },
  gutter: { marginHorizontal: layout.pagePadding, marginBottom: spacing.sm },
});
