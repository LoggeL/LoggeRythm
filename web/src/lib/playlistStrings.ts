import { defineStrings } from "./i18n";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Playlists wherever they are listed: counts, sharing states, folders, Smart Shuffle and dragged tracks. */
export const playlistStrings = defineStrings({
  de: {
    tracks: (count: number) => `${count} Titel`,
    playlists: (count: number) => plural(count, "Playlist", "Playlists"),
    playlistOf: (tracks: string) => `Playlist · ${tracks}`,
    play: (title: string) => `${title} abspielen`,
    collaborative: "Gemeinsam",
    shared: "Geteilt",
    by: (owner: string) => `von ${owner}`,
    unnamedUser: (id: number | string) => `Nutzer #${id}`,
    collaborativePlaylist: "Gemeinsame Playlist",
    sharedPlaylist: "Geteilte Playlist",
    publicCollaborativePlaylist: "Öffentliche gemeinsame Playlist",
    readOnlyPlaylist: "Geteilte Playlist · Schreibgeschützt",
    publicPlaylist: "Öffentliche Playlist",
    privatePlaylist: "Private Playlist",

    invite: "Einladen",
    invited: "Eingeladen",
    collaborating: "Mitwirkend",
    invitedOn: (date: string) => `Eingeladen am ${date}`,
    unknownInviteStatus: (status: string) => `Unbekannter Einladungsstatus vom Server: ${status}`,
    invalidInviteDate: (value: string) => `Ungültiger Einladungszeitpunkt vom Server: ${value}`,

    notInLibrary: (id: string) => `Playlist-ID „${id}“ ist keine Bibliotheks-Playlist und passt in keinen Ordner.`,
    folderMismatch: (folder: string, id: number) =>
      `Ordner „${folder}“ enthält Playlist ${id}, die nicht in deiner Mediathek geladen ist.`,
    nothingToSave: "Es sind keine Titel zum Speichern als Playlist vorhanden.",
    templatesFailed: (cause: string) => `Download-Vorlagen nicht geladen: ${cause}`,

    smartShuffle: {
      noSuggestions: "Keine passenden Titel gefunden",
      remoteDevice: "Smart Shuffle läuft nur auf diesem Gerät, nicht auf einem verbundenen Connect-Gerät",
      needsTrack: (count: number) => `Smart Shuffle braucht mindestens einen Playlist-Titel, erhalten: ${count}`,
      needsSuggestion: (count: number) => `Smart Shuffle braucht mindestens einen Vorschlag, erhalten: ${count}`,
      needsName: "Smart Shuffle braucht den Namen der Playlist.",
      badRandom: (value: string) => `Smart-Shuffle-Zufallsquelle lieferte ${value}`,
    },
    drag: {
      invalidJson: (type: string, cause: string) => `Gezogene Titeldaten (${type}) sind kein gültiges JSON: ${cause}`,
      notObject: (type: string) => `Gezogene Titeldaten (${type}) müssen ein Objekt sein.`,
      invalidFields: (type: string) =>
        `Gezogene Titeldaten (${type}) enthalten fehlende oder ungültige Pflichtfelder.`,
    },
  },
  en: {
    tracks: (count) => plural(count, "track", "tracks"),
    playlists: (count) => plural(count, "playlist", "playlists"),
    playlistOf: (tracks) => `Playlist · ${tracks}`,
    play: (title) => `Play ${title}`,
    collaborative: "Collaborative",
    shared: "Shared",
    by: (owner) => `by ${owner}`,
    unnamedUser: (id) => `User #${id}`,
    collaborativePlaylist: "Collaborative playlist",
    sharedPlaylist: "Shared playlist",
    publicCollaborativePlaylist: "Public collaborative playlist",
    readOnlyPlaylist: "Shared playlist · Read-only",
    publicPlaylist: "Public playlist",
    privatePlaylist: "Private playlist",

    invite: "Invite",
    invited: "Invited",
    collaborating: "Collaborator",
    invitedOn: (date) => `Invited on ${date}`,
    unknownInviteStatus: (status) => `Unknown invite status from the server: ${status}`,
    invalidInviteDate: (value) => `Invalid invite time from the server: ${value}`,

    notInLibrary: (id) => `Playlist ID “${id}” isn’t a library playlist and can’t go into a folder.`,
    folderMismatch: (folder, id) =>
      `Folder “${folder}” contains playlist ${id}, which isn’t loaded in your library.`,
    nothingToSave: "There are no tracks to save as a playlist.",
    templatesFailed: (cause) => `Couldn’t load download templates: ${cause}`,

    smartShuffle: {
      noSuggestions: "No matching songs found",
      remoteDevice: "Smart Shuffle only runs on this device, not on a connected Connect device",
      needsTrack: (count) => `Smart Shuffle needs at least one playlist track, got: ${count}`,
      needsSuggestion: (count) => `Smart Shuffle needs at least one suggestion, got: ${count}`,
      needsName: "Smart Shuffle needs the name of the playlist.",
      badRandom: (value) => `The Smart Shuffle random source returned ${value}`,
    },
    drag: {
      invalidJson: (type, cause) => `Dragged track data (${type}) isn’t valid JSON: ${cause}`,
      notObject: (type) => `Dragged track data (${type}) must be an object.`,
      invalidFields: (type) => `Dragged track data (${type}) has missing or invalid required fields.`,
    },
  },
});
