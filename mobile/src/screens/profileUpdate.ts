import type { MeUpdateRequest } from '../api/endpoints';
import type { User } from '../api/types';

export interface ProfileUpdateOperations {
  updateMe: (patch: MeUpdateRequest) => Promise<User>;
  refreshUser: () => Promise<User>;
  invalidatePublicProfile: (userId: number) => Promise<unknown>;
}

/**
 * Persist an account edit while the user stays signed in. A new password ends every session on the
 * server; its answer carries a new cookie for this app, which `updateMe` has taken over before it
 * resolves (name and email changes keep the current one). The refresh then proves that session and
 * rejects any identity drift instead of silently moving account-scoped state.
 */
export async function persistProfileUpdate(
  patch: MeUpdateRequest,
  expectedUserId: number,
  operations: ProfileUpdateOperations,
): Promise<User> {
  const updated = await operations.updateMe(patch);
  if (updated.id !== expectedUserId) {
    throw new Error('Profile update returned a different account identity');
  }

  const refreshed = await operations.refreshUser();
  if (refreshed.id !== expectedUserId) {
    throw new Error('Profile refresh returned a different account identity');
  }

  await operations.invalidatePublicProfile(expectedUserId);
  return refreshed;
}
