import {
  currentSessionCredential,
  onSessionCredentialReplaced,
  type SessionCredential,
} from '../api/client';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../diagnostics/backgroundFailure';
import { strings } from '../localization';
import { reportPlayerError, UserFacingPlayerError } from './errors';
import Player, { type PlayerSessionBinding } from './player';

/**
 * The native queue, the car library and the encrypted player state each hold the session cookie.
 * Hands them the current one now and again whenever the server replaces it. The first hand-over
 * also repairs a state saved with the previous cookie, when the app ended right after a password
 * change; native code does nothing when it already has this one.
 *
 * A failure is shown and recorded, but neither stops the player from starting nor signs anyone out.
 */
export function keepPlayerSessionCredentialCurrent(
  binding: Readonly<PlayerSessionBinding>,
): { stop: () => void; firstHandOver: Promise<void> } {
  let stopped = false;
  const handOver = async (
    read: () => SessionCredential | null | Promise<SessionCredential | null>,
  ): Promise<void> => {
    try {
      const credential = await read();
      if (credential === null || stopped) return;
      await Player.rotateSessionCookie({
        accountScope: binding.accountScope,
        origin: credential.origin,
        headers: credential.headers,
      });
    } catch (error) {
      // The account left while the call was running: its player state is erased anyway.
      if (stopped) return;
      reportBackgroundFailure(
        BACKGROUND_FAILURE_CODES.playerSessionCredential,
        'Player takes over the session cookie',
        error,
      );
      reportPlayerError(
        strings.player.sessionRenewalFailedTitle,
        new UserFacingPlayerError(strings.player.sessionRenewalFailedMessage, { cause: error }),
      );
    }
  };
  const unsubscribe = onSessionCredentialReplaced((credential) => void handOver(() => credential));
  return {
    stop: () => {
      stopped = true;
      unsubscribe();
    },
    firstHandOver: handOver(currentSessionCredential),
  };
}
