import React, { useState, useSyncExternalStore } from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  ToastAndroid,
  View,
} from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tryResolveServerUrl } from '../../api/url';
import { getCurrentApiBase } from '../../config';
import { useLocaleRevision } from '../../localization/LocaleProvider';
import { sendToFriendStrings } from '../../localization/sendToFriendStrings';
import { sendItem, type Friend } from '../../social/sendToFriend/api';
import { friendName } from '../../social/sendToFriend/names';
import {
  invalidateSocial,
  socialFailureMessage,
  useFriends,
  useSocialScope,
} from '../../social/sendToFriend/queries';
import {
  dismissShareSheet,
  getShareSheetRequest,
  subscribeShareSheet,
} from '../../social/sendToFriend/shareSheetStore';
import {
  buildSendRequest,
  shareTargetLink,
  shareTargetSummary,
} from '../../social/sendToFriend/shareTarget';
import { colors, layout, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { FormField } from '../FormField';
import {
  TrackActionRow,
  TrackActionsHeader,
  useKeyboardHeight,
} from '../TrackActionSheetParts';
import {
  ActionButton,
  AppText,
  Artwork,
  BottomSheet,
  EmptyState,
  ErrorState,
  TrackRowSkeleton,
} from '../ui';

type Mode = 'choose' | 'send';

const MESSAGE_MAX_LENGTH = 280;

interface FriendRowProps {
  friend: Friend;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
}

function FriendRow({ friend, selected, disabled, onToggle }: FriendRowProps) {
  const name = friendName(friend);
  const avatar = friend.avatar_url === null
    ? null
    : tryResolveServerUrl(friend.avatar_url, getCurrentApiBase());
  return (
    <Pressable
      testID={`send-friend-${friend.id}`}
      accessibilityRole="checkbox"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      android_ripple={{ color: colors.fillStrong, borderless: false }}
      onPress={onToggle}
      style={({ pressed }) => [
        styles.friendRow,
        pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
      ]}
    >
      <Artwork uri={avatar} size={layout.artwork.xs} shape="round" icon="account" />
      <View style={styles.friendCopy}>
        <AppText variant="bodyStrong" numberOfLines={1}>{name}</AppText>
        <AppText variant="caption" color="secondary" numberOfLines={1}>
          {sendToFriendStrings.send.relation(friend.following, friend.follows_you)}
        </AppText>
      </View>
      <AppIcon
        name={selected ? 'checkbox-marked' : 'checkbox-blank-outline'}
        color={selected ? colors.accent : colors.textMuted}
        size={22}
      />
    </Pressable>
  );
}

/**
 * Global Teilen sheet for tracks, albums and playlists: share the web link
 * through Android, or send the item to friends inside LoggeRythm with an
 * optional short message ("An Freund:in senden").
 */
export default function ShareSheetHost() {
  useLocaleRevision();
  const request = useSyncExternalStore(
    subscribeShareSheet,
    getShareSheetRequest,
    getShareSheetRequest,
  );
  const scope = useSocialScope();
  const queryClient = useQueryClient();
  const keyboardHeight = useKeyboardHeight();
  const requestId = request?.requestId ?? null;
  const [mode, setMode] = useState<Mode>('choose');
  const [selected, setSelected] = useState<number[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [stateRequestId, setStateRequestId] = useState(requestId);
  if (stateRequestId !== requestId) {
    setStateRequestId(requestId);
    setMode('choose');
    setSelected([]);
    setMessage('');
    setError(null);
    setLinkBusy(false);
  }

  const visible = request !== null && scope !== null;
  const friends = useFriends(scope, visible && mode === 'send');

  const send = useMutation({
    mutationFn: async () => {
      if (request === null) throw new Error('Share sheet is no longer open');
      return sendItem(buildSendRequest(request.target, selected, message));
    },
    onMutate: () => setError(null),
    onError: (cause) => {
      setError(socialFailureMessage(cause, sendToFriendStrings.send.failed));
    },
    onSuccess: async (sent) => {
      const done = sendToFriendStrings.send.sent(sent);
      AccessibilityInfo.announceForAccessibility(done);
      if (Platform.OS === 'android') ToastAndroid.show(done, ToastAndroid.SHORT);
      if (scope !== null) await invalidateSocial(queryClient, scope);
      dismissShareSheet(requestId ?? undefined);
    },
  });

  const pending = send.isPending || linkBusy;
  const close = () => {
    if (!pending) dismissShareSheet(requestId ?? undefined);
  };
  const back = () => {
    if (pending) return;
    if (mode === 'send') {
      setError(null);
      setMode('choose');
      return;
    }
    close();
  };

  const runShareLink = () => {
    if (request === null || pending) return;
    const active = request;
    setError(null);
    setLinkBusy(true);
    void shareTargetLink(active.target)
      .then(() => dismissShareSheet(active.requestId))
      .catch(() => {
        if (getShareSheetRequest()?.requestId === active.requestId) {
          setError(sendToFriendStrings.share.shareFailed);
        }
      })
      .finally(() => setLinkBusy(false));
  };

  const toggle = (id: number) => {
    if (pending) return;
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  };

  const summary = request === null ? null : shareTargetSummary(request.target);

  return (
    <BottomSheet
      visible={visible}
      onClose={close}
      onBack={back}
      closeLabel={sendToFriendStrings.share.close}
      testID="share-sheet"
      contentStyle={mode === 'send' ? { paddingBottom: keyboardHeight } : undefined}
    >
      <TrackActionsHeader
        title={mode === 'send' ? sendToFriendStrings.send.title : summary?.title ?? ''}
        subtitle={
          mode === 'send'
            ? summary?.title ?? ''
            : summary?.subtitle ?? ''
        }
        coverUri={summary?.cover}
        back={
          mode === 'send'
            ? { testID: 'share-sheet-back', label: sendToFriendStrings.share.back, onPress: back }
            : undefined
        }
        closeDisabled={pending}
        onClose={close}
      />
      {error !== null ? (
        <AppText
          testID="share-sheet-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
          style={styles.error}
        >
          {error}
        </AppText>
      ) : null}
      {mode === 'choose' ? (
        <View style={styles.list}>
          <TrackActionRow
            testID="share-sheet-send-to-friend"
            label={sendToFriendStrings.share.sendToFriend}
            icon="send"
            disabled={pending}
            onPress={() => {
              setError(null);
              setMode('send');
            }}
          />
          <TrackActionRow
            testID="share-sheet-link"
            label={sendToFriendStrings.share.shareLink}
            icon="share-variant"
            disabled={pending}
            busy={linkBusy}
            onPress={runShareLink}
          />
        </View>
      ) : (
        <View style={styles.sendPanel}>
          {friends.isPending ? (
            <TrackRowSkeleton
              count={2}
              testID="share-sheet-friends-loading"
              accessibilityLabel={sendToFriendStrings.send.friendsLoading}
            />
          ) : friends.isError ? (
            <ErrorState
              layout="inline"
              testID="share-sheet-friends-error"
              message={socialFailureMessage(friends.error, sendToFriendStrings.send.friendsFailed)}
              onRetry={() => void friends.refetch()}
              retryBusy={friends.isFetching}
            />
          ) : friends.data.length === 0 ? (
            <EmptyState
              layout="inline"
              icon="account-multiple-outline"
              testID="share-sheet-no-friends"
              title={sendToFriendStrings.send.noFriendsTitle}
              message={sendToFriendStrings.send.noFriendsBody}
            />
          ) : (
            <>
              <ScrollView
                testID="share-sheet-friends"
                style={styles.scroll}
                contentContainerStyle={styles.list}
                keyboardShouldPersistTaps="handled"
              >
                {friends.data.map((friend) => (
                  <FriendRow
                    key={friend.id}
                    friend={friend}
                    selected={selected.includes(friend.id)}
                    disabled={pending}
                    onToggle={() => toggle(friend.id)}
                  />
                ))}
              </ScrollView>
              <FormField
                testID="share-sheet-message"
                label={sendToFriendStrings.send.messageLabel}
                placeholder={sendToFriendStrings.send.messagePlaceholder}
                value={message}
                onChangeText={setMessage}
                maxLength={MESSAGE_MAX_LENGTH}
                editable={!pending}
                multiline
                returnKeyType="done"
                blurOnSubmit
              />
              <ActionButton
                testID="share-sheet-send"
                label={sendToFriendStrings.send.submit(selected.length)}
                icon="send"
                variant="primary"
                fullWidth
                busy={send.isPending}
                disabled={pending || selected.length === 0}
                onPress={() => send.mutate()}
              />
            </>
          )}
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  error: { paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { paddingBottom: spacing.xs },
  sendPanel: { flexShrink: 1, gap: spacing.sm, paddingHorizontal: spacing.xxs },
  friendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.rowHeight,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  friendCopy: { flex: 1, minWidth: 0 },
  pressed: { opacity: opacity.pressed },
  disabled: { opacity: opacity.disabled },
});
