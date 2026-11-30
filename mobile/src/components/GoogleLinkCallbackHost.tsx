import { useEffect } from 'react';
import { Linking } from 'react-native';
import { useAuth } from '../auth/AuthContext';
import { handleGoogleLinkCallback, resetGoogleLinkStatus } from '../auth/googleLink';
import { isGoogleCallbackHandled } from '../auth/googleOAuth';
import { getCurrentApiBase } from '../config';
import { rootNavigation } from '../navigation/rootNavigation';

/** Bring the account settings (where the link result is shown) to the front. */
export function revealAccountSettings(): () => void {
  const show = () => {
    if (rootNavigation.getCurrentRoute()?.name === 'AccountAppSettings') return;
    rootNavigation.navigate('AccountAppSettings');
  };
  if (rootNavigation.isReady()) {
    show();
    return () => undefined;
  }
  // Cold start from the callback link: the navigator is still mounting.
  const unsubscribe = rootNavigation.addListener('ready', () => {
    unsubscribe();
    show();
  });
  return unsubscribe;
}

/**
 * Mounted for the whole signed-in app (not inside one screen), so a Google
 * link callback is handled even when Android restarted the app while the
 * browser was open. Sign-in callbacks are left alone: they only matter to the
 * sign-in screen, which is not mounted while signed in.
 */
export default function GoogleLinkCallbackHost() {
  const { completeGoogleLink } = useAuth();

  useEffect(() => {
    let active = true;
    let cancelReveal: (() => void) | null = null;
    const deps = { completeGoogleLink, sessionApiBase: getCurrentApiBase };
    const apply = (url: string | null) => {
      if (!active || url === null) return;
      void handleGoogleLinkCallback(url, deps).then((outcome) => {
        if (!active || outcome !== 'handled') return;
        cancelReveal?.();
        cancelReveal = revealAccountSettings();
      });
    };
    void Linking.getInitialURL().then((url) => {
      // A launch callback an earlier mount already handled is history.
      if (url !== null && isGoogleCallbackHandled(url)) return;
      apply(url);
    }, (cause: unknown) => {
      console.error('[LoggeRythm] could not read the launch link for Google linking', cause);
    });
    const subscription = Linking.addEventListener('url', ({ url }) => apply(url));
    return () => {
      active = false;
      subscription.remove();
      cancelReveal?.();
    };
  }, [completeGoogleLink]);

  // Leaving the signed-in app ends any shown link result with the account.
  useEffect(() => resetGoogleLinkStatus, []);

  return null;
}
