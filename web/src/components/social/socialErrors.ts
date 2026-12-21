import { userMessage } from "@/lib/userMessage";

/**
 * The server's own German reason for a refused send/follow (e.g. "Die Playlist
 * ist privat …"), prefixed by what failed; other errors keep their message.
 */
export function socialErrorMessage(cause: unknown, what: string): string {
  return `${what} ${userMessage(cause)}`;
}
