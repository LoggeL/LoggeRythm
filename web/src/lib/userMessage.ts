import { serverText } from "./serverStrings";
import { userMessageStrings as s } from "./userMessageStrings";

/** Display a concise cause. Keep the original error and response body for diagnostics. */
export function userMessage(error: unknown): string {
  const detail = error instanceof Error
    ? ("userMessage" in error && typeof error.userMessage === "string" ? error.userMessage : error.message)
    : String(error);
  if (/timed? out|read timeout|connecttimeout|zeitüberschreitung nach \d+/i.test(detail)) {
    return /deezer/i.test(detail) ? s.deezerTimeout : s.serverTimeout;
  }
  if (/https?connectionpool|newconnectionerror|max retries exceeded|nameresolutionerror|[a-z]+error: .*api\.deezer\.com/i.test(detail)) {
    return /deezer/i.test(detail) ? s.deezerUnreachable : s.musicServiceUnreachable;
  }
  if (/failed to fetch|networkerror when attempting to fetch|^netzwerkfehler \(|^load failed$/i.test(detail)) {
    return s.noConnection;
  }
  if (/^HTTP 5\d\d .*HTML-Fehlerseite|^<!doctype html|^<html/i.test(detail)) {
    return s.serverUnreachable;
  }
  if (/Traceback \(most recent call last\)|^(\{"detail":\[|\{"error_type":)/.test(detail)) {
    return s.serverFailed;
  }
  return serverText(detail);
}
