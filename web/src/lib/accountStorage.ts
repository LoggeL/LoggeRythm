/** Legacy device-wide history had no owner. Never assign it to the next login. */
export function accountStorageKey(key: string, userId: string | number): string {
  if ((typeof userId !== "number" && typeof userId !== "string") || !String(userId).trim()) {
    throw new Error(`Lokale Daten "${key}": Konto-ID fehlt.`);
  }
  return `${key}:${userId}`;
}
