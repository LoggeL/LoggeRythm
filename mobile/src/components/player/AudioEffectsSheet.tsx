import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AudioQualityTier } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicRepository, queryKeys } from '../../data';
import { useHaptics } from '../../hooks/useHaptics';
import { formatDecimal } from '../../localization/formatDecimal';
import { wave2Strings } from '../../localization/wave2Strings';
import {
  EQUALIZER_PRESET_NAMES,
  getBassBoostState,
  getEqualizerState,
  getLoudnessConfig,
  getSoundRouteState,
  isNativeAudioCraftAvailable,
  LOUDNESS_PRESETS,
  setBassBoost,
  setEqualizerBandLevel,
  setEqualizerEnabled,
  setEqualizerPreset,
  setLoudnessConfig,
  setSoundProfilePerDevice,
  subscribeSoundRouteEvents,
  type BassBoostState,
  type EqualizerPresetName,
  type EqualizerState,
  type LoudnessConfig,
  type LoudnessPreset,
  type SoundRouteState,
} from '../../player/nativeAudioCraft';
import { soundRouteLabel } from '../../player/soundRoute';
import {
  setAudioQualityPreference,
  useAudioQualityPreference,
} from '../../player/qualityPreference';
import { colors, radii, spacing } from '../../theme';
import { InlineNotice } from '../library/InlineNotice';
import { AppText, errorDetail, FilterChip, IconButton, ListSeparator, SwitchRow } from '../ui';

const QUALITY_TIERS: readonly AudioQualityTier[] = ['lossless', 'high', 'saver'] as const;

function formatBandFreq(hz: number): string {
  if (hz >= 1000) {
    const khz = hz / 1000;
    return Number.isInteger(khz) ? `${khz} kHz` : `${formatDecimal(khz, 1)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function formatDb(levelMb: number): string {
  const db = levelMb / 100;
  const sign = db > 0 ? '+' : '';
  return `${sign}${formatDecimal(db, 1)} dB`;
}

/** A level with a full-size minus and plus button around its meter. */
function LevelStepBar({
  testID,
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  testID: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
}) {
  const span = Math.max(1, max - min);
  const ratio = Math.max(0, Math.min(1, (value - min) / span));
  return (
    <View testID={testID} style={styles.stepBarWrap}>
      <IconButton
        testID={`${testID}-minus`}
        icon="minus"
        size="sm"
        variant="tonal"
        accessibilityLabel={wave2Strings.audioEffects.decrease(label)}
        disabled={value <= min}
        onPress={() => onChange(Math.max(min, value - step))}
      />
      <View style={styles.meterTrack}>
        <View style={[styles.meterFill, { width: `${Math.round(ratio * 100)}%` }]} />
      </View>
      <IconButton
        testID={`${testID}-plus`}
        icon="plus"
        size="sm"
        variant="tonal"
        accessibilityLabel={wave2Strings.audioEffects.increase(label)}
        disabled={value >= max}
        onPress={() => onChange(Math.min(max, value + step))}
      />
    </View>
  );
}

/** Which outputs the sound settings below currently apply to. */
function routeScope(state: SoundRouteState): string {
  const copy = wave2Strings.audioEffects;
  const output = soundRouteLabel(state, copy.routeKinds);
  return state.perDevice ? copy.routeAppliesTo(output) : copy.routeSharedAppliesTo(output);
}

interface SheetFailure {
  message: string;
  /** The technical cause, one tap below the message. */
  detail: string;
}

export interface AudioEffectsSheetProps {
  onClose?: () => void;
}

/**
 * Full Native Audio Craft sheet: 5-band Equalizer with presets, Bass Boost,
 * Loudness Normalization (LoudnessEnhancer), and Stream Quality.
 */
export function AudioEffectsSheet({ onClose }: AudioEffectsSheetProps) {
  const haptics = useHaptics();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const scope = user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
  const quality = useAudioQualityPreference();

  const nativeAvailable = isNativeAudioCraftAvailable();
  const [loading, setLoading] = useState(nativeAvailable);
  const [error, setError] = useState<SheetFailure | null>(null);
  const [eqState, setEqState] = useState<EqualizerState | null>(null);
  const [bassState, setBassState] = useState<BassBoostState | null>(null);
  const [loudnessState, setLoudnessState] = useState<LoudnessConfig | null>(null);
  const [routeState, setRouteState] = useState<SoundRouteState | null>(null);

  useEffect(() => {
    if (!nativeAvailable) return undefined;
    let cancelled = false;
    void Promise.all([
      getEqualizerState(),
      getBassBoostState(),
      getLoudnessConfig(),
      getSoundRouteState(),
    ])
      .then(([eq, bass, loudness, route]) => {
        if (cancelled) return;
        setEqState(eq);
        setBassState(bass);
        setLoudnessState(loudness);
        setRouteState(route);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError({ message: wave2Strings.audioEffects.loadFailed, detail: errorDetail(cause) });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [nativeAvailable]);

  // The output route can switch while the sheet is open; with per-device profiles the native
  // side then switched the equalizer and bass boost too, so re-read them.
  useEffect(() => {
    if (!nativeAvailable) return undefined;
    let active = true;
    const unsubscribe = subscribeSoundRouteEvents((route) => {
      if (!active) return;
      setRouteState(route);
      void Promise.all([getEqualizerState(), getBassBoostState()])
        .then(([eq, bass]) => {
          if (!active) return;
          setEqState(eq);
          setBassState(bass);
        })
        .catch((cause: unknown) => {
          if (!active) return;
          setError({ message: wave2Strings.audioEffects.loadFailed, detail: errorDetail(cause) });
        });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [nativeAvailable]);

  const qualityMutation = useMutation({
    mutationFn: (tier: AudioQualityTier) =>
      musicRepository.updatePlaybackSettings({ preferred_quality: tier }),
    onSuccess: (updated, tier) => {
      setAudioQualityPreference(updated.preferred_quality ?? tier);
      if (scope !== null) {
        queryClient.setQueryData(queryKeys.profile.settings(scope), updated);
      }
      setError(null);
    },
    onError: (cause: unknown) => {
      setError({ message: wave2Strings.audioEffects.updateFailed, detail: errorDetail(cause) });
    },
  });

  const runUpdate = async <T,>(action: () => Promise<T>, apply: (result: T) => void) => {
    setError(null);
    try {
      const next = await action();
      apply(next);
      // a successful sound change rewrites the remembered profiles natively, which clears a
      // previous profile error
      if (routeState?.error != null) setRouteState(await getSoundRouteState());
    } catch (cause: unknown) {
      setError({ message: wave2Strings.audioEffects.updateFailed, detail: errorDetail(cause) });
    }
  };

  return (
    <ScrollView
      testID="audio-effects-sheet"
      style={styles.scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <AppText accessibilityRole="header" variant="section" style={styles.headerTitle}>
          {wave2Strings.audioEffects.title}
        </AppText>
        {onClose !== undefined ? (
          <IconButton
            testID="audio-effects-close"
            icon="close"
            variant="tonal"
            accessibilityLabel={wave2Strings.audioEffects.closeButton}
            onPress={onClose}
          />
        ) : null}
      </View>

      {error !== null ? (
        <InlineNotice
          testID="audio-effects-error"
          tone="danger"
          live="assertive"
          message={error.message}
          detail={error.detail}
        />
      ) : null}

      {/* Stream Quality */}
      <View style={styles.section}>
        <AppText variant="overline" color="secondary">
          {wave2Strings.audioEffects.qualityTitle}
        </AppText>
        <AppText variant="caption" color="muted">
          {wave2Strings.audioEffects.qualitySubtitle}
        </AppText>
        <View style={styles.chipRow}>
          {QUALITY_TIERS.map((tier) => (
            <FilterChip
              key={tier}
              testID={`audio-quality-${tier}`}
              label={wave2Strings.audioEffects.qualityOptions[tier].label}
              selected={quality === tier}
              disabled={qualityMutation.isPending}
              onPress={() => {
                haptics.trigger('tap');
                qualityMutation.mutate(tier);
              }}
            />
          ))}
        </View>
        <AppText variant="caption" color="secondary">
          {wave2Strings.audioEffects.qualityOptions[quality].hint}
        </AppText>
      </View>

      <ListSeparator />

      {!nativeAvailable ? (
        <AppText testID="audio-effects-unavailable" variant="callout" color="secondary">
          {wave2Strings.audioEffects.nativeUnavailable}
        </AppText>
      ) : loading ? (
        <View testID="audio-effects-loading" style={styles.loadingRow}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : (
        <>
          {/* Sound profile scope: one for all outputs, or remembered per output route */}
          {routeState !== null ? (
            <View testID="audio-sound-route" style={styles.section}>
              <SwitchRow
                testID="audio-sound-route-shared-toggle"
                label={wave2Strings.audioEffects.sameForAllDevices}
                accessibilityHint={routeScope(routeState)}
                value={!routeState.perDevice}
                onValueChange={(sameForAll) => {
                  haptics.trigger('tap');
                  void runUpdate(() => setSoundProfilePerDevice(!sameForAll), setRouteState);
                }}
              >
                <AppText testID="audio-sound-route-label" variant="callout" color="secondary">
                  {routeScope(routeState)}
                </AppText>
              </SwitchRow>
              {routeState.error !== null ? (
                <InlineNotice
                  testID="audio-sound-route-error"
                  tone="danger"
                  message={wave2Strings.audioEffects.routeFailed}
                  detail={routeState.error}
                />
              ) : null}
            </View>
          ) : null}

          {/* 5-Band Equalizer */}
          <View style={styles.section}>
            <SwitchRow
              testID="audio-eq-toggle"
              label={wave2Strings.audioEffects.eqTitle}
              hint={
                eqState !== null && !eqState.supported
                  ? wave2Strings.audioEffects.eqUnsupported
                  : undefined
              }
              value={eqState?.enabled === true}
              disabled={eqState === null || !eqState.supported}
              onValueChange={(next) => {
                haptics.trigger('tap');
                void runUpdate(() => setEqualizerEnabled(next), setEqState);
              }}
            />

            {eqState !== null && eqState.supported ? (
              <>
                <View style={styles.chipRow}>
                  {EQUALIZER_PRESET_NAMES.map((preset: EqualizerPresetName) => (
                    <FilterChip
                      key={preset}
                      testID={`audio-eq-preset-${preset}`}
                      label={wave2Strings.audioEffects.presets[preset]}
                      selected={eqState.preset === preset}
                      onPress={() => {
                        haptics.trigger('tap');
                        void runUpdate(() => setEqualizerPreset(preset), setEqState);
                      }}
                    />
                  ))}
                </View>

                <View>
                  {eqState.bands.map((band) => (
                    <View key={band.index} style={styles.bandRow}>
                      <AppText variant="caption" color="secondary" style={styles.bandFreq}>
                        {formatBandFreq(band.centerFreqHz)}
                      </AppText>
                      <LevelStepBar
                        testID={`audio-eq-band-${band.index}`}
                        label={formatBandFreq(band.centerFreqHz)}
                        min={eqState.minBandLevelMb}
                        max={eqState.maxBandLevelMb}
                        step={100}
                        value={band.levelMb}
                        onChange={(value) => {
                          haptics.trigger('drag');
                          void runUpdate(
                            () => setEqualizerBandLevel(band.index, value),
                            setEqState,
                          );
                        }}
                      />
                      <AppText variant="caption" color="primary" style={styles.bandDb}>
                        {formatDb(band.levelMb)}
                      </AppText>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
          </View>

          <ListSeparator />

          {/* Bass Boost */}
          <View style={styles.section}>
            <SwitchRow
              testID="audio-bass-toggle"
              label={wave2Strings.audioEffects.bassBoostTitle}
              hint={wave2Strings.audioEffects.bassBoostStrength(
                Math.round(((bassState?.strength ?? 0) / 1000) * 100),
              )}
              value={bassState?.enabled === true}
              disabled={bassState === null || !bassState.supported}
              onValueChange={(next) => {
                haptics.trigger('tap');
                void runUpdate(
                  () => setBassBoost(next, bassState?.strength ?? 400),
                  setBassState,
                );
              }}
            />
            {bassState !== null && bassState.supported ? (
              <LevelStepBar
                testID="audio-bass-slider"
                label={wave2Strings.audioEffects.bassBoostTitle}
                min={0}
                max={1000}
                step={100}
                value={bassState.strength}
                onChange={(value) => {
                  haptics.trigger('drag');
                  void runUpdate(
                    () => setBassBoost(value > 0 ? true : bassState.enabled, value),
                    setBassState,
                  );
                }}
              />
            ) : null}
          </View>

          <ListSeparator />

          {/* Loudness Normalization */}
          <View style={styles.section}>
            <SwitchRow
              testID="audio-loudness-toggle"
              label={wave2Strings.audioEffects.loudnessTitle}
              value={loudnessState?.enabled === true}
              disabled={loudnessState === null}
              onValueChange={(next) => {
                haptics.trigger('tap');
                void runUpdate(
                  () => setLoudnessConfig(next, loudnessState?.preset ?? 'normal'),
                  setLoudnessState,
                );
              }}
            />
            {loudnessState !== null ? (
              <View style={styles.chipRow}>
                {LOUDNESS_PRESETS.map((preset: LoudnessPreset) => (
                  <FilterChip
                    key={preset}
                    testID={`audio-loudness-${preset}`}
                    label={wave2Strings.audioEffects.loudnessPresets[preset]}
                    selected={loudnessState.preset === preset}
                    onPress={() => {
                      haptics.trigger('tap');
                      void runUpdate(
                        () => setLoudnessConfig(true, preset),
                        setLoudnessState,
                      );
                    }}
                  />
                ))}
              </View>
            ) : null}
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    maxHeight: 560,
  },
  content: {
    gap: spacing.md,
    // Together with the sheet's own padding: the distance other sheets keep.
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  headerTitle: {
    flex: 1,
  },
  section: {
    gap: spacing.sm,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  bandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  bandFreq: {
    width: 56,
  },
  bandDb: {
    width: 60,
    textAlign: 'right',
  },
  stepBarWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  meterTrack: {
    flex: 1,
    height: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.fillStrong,
    overflow: 'hidden',
  },
  meterFill: {
    height: '100%',
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  loadingRow: {
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
});
