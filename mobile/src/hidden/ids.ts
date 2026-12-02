/** Mirrors the server's path constraint (api/app/schemas/hidden.py). */
const HIDDEN_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * The server-accepted id of a track/artist for „Nicht interessiert", or null
 * when it cannot be hidden (no id, an unknown artist "0", a local-only id).
 * Callers use null to leave the action out of the sheet.
 */
export function hideableId(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const id = String(value).trim();
  if (id.length === 0 || id === '0' || !HIDDEN_ID_PATTERN.test(id)) return null;
  return id;
}
