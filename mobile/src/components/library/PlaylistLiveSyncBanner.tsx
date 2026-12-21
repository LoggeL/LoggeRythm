import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { SseHttpError } from '../../api/sseStream';
import type { PlaylistLiveEvent } from '../../api/types';
import { getConnectivitySnapshot, subscribeConnectivity } from '../../connectivity/store';
import { openPlaylistEventsStream } from '../../data/playlistEventsStream';
import { queryKeys } from '../../data/queryKeys';
import { useLiveStream } from '../../hooks/useLiveStream';
import { wave2Strings } from '../../localization/wave2Strings';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, radii, spacing } from '../../theme';
import { ActionButton, AppText } from '../ui';
import { type Failure, failure } from '../ui/failure';
import { InlineNotice } from './InlineNotice';

export interface PlaylistLiveSyncBannerProps {
  playlistId: number;
  scope: string;
  currentRevision: number;
  focused: boolean;
  isCollaborative: boolean;
  onExit: () => void;
}

/**
 * Live collaborative playlist SSE subscriber (`GET /api/playlists/{id}/events`).
 * Refetches when a newer revision arrives, and surfaces loud access revocation /
 * deletion notices so editors are never stranded on stale playlist state.
 */
export function PlaylistLiveSyncBanner({
  playlistId,
  scope,
  currentRevision,
  focused,
  isCollaborative,
  onExit,
}: PlaylistLiveSyncBannerProps) {
  const queryClient = useQueryClient();
  const connectivity = useSyncExternalStore(
    subscribeConnectivity,
    getConnectivitySnapshot,
    getConnectivitySnapshot,
  ).status;
  const revisionRef = useRef(currentRevision);
  const [terminalEvent, setTerminalEvent] = useState<'revoked' | 'deleted' | null>(null);
  const [streamError, setStreamError] = useState<Failure | null>(null);

  useEffect(() => {
    revisionRef.current = currentRevision;
  }, [currentRevision]);

  const enterTerminal = (kind: 'revoked' | 'deleted') => {
    setStreamError(null);
    setTerminalEvent(kind);
    void queryClient.invalidateQueries({ queryKey: queryKeys.playlists.owned(scope) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.playlists.detail(scope, playlistId) });
    AccessibilityInfo.announceForAccessibility(
      kind === 'deleted' ? wave2Strings.collab.deletedNotice : wave2Strings.collab.revokedNotice,
    );
  };

  useLiveStream<PlaylistLiveEvent>(
    isCollaborative && focused && connectivity !== 'offline' && terminalEvent === null,
    `${scope}:${playlistId}`,
    {
      open: (handlers) => openPlaylistEventsStream(playlistId, handlers),
      onMessage: (evt) => {
        setStreamError(null);
        if (evt.event === 'deleted' || evt.event === 'revoked') {
          enterTerminal(evt.event);
          return;
        }
        if (
          (evt.event === 'updated' || evt.event === 'snapshot')
          && evt.revision > revisionRef.current
        ) {
          revisionRef.current = evt.revision;
          void queryClient.invalidateQueries({
            queryKey: queryKeys.playlists.detail(scope, playlistId),
          });
        }
      },
      onFailure: (error) => {
        const status = error instanceof SseHttpError ? error.status : null;
        if (status === 403 || status === 404) {
          enterTerminal(status === 403 ? 'revoked' : 'deleted');
          return 'stop';
        }
        setStreamError(failure(wave2Strings.collab.streamError, error));
        if (status !== 401) return 'retry';
        console.error(
          `[LoggeRythm] Playlist ${playlistId} live sync unauthorized (HTTP 401):`,
          error,
        );
        return 'stop';
      },
    },
  );

  if (terminalEvent !== null) {
    return (
      <View testID="playlist-live-terminal" accessibilityRole="alert" style={styles.dangerBox}>
        <AppText variant="callout" color="danger">
          {terminalEvent === 'deleted'
            ? wave2Strings.collab.deletedNotice
            : wave2Strings.collab.revokedNotice}
        </AppText>
        <ActionButton
          testID="playlist-live-exit"
          variant="secondary"
          label={libraryStrings.common.dismiss}
          onPress={onExit}
        />
      </View>
    );
  }

  if (streamError !== null) {
    return (
      <InlineNotice
        testID="playlist-live-error"
        message={streamError.message}
        detail={streamError.detail}
      />
    );
  }

  if (!isCollaborative || connectivity === 'offline') return null;

  return (
    <View testID="playlist-live-badge" style={styles.liveRow}>
      <View style={styles.liveDot} />
      <AppText variant="micro" color="accent">
        {wave2Strings.collab.liveBadge}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  liveRow: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.xs,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.accentSubtle,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  dangerBox: {
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.dangerSubtle,
    gap: spacing.xs,
  },
});
