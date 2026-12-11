import type { QueryClient } from "@tanstack/react-query";
import type { PlaybackSettings, User } from "@/types";

export function privateSessionMutationKey(owner: string) {
  return ["private-session", owner] as const;
}

/** A late settings PATCH must never replace a new listener's privacy flag. */
export function playbackSettingsWriter(client: QueryClient) {
  const owner = client.getQueryData<User | null>(["me"]);
  return (settings: PlaybackSettings): boolean => {
    const active = client.getQueryData<User | null>(["me"]);
    if (!owner?.is_approved || !active?.is_approved || active.id !== owner.id) return false;
    const queryKey = ["playback-settings"];
    // An older GET started before the toggle must not overwrite this response.
    void client.cancelQueries({ queryKey, exact: true });
    client.setQueryData(queryKey, settings);
    return true;
  };
}
