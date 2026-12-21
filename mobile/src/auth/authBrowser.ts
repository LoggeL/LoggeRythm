import { Linking, NativeModules, Platform } from 'react-native';
import { validateGoogleAuthUrl } from './googleOAuth';

export const GOOGLE_OAUTH_REDIRECT_SCHEME = 'loggerythm';

export type AuthBrowserOutcome =
  | { type: 'success'; url: string }
  | { type: 'cancel' }
  | { type: 'opened-custom-tab' }
  | { type: 'opened-external' };

/** First-party Android Auth Tab / Custom Tab bridge (modules/loggerythm-auth-browser). */
export interface NativeAuthBrowserPort {
  openAuthSession(authUrl: string, redirectScheme: string): Promise<unknown>;
}

export function nativeAuthBrowser(): NativeAuthBrowserPort {
  if (Platform.OS !== 'android') {
    throw new Error('LoggeRythm auth browser is available on Android only');
  }
  const module = NativeModules.LoggeRythmAuthBrowser as NativeAuthBrowserPort | undefined;
  if (module === undefined || module === null) {
    throw new Error('LoggeRythm auth browser native module is not linked');
  }
  return module;
}

function decodeOutcome(raw: unknown): AuthBrowserOutcome {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Auth browser returned an invalid outcome');
  }
  const candidate = raw as { type?: unknown; url?: unknown };
  switch (candidate.type) {
    case 'success':
      if (typeof candidate.url !== 'string' || candidate.url.trim().length === 0) {
        throw new Error('Auth browser succeeded without a callback URL');
      }
      return { type: 'success', url: candidate.url };
    case 'cancel':
      return { type: 'cancel' };
    case 'opened-custom-tab':
      return { type: 'opened-custom-tab' };
    case 'opened-external':
      return { type: 'opened-external' };
    default:
      throw new Error(`Auth browser returned an unknown outcome ${JSON.stringify(candidate.type)}`);
  }
}

/**
 * Open Google OAuth in the best in-app browser session available on this device.
 *
 * On Android this uses Chrome Auth Tab when supported (closing automatically and
 * resolving `{ type: 'success', url }`), an in-task Custom Tab otherwise, or the
 * system browser if no Custom Tabs provider is installed. Never silently degrades
 * past a missing native bridge.
 */
export async function openGoogleAuthSession(
  rawAuthUrl: string,
  port?: NativeAuthBrowserPort,
): Promise<AuthBrowserOutcome> {
  const authUrl = validateGoogleAuthUrl(rawAuthUrl);
  if (Platform.OS === 'android') {
    const bridge = port ?? nativeAuthBrowser();
    return decodeOutcome(await bridge.openAuthSession(authUrl, GOOGLE_OAUTH_REDIRECT_SCHEME));
  }
  await Linking.openURL(authUrl);
  return { type: 'opened-external' };
}
