import { NativeModules, Platform } from 'react-native';
import { ApiError } from '../api/error';
import { presentError } from './presentationError';
import { strings } from '../localization';

/** Credential Manager bridge (modules/loggerythm-passkeys). */
export interface NativePasskeysPort {
  /** Takes PublicKeyCredentialCreationOptionsJSON, resolves the registration response JSON. */
  createPasskey(requestJson: string): Promise<string>;
  /** Takes PublicKeyCredentialRequestOptionsJSON, resolves the authentication response JSON. */
  getPasskey(requestJson: string): Promise<string>;
}

export function nativePasskeys(): NativePasskeysPort {
  if (Platform.OS !== 'android') {
    throw new Error('LoggeRythm passkeys are available on Android only');
  }
  const module = NativeModules.LoggeRythmPasskeys as NativePasskeysPort | undefined;
  if (module === undefined || module === null) {
    throw new Error('LoggeRythm passkeys native module is not linked');
  }
  return module;
}

/** Codes the native module rejects with (LoggeRythmPasskeysModule.kt). */
export type NativePasskeyErrorCode =
  | 'passkey-cancelled'
  | 'passkey-none'
  | 'passkey-unsupported'
  | 'passkey-rp-rejected'
  | 'passkey-exists'
  | 'passkey-not-allowed'
  | 'passkey-busy'
  | 'passkey-no-activity'
  | 'passkey-unexpected-response'
  | 'passkey-failed';

export class PasskeyResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasskeyResponseError';
  }
}

function nativeCode(cause: unknown): string | null {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) return null;
  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('passkey-') ? code : null;
}

/** The user dismissed the system sheet: show a calm notice, not a failure. */
export function isPasskeyCancellation(cause: unknown): boolean {
  return nativeCode(cause) === 'passkey-cancelled';
}

const NATIVE_MESSAGES: Record<NativePasskeyErrorCode, () => string> = {
  'passkey-cancelled': () => strings.auth.passkeyCancelled,
  'passkey-none': () => strings.auth.passkeyNone,
  'passkey-unsupported': () => strings.auth.passkeyUnsupported,
  'passkey-rp-rejected': () => strings.auth.passkeyRpRejected,
  'passkey-exists': () => strings.auth.passkeyExists,
  'passkey-not-allowed': () => strings.auth.passkeyNotAllowed,
  'passkey-busy': () => strings.auth.passkeyBusy,
  'passkey-no-activity': () => strings.auth.passkeyNoActivity,
  'passkey-unexpected-response': () => strings.auth.passkeyInvalidResponse,
  'passkey-failed': () => '',
};

/**
 * Localized message for a passkey ceremony failure. Known Credential Manager
 * outcomes get their own cause; everything else keeps the app's rule of not
 * interpolating raw diagnostics, so it is logged with full detail instead.
 */
export function passkeyErrorMessage(
  cause: unknown,
  fallbackMessage: string,
  { signingIn = false }: { signingIn?: boolean } = {},
): string {
  const code = nativeCode(cause);
  if (code !== null && code in NATIVE_MESSAGES) {
    const message = NATIVE_MESSAGES[code as NativePasskeyErrorCode]();
    if (message) return message;
  }
  if (cause instanceof PasskeyResponseError) return strings.auth.passkeyInvalidResponse;
  // /passkeys/login/verify answers 404 only for a passkey no account has; a
  // 401 is a failed check of a known passkey and keeps the server's cause.
  if (signingIn && cause instanceof ApiError && cause.status === 404) {
    return strings.auth.passkeyUnknown;
  }
  const presented = presentError(cause, fallbackMessage);
  if (presented.kind === 'generic' && !(cause instanceof ApiError)) {
    console.error('Passkey ceremony failed', cause);
  }
  return presented.message;
}

function parseCredential(json: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (cause) {
    throw new PasskeyResponseError(
      `${label} is not JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PasskeyResponseError(`${label} must be a JSON object`);
  }
  const credential = parsed as Record<string, unknown>;
  if (typeof credential.id !== 'string' || credential.id.length === 0) {
    throw new PasskeyResponseError(`${label} has no credential id`);
  }
  if (typeof credential.response !== 'object' || credential.response === null) {
    throw new PasskeyResponseError(`${label} has no response object`);
  }
  return credential;
}

export async function createPasskeyCredential(
  options: Record<string, unknown>,
  port: NativePasskeysPort = nativePasskeys(),
): Promise<Record<string, unknown>> {
  return parseCredential(
    await port.createPasskey(JSON.stringify(options)),
    'Passkey registration response',
  );
}

export async function getPasskeyCredential(
  options: Record<string, unknown>,
  port: NativePasskeysPort = nativePasskeys(),
): Promise<Record<string, unknown>> {
  return parseCredential(
    await port.getPasskey(JSON.stringify(options)),
    'Passkey authentication response',
  );
}

/** Label for a new passkey, e.g. "LoggeRythm-App auf Pixel 7"; the user can rename it. */
export function defaultPasskeyName(): string {
  const constants = (Platform as { constants?: { Model?: unknown } }).constants;
  const model = constants?.Model;
  if (typeof model !== 'string' || model.trim().length === 0) {
    throw new Error(`Platform.constants.Model must be a non-empty string, got ${String(model)}`);
  }
  return strings.auth.passkeyDefaultName(model.trim()).slice(0, 80);
}
