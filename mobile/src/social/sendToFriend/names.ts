import { sendToFriendStrings } from '../../localization/sendToFriendStrings';
import type { SocialUser } from './api';

/** Display name of another account; nameless accounts read as "Konto #id". */
export function friendName(user: Pick<SocialUser, 'id' | 'display_name'>): string {
  const name = user.display_name?.trim();
  return name !== undefined && name.length > 0
    ? name
    : sendToFriendStrings.send.unnamed(user.id);
}
