/** The technical cause of a failure: what an error object says about itself. */
export function errorDetail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** A failure as the listener meets it: plain words first, the technical cause on demand. */
export interface Failure {
  /** Already localized, user-facing copy. */
  message: string;
  /** The technical cause; absent when the message already names it. */
  detail?: string;
}

/** Pairs localized copy with the cause it came from, so that neither gets lost. */
export function failure(message: string, cause: unknown): Failure {
  return { message, detail: errorDetail(cause) };
}
