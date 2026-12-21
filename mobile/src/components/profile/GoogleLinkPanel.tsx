import React, { useSyncExternalStore } from 'react';
import { openGoogleAuthSession } from '../../auth/authBrowser';
import { useAuth } from '../../auth/AuthContext';
import {
  getGoogleLinkStatus,
  startGoogleLinkFlow,
  subscribeGoogleLinkStatus,
  type GoogleLinkStatus,
} from '../../auth/googleLink';
import { strings } from '../../localization';
import { ActionButton, AppText } from '../ui';
import { useAuthProviderLookup } from '../useAuthProviderLookup';
import { ProfileGroup } from './ProfileGroup';

export interface GoogleLinkSectionProps {
  /** Session origin; the section only appears when it offers Google. */
  apiBase: string;
}

/**
 * Account settings section for Google as a sign-in method. Google is only ever
 * added here, by the signed-in user; afterwards Google signs in to this account.
 */
export function GoogleLinkSection({ apiBase }: GoogleLinkSectionProps) {
  const { user, startGoogleLink, completeGoogleLink } = useAuth();
  const lookup = useAuthProviderLookup(apiBase, 'google', strings.auth.googleLinkProvidersFailed);
  const status = useSyncExternalStore(
    subscribeGoogleLinkStatus,
    getGoogleLinkStatus,
    getGoogleLinkStatus,
  );
  if (user === null) throw new Error('GoogleLinkSection requires an authenticated user');
  if (lookup === null || lookup.kind === 'hidden') return null;
  if (lookup.kind === 'error') {
    return (
      <ProfileGroup testID="profile-google-link" icon="google" title={strings.auth.googleLinkTitle}>
        <AppText testID="google-link-provider-error" variant="callout" color="danger" accessibilityRole="alert">
          {lookup.message}
        </AppText>
      </ProfileGroup>
    );
  }
  return (
    <GoogleLinkPanel
      linked={user.google_linked === true}
      status={status}
      onLink={() =>
        void startGoogleLinkFlow({
          startGoogleLink,
          completeGoogleLink,
          sessionApiBase: () => apiBase,
          openAuthSession: openGoogleAuthSession,
        })}
    />
  );
}

export interface GoogleLinkPanelProps {
  linked: boolean;
  status: GoogleLinkStatus;
  onLink: () => void;
}

function statusLine(status: GoogleLinkStatus): { text: string; tone: 'secondary' | 'success' | 'danger' } | null {
  switch (status.kind) {
    case 'idle':
    case 'starting':
      return null;
    case 'browser':
      return { text: strings.auth.googleLinkWaiting, tone: 'secondary' };
    case 'completing':
      return { text: strings.auth.googleLinkCompleting, tone: 'secondary' };
    case 'linked':
      return { text: strings.auth.googleLinkSucceeded, tone: 'success' };
    case 'error':
      return { text: status.message, tone: 'danger' };
  }
}

export function GoogleLinkPanel({ linked, status, onLink }: GoogleLinkPanelProps) {
  const line = statusLine(status);
  const working = status.kind === 'starting' || status.kind === 'completing';
  return (
    <ProfileGroup
      testID="profile-google-link"
      icon="google"
      title={strings.auth.googleLinkTitle}
      description={linked ? strings.auth.googleLinkedState : strings.auth.googleLinkDescription}
    >
      {line !== null ? (
        <AppText
          testID={line.tone === 'danger' ? 'google-link-error' : 'google-link-status'}
          variant="callout"
          color={line.tone}
          accessibilityRole={line.tone === 'danger' ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
        >
          {line.text}
        </AppText>
      ) : null}
      {linked ? null : (
        <ActionButton
          testID="google-link-start"
          icon="google"
          variant="secondary"
          label={status.kind === 'starting' ? strings.auth.googleLinkStarting : strings.auth.googleLinkAction}
          busy={working}
          disabled={working}
          fullWidth
          onPress={onLink}
        />
      )}
    </ProfileGroup>
  );
}
