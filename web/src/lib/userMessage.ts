/**
 * What went wrong, worded for the interface. API errors carry a `userMessage`
 * without the request path; their `message` keeps the path for logs and
 * diagnostics. Every other error is shown as it is.
 */
export function userMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return "userMessage" in error && typeof error.userMessage === "string" ? error.userMessage : error.message;
}
