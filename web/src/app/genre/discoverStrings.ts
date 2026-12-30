import { defineStrings } from "@/lib/i18n";

/** The Discover page. */
export const discoverStrings = defineStrings({
  de: {
    title: "Entdecken",
    sections: "Bereiche auf dieser Seite",
    forYou: "Für dich",
    moods: "Stimmungen",
    charts: "Charts",
    newReleases: "Neuerscheinungen",
    playlists: "Playlists",
    genreRadios: "Genre-Radios",

    noCharts: "Zurzeit sind keine Charts verfügbar.",
    noChartsHint: "Ein Radio spielt dir in der Zwischenzeit passende Musik.",
    toMoods: "Zu den Stimmungs-Radios",

    updated: (date: string) => `Stand ${date}`,
    updating: (completed: number | undefined, total: number | undefined) =>
      `Wird aktualisiert${total ? ` (${completed}/${total})` : "…"}`,
    noReleases: "Zurzeit sind keine Neuerscheinungen verfügbar.",
    noReleasesHint: "Neue Titel deiner Künstler findest du im Release Radar.",
    openRadar: "Release Radar öffnen",

    noPlaylists: "Hier gibt es noch keine Playlists.",
    noPlaylistsHint: "Lege in deiner Bibliothek eine Playlist an, dann erscheint sie hier.",
    createPlaylist: "Playlist erstellen",
    playlist: "Playlist",
    byYou: "Von dir",
    byOwner: (owner: string) => `von ${owner}`,
    collaborative: "Gemeinsam",
    collaborativeByYou: "Gemeinsam · Von dir",
    collaborativeByOwner: (owner: string) => `Gemeinsam · von ${owner}`,
    tracks: (count: number) => `${count} Titel`,

    ownPlaylists: "Eigene Playlists",
    communityPlaylists: "Community-Playlists",
    duplicate: (source: string, id: string) => `${source} enthalten die Playlist ${id} mehrfach.`,
    noCause: (source: string) => `${source} melden einen Fehler ohne Ursache.`,
  },
  en: {
    title: "Discover",
    sections: "Sections on this page",
    forYou: "For you",
    moods: "Moods",
    charts: "Charts",
    newReleases: "New releases",
    playlists: "Playlists",
    genreRadios: "Genre radio",

    noCharts: "No charts available right now.",
    noChartsHint: "A radio station can play you matching music in the meantime.",
    toMoods: "Go to mood radio",

    updated: (date) => `Updated ${date}`,
    updating: (completed, total) => `Refreshing${total ? ` (${completed}/${total})` : "…"}`,
    noReleases: "No new releases available right now.",
    noReleasesHint: "You’ll find new tracks from your artists in your Release Radar.",
    openRadar: "Open Release Radar",

    noPlaylists: "There are no playlists here yet.",
    noPlaylistsHint: "Create a playlist in your library and it will show up here.",
    createPlaylist: "Create playlist",
    playlist: "Playlist",
    byYou: "By you",
    byOwner: (owner) => `by ${owner}`,
    collaborative: "Collaborative",
    collaborativeByYou: "Collaborative · By you",
    collaborativeByOwner: (owner) => `Collaborative · by ${owner}`,
    tracks: (count) => `${count} ${count === 1 ? "track" : "tracks"}`,

    ownPlaylists: "Your playlists",
    communityPlaylists: "Community playlists",
    duplicate: (source, id) => `${source} contain playlist ${id} more than once.`,
    noCause: (source) => `${source} reported an error without a cause.`,
  },
});
