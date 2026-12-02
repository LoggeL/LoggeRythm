import { ApiError } from "@/lib/api";

/**
 * The server's own German reason for a refused send/follow (e.g. "Die Playlist
 * ist privat …"), prefixed by what failed; other errors keep their message.
 */
export function socialErrorMessage(cause: unknown, what: string): string {
  if (cause instanceof ApiError) {
    const body = cause.body;
    if (body && typeof body === "object" && "detail" in body && typeof body.detail === "string") {
      return `${what} ${body.detail}`;
    }
    return `${what} ${cause.message}`;
  }
  return `${what} ${cause instanceof Error ? cause.message : String(cause)}`;
}
