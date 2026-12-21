import React, { useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import type { Track } from '../../api/types';
import { trackArtistLabel } from '../../api/trackArtists';
import { wave2Strings } from '../../localization/wave2Strings';
import { useAudioQualityPreference } from '../../player/qualityPreference';
import { colors, layout, spacing } from '../../theme';
import { AppText, BottomSheet, IconButton } from '../ui';
import { AudioEffectsSheet } from './AudioEffectsSheet';
import { MemoNowPlayingArtwork, MemoNowPlayingBackdrop } from './NowPlayingArtwork';
import { PlayerPill } from './PlayerPill';
import { VisualizerStage } from './VisualizerStage';

/**
 * Isolated Audio Craft (EQ/Bass/Loudness/Quality) trigger for
 * NowPlayingToolsBar, keeping NowPlayingToolsBar's own state hooks minimal.
 */
export function NowPlayingAudioTools() {
  const [audioSheetOpen, setAudioSheetOpen] = useState(false);
  const quality = useAudioQualityPreference();

  return (
    <>
      <PlayerPill
        testID="now-playing-audio-effects"
        icon="tune-vertical"
        label={wave2Strings.audioEffects.qualityBadges[quality]}
        accessibilityLabel={wave2Strings.audioEffects.title}
        onPress={() => setAudioSheetOpen(true)}
      />

      <BottomSheet
        visible={audioSheetOpen}
        onClose={() => setAudioSheetOpen(false)}
        closeLabel={wave2Strings.audioEffects.closeButton}
        testID="now-playing-audio-effects-sheet"
      >
        <AudioEffectsSheet onClose={() => setAudioSheetOpen(false)} />
      </BottomSheet>
    </>
  );
}

export interface NowPlayingVisualizerModalProps {
  track: Track;
  visible: boolean;
  onClose: () => void;
}

/** Full-screen Live Visualizer, opened from the Now Playing ⋯ sheet. */
export function NowPlayingVisualizerModal({ track, visible, onClose }: NowPlayingVisualizerModalProps) {
  return (
    <Modal
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View testID="now-playing-visualizer-modal" style={styles.visualizerModal}>
        <MemoNowPlayingBackdrop coverUri={track.cover} testID="visualizer-backdrop" />
        <View style={styles.visualizerHeader}>
          <AppText variant="overline" color="accent">
            {wave2Strings.visualizer.title}
          </AppText>
          <IconButton
            testID="now-playing-visualizer-close"
            icon="close"
            variant="tonal"
            focusable
            accessibilityLabel={wave2Strings.visualizer.closeButton}
            onPress={onClose}
          />
        </View>
        <View style={styles.visualizerCenter}>
          <MemoNowPlayingArtwork
            coverUri={track.cover}
            style={styles.visualizerArt}
            testID="visualizer-artwork"
          />
          <View style={styles.visualizerMeta}>
            <AppText variant="title" align="center" numberOfLines={2}>
              {track.title}
            </AppText>
            <AppText variant="callout" color="secondary" align="center" numberOfLines={1}>
              {trackArtistLabel(track)}
            </AppText>
          </View>
        </View>
        <VisualizerStage active={visible} maxBarHeight={160} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  visualizerModal: {
    flex: 1,
    backgroundColor: colors.background,
    paddingHorizontal: layout.pagePadding,
    paddingVertical: spacing.xl,
    justifyContent: 'space-between',
    gap: spacing.lg,
  },
  visualizerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.md,
  },
  visualizerCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  visualizerArt: {
    width: 220,
    height: 220,
  },
  visualizerMeta: {
    gap: spacing.xxs,
    maxWidth: 320,
  },
});
