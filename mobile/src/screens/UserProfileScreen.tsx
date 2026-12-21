import React, { useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlaylistBlendResult, PublicProfile } from '../api/types';
import { resolveServerUrl } from '../api/url';
import { useAuth } from '../auth/AuthContext';
import { CatalogArtistCard, HorizontalCatalogRail } from '../components/catalog/CatalogCards';
import {
  BlendCreationOverlay,
  type BlendRequestState,
} from '../components/blend/BlendCreationOverlay';
import {
  blendFailureDetail,
  blendMemberFrom,
  blendResultMembers,
} from '../components/blend/blendMembers';
import { LibraryPlaylistRow } from '../components/library/LibraryRows';
import { FollowUserButton } from '../components/social/FollowUserButton';
import {
  ActionButton,
  AppText,
  Artwork,
  BlendCover,
  EmptyState,
  ErrorState,
  SectionHeader,
  Surface,
  TrackRowSkeleton,
} from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicQueries, musicRepository, queryKeys } from '../data';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import { wave2Strings } from '../localization/wave2Strings';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, useTvEnvironment } from '../tv';
import { catalogTestIdSegment, type ArtistRouteParams } from './catalogModel';
import type { LibraryPlaylistRouteParams } from './libraryModel';
import { InlineNotice } from '../components/library/InlineNotice';

export interface UserProfileRouteParams {
  userId: number;
  name?: string;
}

export interface UserProfileScreenProps extends UserProfileRouteParams {
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
}

export interface UserProfileViewProps {
  profile: PublicProfile | undefined;
  fallbackName?: string;
  apiBase: string;
  isPending: boolean;
  isError: boolean;
  refreshing: boolean;
  bottomInset: number;
  cardSize?: number;
  onRefresh: () => void;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
  blendSection?: React.ReactNode;
}

/** The name a public profile is shown under: its display name, the route's name, or the generic title. */
export function profileDisplayName(
  profile: PublicProfile | undefined,
  fallbackName: string | undefined,
): string {
  return (
    profile?.display_name?.trim()
    || fallbackName?.trim()
    || strings.profile.publicProfileTitle
  );
}

export function UserProfileView({
  profile,
  fallbackName,
  apiBase,
  isPending,
  isError,
  refreshing,
  bottomInset,
  cardSize,
  onRefresh,
  onOpenPlaylist,
  onOpenArtist,
  blendSection,
}: UserProfileViewProps) {
  if (isPending && profile === undefined) {
    return (
      <View testID="user-profile-loading" style={[styles.container, styles.padded]}>
        <TrackRowSkeleton count={4} accessibilityLabel={strings.common.loading} />
      </View>
    );
  }
  if (isError && profile === undefined) {
    return (
      <View testID="user-profile-error" style={[styles.container, styles.padded]}>
        <ErrorState
          layout="page"
          testID="user-profile-error-state"
          retryTestID="user-profile-retry"
          message={strings.profile.publicProfileLoadFailed}
          onRetry={onRefresh}
        />
      </View>
    );
  }

  const displayName = profileDisplayName(profile, fallbackName);
  const avatarUri =
    profile?.avatar_url ? resolveServerUrl(profile.avatar_url, apiBase) : null;
  const playlists = profile?.playlists ?? [];
  const topArtists = profile?.top_artists ?? [];

  return (
    <ScrollView
      testID="user-profile-screen"
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.accent}
          colors={[colors.accent]}
          progressBackgroundColor={colors.surfaceElevated}
        />
      }
    >
      <View testID="user-profile-hero" style={styles.hero}>
        <Artwork uri={avatarUri} size={layout.artwork.lg} shape="round" icon="account" />
        <AppText
          testID="user-profile-name"
          accessibilityRole="header"
          variant="hero"
          align="center"
          numberOfLines={2}
        >
          {displayName}
        </AppText>
        {blendSection}
      </View>

      {topArtists.length > 0 ? (
        <View testID="user-profile-top-artists" style={styles.section}>
          <SectionHeader title={strings.profile.topArtists} />
          <HorizontalCatalogRail
            id="user-profile-artists"
            data={topArtists}
            keyExtractor={(artist) => String(artist.id)}
            renderItem={(artist) => (
              <CatalogArtistCard
                artist={artist}
                cardSize={cardSize}
                testID={`user-profile-artist-${catalogTestIdSegment(artist.id)}`}
                onPress={() => onOpenArtist({ artistId: artist.id, name: artist.name })}
              />
            )}
          />
        </View>
      ) : null}

      <View testID="user-profile-playlists" style={styles.section}>
        <SectionHeader title={strings.profile.publicProfilePlaylists} />
        {playlists.length === 0 ? (
          <EmptyState
            testID="user-profile-no-playlists"
            icon="playlist-music-outline"
            title={strings.profile.publicProfileNoPlaylists}
          />
        ) : (
          playlists.map((playlist) => (
            <LibraryPlaylistRow
              key={playlist.id}
              playlist={playlist}
              apiBase={apiBase}
              onOpenPlaylist={onOpenPlaylist}
            />
          ))
        )}
      </View>
    </ScrollView>
  );
}

interface TasteBlendCardProps {
  /** The loaded profile of the other listener; its id is the blend partner. */
  partner: PublicProfile;
  partnerName: string;
  apiBase: string;
  onOpenPlaylist: (params: LibraryPlaylistRouteParams) => void;
}

/**
 * "Create Taste Blend" on someone else's profile. Tapping opens the
 * full-screen BlendCreationOverlay while the request runs. The request and
 * its result live here, not in the overlay: closing the overlay early never
 * loses the new blend, which then shows up in the inline result card.
 */
export function TasteBlendCard({ partner, partnerName, apiBase, onOpenPlaylist }: TasteBlendCardProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [result, setResult] = useState<PlaylistBlendResult | null>(null);
  const [request, setRequest] = useState<BlendRequestState | null>(null);
  const [overlayOpen, setOverlayOpen] = useState(false);
  // Set synchronously on tap: `mutation.isPending` only flips after a
  // re-render, and create_blend_playlist is not idempotent (every POST makes
  // another "Blend: A × B"), so a double tap must never send two requests.
  const requestInFlight = useRef(false);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!musicRepository.createPlaylistBlend) {
        throw new Error('Taste Blend endpoint is unavailable');
      }
      return musicRepository.createPlaylistBlend(partner.id);
    },
    onSuccess: (created) => {
      requestInFlight.current = false;
      setResult(created);
      setRequest({ status: 'success', result: created });
      if (user !== null) {
        const scope = musicCacheScope(getCurrentApiBase(), user.id);
        void queryClient.invalidateQueries({ queryKey: queryKeys.playlists.owned(scope) });
      }
    },
    onError: (cause: unknown) => {
      requestInFlight.current = false;
      setRequest({ status: 'error', detail: blendFailureDetail(cause) });
    },
  });

  // A blend is made by a signed-in listener with someone else.
  if (user === null || user.id === partner.id) return null;

  const startBlend = () => {
    // A second tap (create button or the overlay's Retry) while the request runs.
    if (requestInFlight.current || mutation.isPending) return;
    requestInFlight.current = true;
    setRequest({ status: 'pending' });
    setOverlayOpen(true);
    mutation.mutate();
  };
  const openBlend = (created: PlaylistBlendResult) => {
    setOverlayOpen(false);
    onOpenPlaylist({
      kind: 'playlist',
      playlistId: created.playlist.id,
      name: created.playlist.name,
    });
  };
  const blendError = request?.status === 'error' ? request.detail : null;

  return (
    <View testID="user-profile-blend" style={styles.blendWrap}>
      {result === null ? (
        <ActionButton
          testID="user-profile-create-blend"
          icon="heart-multiple-outline"
          variant="primary"
          label={mutation.isPending ? wave2Strings.blend.creating : wave2Strings.blend.createButton}
          busy={mutation.isPending}
          disabled={mutation.isPending}
          onPress={startBlend}
        />
      ) : (
        <Surface padded testID="user-profile-blend-result" style={styles.blendCard}>
          <View style={styles.blendSummary}>
            <BlendCover
              testID="user-profile-blend-cover"
              members={blendResultMembers(result, apiBase)}
              size={layout.artwork.md}
            />
            <View style={styles.blendSummaryText}>
              <AppText variant="title" color="accent">
                {wave2Strings.blend.matchBadge(result.match_percent)}
              </AppText>
              <AppText variant="caption" color="secondary">
                {wave2Strings.blend.sharedTracks(result.shared_tracks_count)}
              </AppText>
            </View>
          </View>
          {result.shared_artists.length > 0 ? (
            <AppText variant="callout" color="primary" align="center">
              {wave2Strings.blend.sharedArtists(result.shared_artists.slice(0, 5).join(', '))}
            </AppText>
          ) : null}
          <ActionButton
            testID="user-profile-open-blend"
            icon="playlist-music"
            variant="primary"
            label={wave2Strings.blend.openPlaylist}
            onPress={() => openBlend(result)}
          />
        </Surface>
      )}
      {blendError !== null ? (
        <InlineNotice
          testID="user-profile-blend-error"
          tone="danger"
          message={wave2Strings.blend.failed}
          detail={blendError}
        />
      ) : null}
      {overlayOpen && request !== null ? (
        <BlendCreationOverlay
          request={request}
          me={blendMemberFrom(user, apiBase)}
          partner={blendMemberFrom(partner, apiBase)}
          partnerName={partnerName}
          apiBase={apiBase}
          onOpenPlaylist={(playlistId) => {
            if (result === null || result.playlist.id !== playlistId) {
              throw new Error(
                `Blend overlay opened playlist ${playlistId}, but the created blend is ${result === null ? 'missing' : result.playlist.id}`,
              );
            }
            openBlend(result);
          }}
          onRetry={startBlend}
          onClose={() => setOverlayOpen(false)}
        />
      ) : null}
    </View>
  );
}

/** Public listener profile backed by GET /api/users/{user_id}. */
export default function UserProfileScreen({
  userId,
  name,
  onOpenPlaylist,
  onOpenArtist,
}: UserProfileScreenProps) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error(`UserProfileScreen requires a positive userId, received ${String(userId)}`);
  }
  const apiBase = getCurrentApiBase();
  const bottomInset = useBottomInset();
  const tv = useTvEnvironment();
  const query = useQuery(musicQueries.publicProfile(userId));
  const profile = query.data;
  if (profile !== undefined && profile.id !== userId) {
    throw new Error(`Public profile ${profile.id} was returned for user ${userId}`);
  }

  return (
    <TvFocusScope scope="user-profile">
      <UserProfileView
        profile={profile}
        fallbackName={name}
        apiBase={apiBase}
        isPending={query.isPending}
        isError={query.isError}
        refreshing={query.isFetching && !query.isPending}
        bottomInset={bottomInset}
        onRefresh={() => void query.refetch()}
        onOpenPlaylist={onOpenPlaylist}
        onOpenArtist={onOpenArtist}
        // Android TV is for browsing and playing: following and Taste Blend stay on the phone.
        blendSection={
          profile === undefined || tv.isTv ? null : (
            <>
              <FollowUserButton userId={profile.id} name={profileDisplayName(profile, name)} />
              <TasteBlendCard
                partner={profile}
                partnerName={profileDisplayName(profile, name)}
                apiBase={apiBase}
                onOpenPlaylist={onOpenPlaylist}
              />
            </>
          )
        }
      />
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  padded: { padding: layout.pagePadding },
  content: { gap: layout.sectionGap, paddingTop: spacing.xl },
  hero: {
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: layout.pagePadding,
  },
  blendWrap: {
    width: '100%',
    alignItems: 'center',
    gap: spacing.xs,
  },
  blendCard: {
    width: '100%',
    gap: spacing.sm,
    alignItems: 'center',
  },
  blendSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  blendSummaryText: {
    flexShrink: 1,
    gap: spacing.xxs,
  },
  section: { gap: layout.headerGap },
});
