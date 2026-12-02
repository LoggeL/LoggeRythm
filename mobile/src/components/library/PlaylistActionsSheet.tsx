import React from 'react';
import { ScrollView, StyleSheet, Switch, View } from 'react-native';
import { libraryStrings } from '../../screens/libraryStrings';
import { wave2Strings } from '../../localization/wave2Strings';
import { folderStrings } from '../../localization/folderStrings';
import { colors, spacing } from '../../theme';
import OfflinePlaylistControl, {
  type OfflinePlaylistControlCopy,
  type OfflinePlaylistControlState,
} from '../offline/OfflinePlaylistControl';
import { AppText, BottomSheet, IconButton, ListSeparator } from '../ui';
import { LibraryPinActionRow, type LibraryPinControlState } from './LibraryPins';
import { SheetActionRow } from './SheetActionRow';

export interface PlaylistActionsOffline {
  state: OfflinePlaylistControlState;
  copy: OfflinePlaylistControlCopy;
  disabled: boolean;
  onDownload: () => void;
  onRetry: () => void;
  onRemove: () => void;
}

export interface PlaylistActionsOwner {
  isPublic: boolean;
  isCollaborative?: boolean;
  /** A mutation is in flight: every owner action is disabled. */
  busy: boolean;
  /** Reordering needs at least one track. */
  canReorder: boolean;
  reordering: boolean;
  onVisibilityChange: (isPublic: boolean) => void;
  onCollaborativeChange?: (isCollaborative: boolean) => void;
  onEdit: () => void;
  onToggleReorder: () => void;
  onDelete: () => void;
}

export interface PlaylistActionsCollaborator {
  isCollaborative: boolean;
  canEditTracks: boolean;
  busy: boolean;
  canReorder: boolean;
  reordering: boolean;
  onToggleReorder: () => void;
  onLeave: () => void;
}

export interface PlaylistActionsSheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * Offline download status; null for collections that cannot be downloaded.
   * Shown only once there is status beyond "not downloaded" (progress, partial
   * failures, retry, remove): the hero's download button starts a download
   * itself and opens this sheet for every other state.
   */
  offline: PlaylistActionsOffline | null;
  /** Owner section; null for non-owners. */
  owner: PlaylistActionsOwner | null;
  /** Non-owner collaborator section; null for owners and non-members. */
  collaborator?: PlaylistActionsCollaborator | null;
  /** Explains to a viewer why there are no edit actions. */
  showViewerNotice: boolean;
  /** Share canonical playlist URL via the native Android share sheet. */
  onShare?: () => void;
  /** Start a seeded radio queue from the playlist's or Liked Songs' tracks. */
  onStartRadio?: () => void;
  /** Start Smart Shuffle (playlist shuffled with suggestions); also a long-press on Shuffle. */
  onSmartShuffle?: () => void;
  /** Open the duplicate inspector & deduplicator sheet (editable playlists only). */
  onFindDuplicates?: () => void;
  /** Open the folder picker (playlists in the viewer's library only). */
  folder?: { currentName: string | null; onMove: () => void };
  /** „Anheften“ / „Lösen“ (playlists in the viewer's library only). */
  pin?: LibraryPinControlState;
  /** „Auswählen“: enters selection mode (needs at least one track). */
  onSelect?: () => void;
}

/**
 * The playlist's overflow menu: offline download status (not the plain
 * "Download" action, which lives only in the hero),
 * owner management (visibility, collaboration, edit, reorder, delete),
 * or collaborator actions (reorder when active, leave). The collaborators sheet
 * opens from the hero's avatar row, its single entry point.
 */
export function PlaylistActionsSheet({
  visible,
  onClose,
  offline,
  owner,
  collaborator = null,
  showViewerNotice,
  onShare,
  onStartRadio,
  onSmartShuffle,
  onFindDuplicates,
  folder,
  pin,
  onSelect,
}: PlaylistActionsSheetProps) {
  const offlineStatus = offline !== null && offline.state.kind !== 'idle' ? offline : null;
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={libraryStrings.playlist.closeMenu}
      testID="playlist-actions-modal"
      contentStyle={styles.sheet}
    >
      <View style={styles.header}>
        <AppText accessibilityRole="header" variant="section" numberOfLines={1} style={styles.title}>
          {libraryStrings.playlist.actionsTitle}
        </AppText>
        <IconButton
          testID="playlist-actions-close"
          icon="close"
          variant="tonal"
          accessibilityLabel={libraryStrings.playlist.closeMenu}
          onPress={onClose}
        />
      </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        {offlineStatus === null ? null : (
          <View style={styles.section}>
            <AppText variant="overline" color="muted">{libraryStrings.playlist.menuTitle}</AppText>
            <OfflinePlaylistControl
              testID="playlist-offline-menu-control"
              state={offlineStatus.state}
              copy={offlineStatus.copy}
              disabled={offlineStatus.disabled}
              onDownload={offlineStatus.onDownload}
              onRetry={offlineStatus.onRetry}
              onRemove={offlineStatus.onRemove}
            />
          </View>
        )}

        {onSelect === undefined ? null : (
          <SheetActionRow
            testID="playlist-select"
            icon="checkbox-multiple-marked-outline"
            label={libraryStrings.selection.enter}
            description={libraryStrings.selection.enterHint}
            onPress={onSelect}
          />
        )}

        {onSmartShuffle === undefined ? null : (
          <SheetActionRow
            testID="playlist-smart-shuffle"
            icon="creation"
            label={libraryStrings.playlist.smartShuffle}
            description={libraryStrings.playlist.smartShuffleDetail}
            onPress={onSmartShuffle}
          />
        )}

        {onStartRadio === undefined ? null : (
          <SheetActionRow
            testID="playlist-start-radio"
            icon="radio-tower"
            label={wave2Strings.playlistTools.startRadio}
            onPress={onStartRadio}
          />
        )}

        {onFindDuplicates === undefined ? null : (
          <SheetActionRow
            testID="playlist-find-duplicates"
            icon="broom"
            label={wave2Strings.playlistTools.findDuplicates}
            onPress={onFindDuplicates}
          />
        )}

        {folder === undefined ? null : (
          <SheetActionRow
            testID="playlist-move-to-folder"
            icon="folder-move-outline"
            label={folderStrings.moveToFolder}
            description={folder.currentName === null
              ? undefined
              : folderStrings.moveToFolderCurrent(folder.currentName)}
            onPress={folder.onMove}
          />
        )}

        {pin === undefined ? null : <LibraryPinActionRow testID="playlist-pin" state={pin} />}

        {onShare === undefined ? null : (
          <SheetActionRow
            testID="playlist-share"
            icon="share-variant"
            label={libraryStrings.playlist.share}
            onPress={onShare}
          />
        )}

        {owner === null ? null : (
          <View testID="playlist-owner-controls">
            {offlineStatus === null ? null : <ListSeparator style={styles.separator} />}
            <SheetActionRow
              icon={owner.isPublic ? 'earth' : 'lock-outline'}
              label={owner.isPublic
                ? libraryStrings.playlist.public
                : libraryStrings.playlist.private}
              description={owner.isPublic
                ? libraryStrings.playlist.publicHint
                : libraryStrings.playlist.privateHint}
              trailing={
                <Switch
                  testID="playlist-visibility"
                  accessibilityLabel={owner.isPublic
                    ? libraryStrings.playlist.makePrivate
                    : libraryStrings.playlist.makePublic}
                  accessibilityState={{ disabled: owner.busy }}
                  disabled={owner.busy}
                  value={owner.isPublic}
                  onValueChange={owner.onVisibilityChange}
                  trackColor={{ false: colors.border, true: colors.accentSolid }}
                  thumbColor={owner.isPublic ? colors.accentSoft : colors.textSecondary}
                />
              }
            />
            {owner.onCollaborativeChange === undefined ? null : (
              <SheetActionRow
                icon="account-multiple-outline"
                label={libraryStrings.playlist.collaborative}
                description={owner.isCollaborative
                  ? libraryStrings.playlist.collaborativeHint
                  : libraryStrings.playlist.collaborativeOffHint}
                trailing={
                  <Switch
                    testID="playlist-collaborative"
                    accessibilityLabel={owner.isCollaborative
                      ? libraryStrings.playlist.disableCollaborative
                      : libraryStrings.playlist.makeCollaborative}
                    accessibilityState={{ disabled: owner.busy }}
                    disabled={owner.busy}
                    value={owner.isCollaborative === true}
                    onValueChange={owner.onCollaborativeChange}
                    trackColor={{ false: colors.border, true: colors.accentSolid }}
                    thumbColor={owner.isCollaborative ? colors.accentSoft : colors.textSecondary}
                  />
                }
              />
            )}
            <SheetActionRow
              testID="playlist-edit"
              icon="pencil-outline"
              label={libraryStrings.playlist.edit}
              disabled={owner.busy}
              onPress={owner.onEdit}
            />
            {owner.canReorder ? (
              <SheetActionRow
                testID="playlist-reorder"
                icon="swap-vertical"
                label={owner.reordering
                  ? libraryStrings.playlist.reorderDone
                  : libraryStrings.playlist.reorder}
                onPress={owner.onToggleReorder}
              />
            ) : null}
            <SheetActionRow
              testID="playlist-delete"
              icon="delete-outline"
              tone="danger"
              label={libraryStrings.playlist.delete}
              disabled={owner.busy}
              onPress={owner.onDelete}
            />
          </View>
        )}

        {collaborator === null ? null : (
          <View testID="playlist-collaborator-controls">
            {offlineStatus === null ? null : <ListSeparator style={styles.separator} />}
            {collaborator.canEditTracks && collaborator.canReorder ? (
              <SheetActionRow
                testID="playlist-reorder"
                icon="swap-vertical"
                label={collaborator.reordering
                  ? libraryStrings.playlist.reorderDone
                  : libraryStrings.playlist.reorder}
                onPress={collaborator.onToggleReorder}
              />
            ) : null}
            {!collaborator.isCollaborative ? (
              <AppText
                testID="playlist-frozen-notice"
                variant="caption"
                color="muted"
                style={styles.viewerNotice}
              >
                {libraryStrings.playlist.frozenNotice}
              </AppText>
            ) : null}
            <SheetActionRow
              testID="playlist-leave"
              icon="logout"
              tone="danger"
              label={libraryStrings.playlist.leave}
              description={libraryStrings.playlist.leaveHint}
              disabled={collaborator.busy}
              onPress={collaborator.onLeave}
            />
          </View>
        )}

        {showViewerNotice ? (
          <AppText
            testID="playlist-viewer-permissions"
            variant="caption"
            color="muted"
            style={styles.viewerNotice}
          >
            {libraryStrings.playlist.ownerOnly}
          </AppText>
        ) : null}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.sm },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.sm,
    paddingBottom: spacing.xs,
  },
  title: { flex: 1 },
  content: { gap: spacing.xs, paddingBottom: spacing.xs },
  section: { gap: spacing.sm, paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  separator: { marginVertical: spacing.xs },
  viewerNotice: { paddingHorizontal: spacing.sm, paddingTop: spacing.xs },
});
