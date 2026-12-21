import React, { useEffect } from 'react';
import { AccessibilityInfo, Animated, Modal, ScrollView, StyleSheet, View } from 'react-native';
import { useWindowInsets } from '../../hooks/useWindowInsets';
import type { PlaylistBlendResult } from '../../api/types';
import { wave2Strings } from '../../localization/wave2Strings';
import { colors, layout, spacing } from '../../theme';
import { ActionButton, AppText, ErrorDetail, IconButton, blendHues, type BlendCoverMember } from '../ui';
import type { BlendAnimations } from './blendAnimations';
import type { BlendStage } from './blendChoreography';
import { BlendCollisionBurst } from './BlendCollisionBurst';
import { blendResultMembers } from './blendMembers';
import { BLEND_CANVAS, BlendOrbit } from './BlendOrbit';
import { BlendRevealCover, BlendRevealDetails } from './BlendReveal';
import { useBlendChoreography } from './useBlendChoreography';
import { ABSOLUTE_FILL } from './blendLayout';

/** What the creation request is doing; owned by the caller so closing never loses it. */
export type BlendRequestState =
  | { status: 'pending' }
  | { status: 'success'; result: PlaylistBlendResult }
  | { status: 'error'; detail: string };

interface OverlayContent {
  request: BlendRequestState;
  /** The signed-in listener (owner of the new blend), avatar resolved. */
  me: BlendCoverMember;
  /** The other listener, avatar resolved. */
  partner: BlendCoverMember;
  /** How the partner is named on screen ("Du × <partnerName>"). */
  partnerName: string;
  apiBase: string;
  /** "Open Blend": the caller navigates and closes the overlay. */
  onOpenPlaylist: (playlistId: number) => void;
  onRetry: () => void;
  /** Back button, close icon and close buttons. Closing never cancels the request. */
  onClose: () => void;
}

export type BlendCreationOverlayProps = OverlayContent;

export interface BlendCreationOverlayViewProps extends OverlayContent {
  stage: BlendStage;
  anim: BlendAnimations;
  reducedMotion: boolean;
  topInset: number;
  bottomInset: number;
}

/** The screen-reader announcement for the stage just reached, or null. */
export function blendAnnouncement(
  stage: BlendStage,
  request: BlendRequestState,
  partnerName: string,
): string | null {
  if (stage !== 'reveal' || request.status !== 'success') return null;
  return wave2Strings.blend.revealAnnouncement(partnerName, request.result.match_percent);
}

function successResult(stage: BlendStage, request: BlendRequestState): PlaylistBlendResult {
  if (request.status !== 'success') {
    throw new Error(`Blend overlay is in the ${stage} stage without a successful request`);
  }
  return request.result;
}

/**
 * The hook-free body of the overlay: the stage decides the scene, the
 * animated values move it. Exported for tests and kept free of state.
 */
export function BlendCreationOverlayView({
  stage,
  anim,
  reducedMotion,
  topInset,
  bottomInset,
  request,
  me,
  partner,
  partnerName,
  apiBase,
  onOpenPlaylist,
  onRetry,
  onClose,
}: BlendCreationOverlayViewProps) {
  const pairLabel = wave2Strings.blend.mixingPair(wave2Strings.blend.you, partnerName);
  const [meHue, partnerHue] = blendHues([me, partner]);
  const hues = [meHue, partnerHue] as const;
  const revealResult = stage === 'reveal' ? successResult(stage, request) : null;
  const revealMembers = revealResult === null ? null : blendResultMembers(revealResult, apiBase);

  let scene: React.ReactNode;
  let footer: React.ReactNode;
  if (revealResult !== null && revealMembers !== null) {
    scene = (
      <BlendRevealCover
        anim={anim}
        members={revealMembers}
        hues={blendHues(revealMembers)}
        reducedMotion={reducedMotion}
        testID="blend-overlay-cover"
      />
    );
    footer = (
      <>
        <BlendRevealDetails
          anim={anim}
          result={revealResult}
          pairLabel={pairLabel}
          reducedMotion={reducedMotion}
          testID="blend-overlay-reveal"
        />
        <Animated.View
          style={[
            styles.actions,
            {
              opacity: anim.actions,
              transform: [
                {
                  translateY: anim.actions.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }),
                },
              ],
            },
          ]}
        >
          <ActionButton
            testID="blend-overlay-open"
            icon="playlist-music"
            variant="accent"
            fullWidth
            label={wave2Strings.blend.openBlend}
            onPress={() => onOpenPlaylist(revealResult.playlist.id)}
          />
          <ActionButton
            testID="blend-overlay-done"
            variant="secondary"
            fullWidth
            label={wave2Strings.blend.close}
            onPress={onClose}
          />
        </Animated.View>
      </>
    );
  } else {
    scene = (
      <BlendOrbit
        anim={anim}
        members={[me, partner]}
        hues={hues}
        showStream={stage === 'mixing' && !reducedMotion}
        testID="blend-overlay-orbit"
      />
    );
    if (stage === 'error') {
      if (request.status !== 'error') {
        throw new Error(`Blend overlay shows an error while the request is ${request.status}`);
      }
      footer = (
        <View testID="blend-overlay-failure" style={styles.caption}>
          <AppText
            testID="blend-overlay-error"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            variant="bodyStrong"
            color="danger"
            align="center"
          >
            {wave2Strings.blend.failed}
          </AppText>
          <ErrorDetail testID="blend-overlay-error-detail" detail={request.detail} />
          <View style={styles.actions}>
            <ActionButton
              testID="blend-overlay-retry"
              icon="refresh"
              variant="primary"
              fullWidth
              label={wave2Strings.blend.retry}
              onPress={onRetry}
            />
            <ActionButton
              testID="blend-overlay-error-close"
              variant="secondary"
              fullWidth
              label={wave2Strings.blend.close}
              onPress={onClose}
            />
          </View>
        </View>
      );
    } else {
      // The caption breathes with the glow while mixing and fades out as the avatars merge.
      const captionOpacity = reducedMotion
        ? 1
        : stage === 'collision'
          ? anim.merge.interpolate({ inputRange: [0, 1], outputRange: [0.85, 0] })
          : anim.pulse.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] });
      footer = (
        <Animated.View
          testID={stage === 'mixing' ? 'blend-overlay-mixing' : 'blend-overlay-collision'}
          accessibilityLiveRegion="polite"
          style={[styles.caption, { opacity: captionOpacity }]}
        >
          <AppText variant="title" align="center">
            {wave2Strings.blend.mixingCaption}
          </AppText>
          <AppText variant="callout" color="secondary" align="center" numberOfLines={2}>
            {pairLabel}
          </AppText>
        </Animated.View>
      );
    }
  }

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View
        testID="blend-overlay"
        accessibilityViewIsModal
        accessibilityLabel={wave2Strings.blend.overlayLabel}
        style={styles.root}
      >
        <Animated.View
          pointerEvents="none"
          style={[styles.backdrop, { opacity: anim.backdrop }]}
        />
        <View style={[styles.topBar, { paddingTop: topInset + spacing.xs }]}>
          <IconButton
            testID="blend-overlay-close"
            icon="close"
            variant="tonal"
            accessibilityLabel={wave2Strings.blend.close}
            onPress={onClose}
          />
        </View>
        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: bottomInset + spacing.xl }]}
        >
          <View testID="blend-overlay-canvas" style={styles.canvas}>
            {scene}
            {reducedMotion ? null : (
              <BlendCollisionBurst anim={anim} hues={hues} testID="blend-overlay-burst" />
            )}
          </View>
          {footer}
        </ScrollView>
      </View>
    </Modal>
  );
}

/**
 * Full-screen Taste Blend creation event: mixing orbit while the request
 * runs (at least ~1.8 s), a collision with flash, shockwaves and a burst on
 * success, then the BlendCover reveal with a counting match percent and the
 * shared artists. Failures stop the loops and stay on screen with their
 * detail and a retry. Honours reduced motion with a calm static version.
 * Mount it to start; unmounting stops every animation and timer.
 */
export function BlendCreationOverlay(props: BlendCreationOverlayProps) {
  const { stage, anim, reducedMotion } = useBlendChoreography(props.request.status);
  const insets = useWindowInsets();
  const announcement = blendAnnouncement(stage, props.request, props.partnerName);

  useEffect(() => {
    if (announcement !== null) AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);

  return (
    <BlendCreationOverlayView
      {...props}
      stage={stage}
      anim={anim}
      reducedMotion={reducedMotion}
      topInset={insets.top}
      bottomInset={insets.bottom}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: {
    ...ABSOLUTE_FILL,
    backgroundColor: colors.backdrop,
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: spacing.xs,
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
  },
  canvas: {
    width: BLEND_CANVAS,
    height: BLEND_CANVAS,
  },
  caption: {
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: layout.pagePadding,
    width: '100%',
  },
  actions: {
    width: '100%',
    maxWidth: 360,
    gap: spacing.sm,
    paddingHorizontal: layout.pagePadding,
    marginTop: spacing.md,
  },
});
