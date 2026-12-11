import type { Playlist, PlaylistDuplicatesResponse } from "@/types";

/** Join the server's chosen occurrences to the original, unfiltered playlist. */
export function duplicatePreview(playlist: Playlist, response: PlaylistDuplicatesResponse) {
  if (
    !response || response.playlist_id !== Number(playlist.id) ||
    !Number.isSafeInteger(response.revision) || response.revision < 0 ||
    !Array.isArray(response.groups)
  ) {
    throw new Error("Die Duplikatprüfung enthält keine gültige Playlist und Version.");
  }
  if (response.revision !== playlist.revision) {
    throw new Error("Die Playlist hat sich während der Prüfung geändert. Bitte neu laden.");
  }
  const entries = new Map(playlist.tracks.map((track, index) => [
    track.playlist_entry_id, { track, position: index + 1 },
  ]));
  if (entries.size !== playlist.tracks.length) {
    throw new Error("Die Einträge in der Playlist sind nicht eindeutig.");
  }
  function take(id: number) {
    const entry = entries.get(id);
    if (!Number.isSafeInteger(id) || id < 1 || !entry) {
      throw new Error(`Playlist-Eintrag ${id} fehlt oder wurde mehrfach zur Prüfung ausgewählt.`);
    }
    entries.delete(id);
    return entry;
  }
  const groups = response.groups.map((group) => {
    if (!group || !Array.isArray(group.duplicate_entry_ids) || !group.duplicate_entry_ids.length) {
      throw new Error("Die Duplikatprüfung enthält eine Gruppe ohne zu entfernende Titel.");
    }
    return { keep: take(group.keep_entry_id), remove: group.duplicate_entry_ids.map(take) };
  });
  const removedIds = groups.flatMap(({ remove }) => remove.map(({ track }) => track.playlist_entry_id));
  if (removedIds.length !== response.total_duplicates) {
    throw new Error("Die Anzahl der Duplikate stimmt nicht mit der Vorschau überein.");
  }
  return { revision: response.revision, groups, removedIds };
}
