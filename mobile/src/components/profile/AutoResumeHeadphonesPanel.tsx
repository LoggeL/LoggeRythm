import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { wave2Strings } from '../../localization/wave2Strings';
import {
  getAutoResumeOnHeadphones,
  isAutoResumeOnHeadphonesAvailable,
  setAutoResumeOnHeadphones,
} from '../../player/nativeAudioCraft';
import { AppText } from '../ui';
import { ProfileGroup } from './ProfileGroup';
import { type Failure, failure } from '../ui/failure';
import { InlineNotice } from '../library/InlineNotice';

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
  error: Failure | null;
  onChange(enabled: boolean): void;
}

/**
 * "Weiterspielen, wenn Kopfhörer verbunden werden" (device-local, default off). The resume runs
 * in the native playback service and only while it is still alive; the scope hint says so.
 */
export function AutoResumeHeadphonesPanelView({ state, busy, error, onChange }: AutoResumeHeadphonesPanelViewProps) {
  const copy = wave2Strings.autoResumeHeadphones;
  const enabled = state.kind === 'ready' && state.enabled;
  const problem: Failure | null = state.kind === 'unavailable' ? { message: copy.nativeUnavailable } : error;
  return (
    <ProfileGroup
      testID="profile-auto-resume"
      icon="headphones"
      title={copy.title}
      description={copy.subtitle}
      toggle={{
        testID: 'profile-auto-resume-switch',
        accessibilityLabel: copy.toggle,
        value: enabled,
        disabled: state.kind !== 'ready',
        busy,
        onValueChange: onChange,
      }}
    >
      <AppText testID="profile-auto-resume-scope" variant="caption" color="secondary">
        {copy.scopeHint}
      </AppText>
      {problem !== null ? (
        <InlineNotice
          testID={state.kind === 'unavailable' ? 'profile-auto-resume-unavailable' : 'profile-auto-resume-error'}
          tone="danger"
          live="assertive"
          message={problem.message}
          detail={problem.detail}
        />
      ) : null}
    </ProfileGroup>
  );
}

export default function AutoResumeHeadphonesPanel() {
  const available = isAutoResumeOnHeadphonesAvailable();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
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
        if (active) setError(failure(wave2Strings.autoResumeHeadphones.loadFailed, cause));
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
      setError(failure(wave2Strings.autoResumeHeadphones.saveFailed, cause));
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
