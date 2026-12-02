import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { tryResolveServerUrl } from '../../api/url';
import { getCurrentApiBase } from '../../config';
import { sendToFriendStrings } from '../../localization/sendToFriendStrings';
import {
  openAlbumInActiveTab,
  openPlaylistInActiveTab,
} from '../../navigation/rootNavigation';
import { playTracks } from '../../player/controller';
import {
  markInboxRead,
  markInboxReadAll,
  newestInboxId,
  type InboxEntry,
} from '../../social/sendToFriend/api';
import { friendName } from '../../social/sendToFriend/names';
import {
  invalidateSocial,
  setInboxUnreadCount,
  socialFailureMessage,
  useInbox,
  useSocialScope,
} from '../../social/sendToFriend/queries';
import { colors, layout, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import {
  ActionButton,
  AppText,
  Artwork,
  BottomSheet,
  EmptyState,
  ErrorState,
  TrackRowSkeleton,
} from '../ui';

export interface InboxSheetProps {
  visible: boolean;
  onClose: () => void;
}

function kindLabel(entry: InboxEntry): string {
  const copy = sendToFriendStrings.inbox;
  return entry.item_type === 'track'
    ? copy.kindTrack
    : entry.item_type === 'album'
      ? copy.kindAlbum
      : copy.kindPlaylist;
}

/** Play a sent track, or open a sent album/playlist in the active tab. */
export async function openInboxEntry(entry: InboxEntry): Promise<void> {
  switch (entry.item_type) {
    case 'track': {
      if (entry.track === null) throw new Error(`Inbox item ${entry.id} has no track`);
      await playTracks([entry.track], 0, {
        context: { type: 'collection', id: `inbox:${entry.id}`, label: entry.title },
      });
      return;
    }
    case 'album':
      if (openAlbumInActiveTab({ albumId: entry.item_id, title: entry.title }) !== 'opened') {
        throw new Error('Navigation is not ready to open the sent album');
      }
      return;
    case 'playlist': {
      const playlistId = Number(entry.item_id);
      if (!Number.isSafeInteger(playlistId) || playlistId <= 0) {
        throw new Error(`Inbox item ${entry.id} has invalid playlist id ${entry.item_id}`);
      }
      const result = openPlaylistInActiveTab({ kind: 'playlist', playlistId, name: entry.title });
      if (result !== 'opened') throw new Error('Navigation is not ready to open the sent playlist');
      return;
    }
  }
}

interface InboxRowProps {
  entry: InboxEntry;
  disabled: boolean;
  onPress: () => void;
}

function InboxRow({ entry, disabled, onPress }: InboxRowProps) {
  const copy = sendToFriendStrings.inbox;
  const sender = friendName(entry.sender);
  const cover = entry.cover_url === null
    ? null
    : tryResolveServerUrl(entry.cover_url, getCurrentApiBase());
  const label = entry.item_type === 'track'
    ? copy.playLabel(entry.title, sender)
    : copy.openLabel(entry.title, sender);
  return (
    <Pressable
      testID={`inbox-entry-${entry.id}`}
      accessibilityRole="button"
      accessibilityLabel={entry.read ? label : `${copy.unread}: ${label}`}
      accessibilityHint={entry.message ?? undefined}
      disabled={disabled}
      android_ripple={{ color: colors.fillStrong, borderless: false }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
      ]}
    >
      <Artwork
        uri={cover}
        size={layout.artwork.sm}
        icon={entry.item_type === 'album' ? 'album' : entry.item_type === 'playlist' ? 'playlist-music' : 'music-note'}
      />
      <View style={styles.copy}>
        <AppText variant="bodyStrong" numberOfLines={1}>{entry.title}</AppText>
        <AppText variant="caption" color="secondary" numberOfLines={1}>
          {[kindLabel(entry), entry.subtitle, copy.from(sender)].filter((p) => p.length > 0).join(' · ')}
        </AppText>
        {entry.message !== null ? (
          <AppText variant="callout" numberOfLines={3} style={styles.message}>
            {`„${entry.message}“`}
          </AppText>
        ) : null}
      </View>
      {entry.read ? null : (
        <View
          testID={`inbox-entry-${entry.id}-unread`}
          accessible={false}
          importantForAccessibility="no"
          style={styles.unreadDot}
        />
      )}
      <AppIcon
        name={entry.item_type === 'track' ? 'play' : 'chevron-right'}
        size={22}
        color={colors.textMuted}
      />
    </Pressable>
  );
}

/** "Gesendet an dich": what friends sent, newest first; tapping plays or opens it. */
export default function InboxSheet({ visible, onClose }: InboxSheetProps) {
  const scope = useSocialScope();
  const queryClient = useQueryClient();
  const inbox = useInbox(scope, visible);
  const [busyId, setBusyId] = useState<number | 'all' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const openEntry = (entry: InboxEntry) => {
    if (busyId !== null || scope === null) return;
    setError(null);
    setBusyId(entry.id);
    void (async () => {
      if (!entry.read) {
        try {
          setInboxUnreadCount(queryClient, scope, await markInboxRead([entry.id]));
        } catch (cause) {
          setError(socialFailureMessage(cause, sendToFriendStrings.inbox.markReadFailed));
          return;
        }
        await invalidateSocial(queryClient, scope);
      }
      try {
        await openInboxEntry(entry);
        // A track plays in place; an album/playlist opened on the tab stack below.
        if (entry.item_type !== 'track') onClose();
      } catch (cause) {
        setError(socialFailureMessage(cause, sendToFriendStrings.inbox.openFailed));
      }
    })().finally(() => setBusyId(null));
  };

  /** Clears unread items beyond the 50 listed ones too, so the avatar dot can reach zero. */
  const markAllRead = () => {
    if (busyId !== null || scope === null || !inbox.isSuccess) return;
    const upToId = newestInboxId(inbox.data.items);
    if (upToId === null) {
      throw new Error(`Inbox reports ${inbox.data.unread_count} unread items but lists none`);
    }
    setError(null);
    setBusyId('all');
    void (async () => {
      try {
        setInboxUnreadCount(queryClient, scope, await markInboxReadAll(upToId));
      } catch (cause) {
        setError(socialFailureMessage(cause, sendToFriendStrings.inbox.markReadFailed));
        return;
      }
      await invalidateSocial(queryClient, scope);
    })().finally(() => setBusyId(null));
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={sendToFriendStrings.inbox.close}
      title={sendToFriendStrings.inbox.title}
      testID="inbox-sheet"
    >
      {error !== null ? (
        <AppText
          testID="inbox-sheet-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
          style={styles.error}
        >
          {error}
        </AppText>
      ) : null}
      {inbox.isPending ? (
        <TrackRowSkeleton
          count={3}
          testID="inbox-sheet-loading"
          accessibilityLabel={sendToFriendStrings.inbox.loading}
        />
      ) : inbox.isError ? (
        <ErrorState
          layout="inline"
          testID="inbox-sheet-load-error"
          message={socialFailureMessage(inbox.error, sendToFriendStrings.inbox.loadFailed)}
          onRetry={() => void inbox.refetch()}
          retryBusy={inbox.isFetching}
        />
      ) : inbox.data.items.length === 0 ? (
        <EmptyState
          layout="inline"
          icon="inbox-outline"
          testID="inbox-sheet-empty"
          title={sendToFriendStrings.inbox.empty}
          message={sendToFriendStrings.inbox.emptyBody}
        />
      ) : (
        <ScrollView testID="inbox-sheet-list" style={styles.scroll} contentContainerStyle={styles.list}>
          {inbox.data.unread_count > 0 ? (
            <ActionButton
              testID="inbox-sheet-mark-all-read"
              variant="ghost"
              icon="check"
              label={busyId === 'all'
                ? sendToFriendStrings.inbox.markingAllRead
                : sendToFriendStrings.inbox.markAllRead}
              busy={busyId === 'all'}
              disabled={busyId !== null}
              onPress={markAllRead}
              style={styles.markAll}
            />
          ) : null}
          {inbox.data.items.map((entry) => (
            <InboxRow
              key={entry.id}
              entry={entry}
              disabled={busyId !== null}
              onPress={() => openEntry(entry)}
            />
          ))}
        </ScrollView>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  error: { paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  markAll: { alignSelf: 'flex-start', marginHorizontal: spacing.sm, marginBottom: spacing.xs },
  scroll: { flexGrow: 0 },
  list: { paddingBottom: spacing.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.rowHeight,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
  message: { color: colors.textPrimary },
  unreadDot: {
    width: metrics.badgeDot - metrics.badgeDotRing,
    height: metrics.badgeDot - metrics.badgeDotRing,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  pressed: { opacity: opacity.pressed },
  disabled: { opacity: opacity.disabled },
});
