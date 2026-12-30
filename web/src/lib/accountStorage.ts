/** Legacy device-wide history had no owner. Never assign it to the next login. */
export function accountStorageKey(key: string, userId: string | number): string {
  if ((typeof userId !== "number" && typeof userId !== "string") || !String(userId).trim()) {
    throw new Error(`Local data "${key}": the account id is missing.`);
  }
  return `${key}:${userId}`;
}
