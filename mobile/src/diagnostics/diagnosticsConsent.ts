import type { DiagnosticKind, PlaybackSettings } from '../api/types';

/** The account's diagnostics opt-ins in the shape the native outbox takes. */
export interface DiagnosticsConsent {
  transitions: boolean;
  audioPerformance: boolean;
  includeTracks: boolean;
}

export const NO_DIAGNOSTICS_CONSENT: Readonly<DiagnosticsConsent> = Object.freeze({
  transitions: false,
  audioPerformance: false,
  includeTracks: false,
});

/**
 * Consent from the account settings. A server without `privacy` predates client diagnostics and
 * cannot accept uploads, so nothing is consented: that is the true state, not a fallback.
 */
export function diagnosticsConsentFromSettings(settings: PlaybackSettings): DiagnosticsConsent {
  const privacy = settings.privacy;
  if (privacy === undefined) return { ...NO_DIAGNOSTICS_CONSENT };
  return {
    transitions: privacy.diagnostics_transitions,
    audioPerformance: privacy.diagnostics_audio_performance,
    includeTracks: privacy.diagnostics_include_tracks,
  };
}

export function allowsAnyDiagnostics(consent: DiagnosticsConsent): boolean {
  return consent.transitions || consent.audioPerformance;
}

export function allowsDiagnosticKind(consent: DiagnosticsConsent, kind: DiagnosticKind): boolean {
  switch (kind) {
    case 'smart':
    case 'dj':
      return consent.transitions;
    case 'mixer':
    case 'background':
    case 'alarm':
      return consent.audioPerformance;
    default: {
      const unknown: never = kind;
      throw new Error(`Unknown diagnostics kind ${String(unknown)}`);
    }
  }
}
