import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Switch } from 'react-native';
import { wave2Strings } from '../../localization/wave2Strings';
import {
  getAutoResumeOnHeadphones,
  isAutoResumeOnHeadphonesAvailable,
  setAutoResumeOnHeadphones,
} from '../../player/nativeAudioCraft';
import { colors } from '../../theme';
import { AppText } from '../ui';
import { ProfileGroup } from './ProfileGroup';

/**
 * - `unavailable`: the native build lacks the methods; the row stays visible with an error.
 * - `loading`: the stored value is being read.
 * - `ready`: `enabled` is the stored device-local value.
 */
export type AutoResumeHeadphonesState =
  | { kind: 'unavailable' }
  | { kind: 'loading' }
  | { kind: 'ready'; enabled: boolean };

export interface AutoResumeHeadphonesPanelViewProps {
  state: AutoResumeHeadphonesState;
  busy: boolean;
  error: string | null;
  onChange(enabled: boolean): void;
}

/**
 * "Weiterspielen, wenn Kopfhörer verbunden werden" (device-local, default off). The resume runs
 * in the native playback service and only while it is still alive; the scope hint says so.
 */
export function AutoResumeHeadphonesPanelView({ state, busy, error, onChange }: AutoResumeHeadphonesPanelViewProps) {
  const copy = wave2Strings.autoResumeHeadphones;
  const enabled = state.kind === 'ready' && state.enabled;
  const disabled = state.kind !== 'ready' || busy;
  const message = state.kind === 'unavailable' ? copy.nativeUnavailable : error;
  return (
    <ProfileGroup
      testID="profile-auto-resume"
      icon="headphones"
      title={copy.title}
      description={copy.subtitle}
      trailing={
        <Switch
          testID="profile-auto-resume-switch"
          accessibilityLabel={copy.toggle}
          accessibilityState={{ disabled, busy, checked: enabled }}
          disabled={disabled}
          value={enabled}
          onValueChange={onChange}
          trackColor={{ false: colors.border, true: colors.accentSolid }}
          thumbColor={enabled ? colors.accentSoft : colors.textSecondary}
        />
      }
    >
      <AppText testID="profile-auto-resume-scope" variant="caption" color="secondary">
        {copy.scopeHint}
      </AppText>
      {message !== null ? (
        <AppText
          testID={state.kind === 'unavailable' ? 'profile-auto-resume-unavailable' : 'profile-auto-resume-error'}
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          {message}
        </AppText>
      ) : null}
    </ProfileGroup>
  );
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export default function AutoResumeHeadphonesPanel() {
  const available = isAutoResumeOnHeadphonesAvailable();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);

  useEffect(() => {
    if (!available) return undefined;
    let active = true;
    getAutoResumeOnHeadphones().then(
      (value) => {
        if (active) setEnabled(value);
      },
      (cause: unknown) => {
        console.error('[LoggeRythm] Reading the auto-resume-on-headphones setting failed:', cause);
        if (active) setError(wave2Strings.autoResumeHeadphones.loadFailed(describe(cause)));
      },
    );
    return () => {
      active = false;
    };
  }, [available]);

  const change = async (next: boolean) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      setEnabled(await setAutoResumeOnHeadphones(next));
      AccessibilityInfo.announceForAccessibility(
        next ? wave2Strings.autoResumeHeadphones.enabled : wave2Strings.autoResumeHeadphones.disabled,
      );
    } catch (cause) {
      console.error('[LoggeRythm] Saving the auto-resume-on-headphones setting failed:', cause);
      setError(wave2Strings.autoResumeHeadphones.saveFailed(describe(cause)));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const state: AutoResumeHeadphonesState = !available
    ? { kind: 'unavailable' }
    : enabled === null
      ? { kind: 'loading' }
      : { kind: 'ready', enabled };

  return (
    <AutoResumeHeadphonesPanelView
      state={state}
      busy={busy}
      error={error}
      onChange={(next) => void change(next)}
    />
  );
}
