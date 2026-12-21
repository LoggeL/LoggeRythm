import React, { useMemo, useState } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { PlaylistSummary } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { DragReorderList } from '../components/library/DragReorderList';
import { InlineNotice } from '../components/library/InlineNotice';
import { LibraryPlaylistRow } from '../components/library/LibraryRows';
import {
  FolderActionsSheet,
  FolderNameSheet,
  useFolderNameForm,
} from '../components/library/PlaylistFolderSheets';
import {
  groupPlaylistsByFolder,
  mergeShownPlaylistOrder,
  usePlaylistFolders,
} from '../components/library/usePlaylistFolders';
import {
  ActionButton,
  AppText,
  EmptyState,
  ErrorState,
  IconButton,
  TrackRowSkeleton,
} from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicQueries } from '../data';
import { libraryPinRef } from '../data/libraryPinsModel';
import { useLibraryPinToggle } from '../components/library/useLibraryPins';
import { useBackHandler } from '../hooks/useBackHandler';
import { useBottomInset } from '../hooks/useBottomInset';
import { folderStrings } from '../localization/folderStrings';
import { colors, layout, spacing } from '../theme';
import { useTvEnvironment } from '../tv';
import type { LibraryPlaylistRouteParams } from './libraryModel';
import { libraryStrings } from './libraryStrings';
import { type Failure, failure } from '../components/ui/failure';

export interface PlaylistFolderScreenProps {
  folderId: number;
  name: string;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
  /** Leaves the screen after the folder was deleted. */
  onDeleted: () => void;
}

type FolderSheet = 'actions' | null;

function playlistKey(playlist: PlaylistSummary): string {
  return String(playlist.id);
}

function playlistName(playlist: PlaylistSummary): string {
  return playlist.name;
}

/**
 * One folder of the Library: its playlists, plus reorder/rename/delete in the ⋯
 * sheet. On TV the page only lists the playlists: there is no folder editing.
 */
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
  const [reordering, setReordering] = useState(false);
  const [reorderError, setReorderError] = useState<Failure | null>(null);
  const tv = useTvEnvironment();
  // Android Back leaves reorder mode before it leaves the folder.
  useBackHandler(reordering, () => {
    setReordering(false);
    return true;
  });

  const group = useMemo(() => {
    if (folders.query.data === undefined || playlists.data === undefined) return undefined;
    return (
      groupPlaylistsByFolder(playlists.data, folders.query.data).folders.find(
        (entry) => entry.folder.id === folderId,
      ) ?? null
    );
  }, [folderId, folders.query.data, playlists.data]);

  const name = group?.folder.name ?? routeName;
  const pin = useLibraryPinToggle({
    scope,
    // Only a loaded folder of this account can be pinned.
    target: group === undefined || group === null
      ? null
      : {
          ref: libraryPinRef('folder', folderId),
          snapshot: { title: name, subtitle: '', cover: null, item_count: group.playlists.length },
        },
    onResult: setActionError,
  });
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

  const saveOrder = (shown: readonly PlaylistSummary[]) => {
    if (group === undefined || group === null) {
      throw new Error(`Folder ${folderId} must be loaded before its playlists are reordered`);
    }
    setReorderError(null);
    folders.reorderPlaylists.mutate(
      {
        folderId,
        playlistIds: mergeShownPlaylistOrder(
          group.folder.playlist_ids,
          shown.map((playlist) => playlist.id),
        ),
      },
      {
        onSuccess: () => AccessibilityInfo.announceForAccessibility(folderStrings.reorderSaved),
        onError: (cause) => {
          setReorderError(failure(folderStrings.reorderFailed, cause));
          AccessibilityInfo.announceForAccessibility(folderStrings.reorderFailed);
        },
      },
    );
  };

  const inReorderMode = reordering && group !== undefined && group !== null;

  const header = (
    <View style={styles.header}>
      <AppText variant="callout" color="secondary" style={styles.count}>
        {inReorderMode
          ? folderStrings.reorderHint
          : group ? folderStrings.playlistCount(group.playlists.length) : ''}
      </AppText>
      {inReorderMode ? (
        <ActionButton
          testID="folder-reorder-done"
          label={folderStrings.reorderDone}
          icon="check"
          variant="secondary"
          busy={folders.reorderPlaylists.isPending}
          onPress={() => setReordering(false)}
        />
      ) : tv.isTv ? null : (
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
      )}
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
        // The hint explains editing, which TV does not offer.
        message={tv.isTv ? undefined : folderStrings.emptyHint}
      />
    );
  }

  const reorderNotice = reorderError === null ? null : (
    <InlineNotice
      testID="folder-reorder-error"
      tone="danger"
      live="assertive"
      message={reorderError.message}
      detail={reorderError.detail}
      style={styles.gutter}
    />
  );

  return (
    <View testID="playlist-folder-screen" style={styles.container}>
      {inReorderMode ? (
        <DragReorderList<PlaylistSummary>
          testID="folder-reorder-list"
          items={group.playlists}
          keyOf={playlistKey}
          labelOf={playlistName}
          disabled={folders.reorderPlaylists.isPending}
          onReorder={saveOrder}
          style={styles.reorderList}
          renderRow={(item, { handle }) => (
            <LibraryPlaylistRow
              playlist={item}
              apiBase={apiBase}
              onOpenPlaylist={onOpenPlaylist}
              trailing={handle}
            />
          )}
          ListHeaderComponent={
            <>
              {header}
              {reorderNotice}
            </>
          }
          contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
        />
      ) : (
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
            {reorderNotice}
          </>
        }
        ListEmptyComponent={empty}
        contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
      />
      )}

      <FolderActionsSheet
        visible={sheet === 'actions'}
        onClose={() => setSheet(null)}
        busy={busy}
        error={actionError}
        onReorder={tv.isTv ? undefined : {
          disabled: group === undefined || group === null || group.playlists.length < 2,
          onPress: () => {
            setSheet(null);
            setReorderError(null);
            setReordering(true);
          },
        }}
        onRename={() => {
          setSheet(null);
          nameForm.open(name);
        }}
        onDelete={deleteFolder}
        pin={pin}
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
  reorderList: { flex: 1 },
  gutter: { marginHorizontal: layout.pagePadding, marginBottom: spacing.sm },
});
