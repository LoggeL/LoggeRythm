import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthContext';
import { sendToFriendStrings } from '../../localization/sendToFriendStrings';
import { followUser, unfollowUser } from '../../social/sendToFriend/api';
import {
  invalidateSocial,
  socialFailureMessage,
  useFriends,
  useSocialScope,
} from '../../social/sendToFriend/queries';
import { spacing } from '../../theme';
import { ActionButton, AppText } from '../ui';

export interface FollowUserButtonProps {
  userId: number;
  name: string;
}

/**
 * Folgen / Gefolgt on someone else's profile. Following makes them a friend
 * you can send tracks, albums and playlists to (and vice versa).
 */
export function FollowUserButton({ userId, name }: FollowUserButtonProps) {
  const { user } = useAuth();
  const scope = useSocialScope();
  const queryClient = useQueryClient();
  const friends = useFriends(scope, user !== null && user.id !== userId);
  const [error, setError] = useState<string | null>(null);
  const following = friends.data?.some((friend) => friend.id === userId && friend.following) ?? false;

  const toggle = useMutation({
    mutationFn: () => (following ? unfollowUser(userId) : followUser(userId)),
    onMutate: () => setError(null),
    onError: (cause) => setError(socialFailureMessage(cause, sendToFriendStrings.follow.failed)),
    onSuccess: async () => {
      if (scope !== null) await invalidateSocial(queryClient, scope);
    },
  });

  if (user === null || user.id === userId) return null;
  const loadError = friends.isError
    ? socialFailureMessage(friends.error, sendToFriendStrings.send.friendsFailed)
    : null;
  const shownError = error ?? loadError;

  return (
    <View style={styles.wrap}>
      <ActionButton
        testID="user-profile-follow"
        variant="secondary"
        icon={following ? 'account-check' : 'account-plus-outline'}
        label={following ? sendToFriendStrings.follow.following : sendToFriendStrings.follow.follow}
        accessibilityLabel={
          following
            ? sendToFriendStrings.follow.unfollowLabel(name)
            : sendToFriendStrings.follow.followLabel(name)
        }
        busy={toggle.isPending || friends.isPending}
        disabled={toggle.isPending || friends.isPending || friends.isError}
        onPress={() => toggle.mutate()}
      />
      {shownError !== null ? (
        <AppText
          testID="user-profile-follow-error"
          accessibilityRole="alert"
          variant="caption"
          color="danger"
          align="center"
        >
          {shownError}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: spacing.xxs },
});
