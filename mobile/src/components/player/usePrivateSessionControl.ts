import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { captureSessionGuard } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import {
  musicCacheScope,
  musicQueries,
  musicQueryClient,
  musicRepository,
  queryKeys,
} from '../../data';
import { privateSessionStrings } from '../../localization/privateSessionStrings';
import { setPrivateSessionFromSettings, usePrivateSession } from '../../player/privateSession';

export interface PrivateSessionControl {
  /** False when signed out or the server predates private sessions: the section is hidden. */
  supported: boolean;
  /** Remaining milliseconds while on, `null` when off. */
  remainingMs: number | null;
  busy: boolean;
  error: string | null;
  onToggle: (next: boolean) => void;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Private listening session control for Profil → Privatsphäre and the Now Playing "Privat" pill:
 * refreshes the account settings whenever `visible` turns true (the session may have been toggled
 * on the web player meanwhile) and saves the switch.
 */
export function usePrivateSessionControl(visible: boolean): PrivateSessionControl {
  const { user } = useAuth();
  const scope = user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
  const session = usePrivateSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || scope === null) return undefined;
    let cancelled = false;
    void captureSessionGuard()
      .then(async (isStillCurrent) => {
        const settings = await musicQueryClient.fetchQuery({
          ...musicQueries.playbackSettings(scope),
          staleTime: 0,
        });
        if (cancelled || !isStillCurrent()) return;
        setPrivateSessionFromSettings(settings);
        setError(null);
      })
      .catch((cause: unknown) => {
        console.error('[LoggeRythm] Failed to load the private session state:', cause);
        if (!cancelled) setError(privateSessionStrings.loadFailed(describe(cause)));
      });
    return () => {
      cancelled = true;
    };
  }, [visible, scope]);

  const onToggle = useCallback(
    (next: boolean) => {
      if (busy || scope === null) return;
      setBusy(true);
      setError(null);
      void captureSessionGuard()
        .then(async (isStillCurrent) => {
          const saved = await musicRepository.updatePlaybackSettings({ private_session: next });
          if (!isStillCurrent()) {
            console.error(
              '[LoggeRythm] The private session was saved after the account signed out or changed; not applying it',
            );
            return;
          }
          musicQueryClient.setQueryData(queryKeys.profile.settings(scope), saved);
          setPrivateSessionFromSettings(saved);
          AccessibilityInfo.announceForAccessibility(
            next ? privateSessionStrings.turnedOn : privateSessionStrings.turnedOff,
          );
        })
        .catch((cause: unknown) => {
          console.error('[LoggeRythm] Failed to change the private session:', cause);
          setError(privateSessionStrings.saveFailed(describe(cause)));
        })
        .finally(() => setBusy(false));
    },
    [busy, scope],
  );

  return {
    supported: scope !== null && session.supported,
    remainingMs: session.remainingMs,
    busy,
    error,
    onToggle,
  };
}
