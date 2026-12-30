import { defineStrings } from "@/lib/i18n";

/** Collaborators of a playlist: avatars, the button in the header and the dialog with invites and members. */
export const collaboratorStrings = defineStrings({
  de: {
    collaborators: "Mitwirkende",
    collaboratorsAndInvites: "Mitwirkende & Einladungen",
    show: "Mitwirkende anzeigen",
    owner: "Eigentümer",
    unknown: "Unbekannt",
    people: (count: number) => `${count} ${count === 1 ? "Person" : "Personen"}`,
    more: (names: string, count: number) => `${names} +${count} weitere`,
    count: (count: number) => `${count} Mitwirkende`,
    showDetails: (names: string) => ` Mitwirkende anzeigen (${names})`,
    /** Visible text of the header button, then what a screen reader adds to it. */
    button: {
      shared: (members: number) => `Gemeinsam (${members})`,
      sharedManage: " Mitwirkende verwalten",
      sharedShow: " Mitwirkende anzeigen",
      invite: "Einladen",
      inviteTo: " zur Playlist",
      collaborators: "Mitwirkende",
      collaboratorsShow: " anzeigen",
    },

    invitePeople: "Personen einladen",
    searchLabel: "Konto nach Anzeigenamen suchen",
    searchPlaceholder: "Anzeigename suchen…",
    searchHint: (playlist: string) =>
      `Eingeladene sehen die Einladung zu „${playlist}“ in ihrer Bibliothek und können sie annehmen oder ablehnen.`,
    resultsLabel: "Die Suchergebnisse",
    searching: "Konten werden gesucht",
    noAccount: (query: string) => `Kein Konto mit „${query}“ im Anzeigenamen gefunden.`,
    results: "Suchergebnisse",
    invite: (name: string) => `${name} einladen`,
    inviting: "Wird eingeladen…",
    inviteFailed: (name: string | undefined, cause: string) =>
      `${name ?? ""} konnte nicht eingeladen werden: ${cause}`,

    pendingLoading: "Offene Einladungen werden geladen",
    pendingLabel: "Die offenen Einladungen",
    pending: "Offene Einladungen",
    withdraw: "Zurückziehen",
    withdrawing: "Wird zurückgezogen…",
    withdrawFrom: (name: string) => `Einladung an ${name} zurückziehen`,
    withdrawFailed: (name: string | undefined, cause: string) =>
      `Einladung an ${name ?? ""} konnte nicht zurückgezogen werden: ${cause}`,

    leave: "Playlist verlassen",
    close: "Schließen",
    collaboration: "Gemeinsame Bearbeitung",
    collaborationOnHint:
      "Beim Deaktivieren werden offene Einladungen zurückgezogen; bestehende Mitwirkende behalten Lesezugriff.",
    collaborationOffHint: "Aktiviere die Zusammenarbeit, um Personen mit Konto einzuladen.",
    settingFailed: (cause: string) => `Einstellung konnte nicht geändert werden: ${cause}`,
    paused:
      "Die gemeinsame Bearbeitung wurde pausiert. Du hast weiterhin Lesezugriff und kannst die Playlist jederzeit verlassen.",
    inviteNeedsCollaboration:
      "Einladen ist nur möglich, solange die gemeinsame Bearbeitung aktiv ist. Schalte sie oben ein, um Konten zu suchen und einzuladen.",
    members: "Mitglieder",
    canEdit: "Mitwirkend",
    readOnly: "Nur Lesen",
    remove: (name: string) => `${name} entfernen`,
    removeFailed: (cause: string) => `Mitwirkende:r konnte nicht entfernt werden: ${cause}`,
  },
  en: {
    collaborators: "Collaborators",
    collaboratorsAndInvites: "Collaborators & invites",
    show: "Show collaborators",
    owner: "Owner",
    unknown: "Unknown",
    people: (count) => `${count} ${count === 1 ? "person" : "people"}`,
    more: (names, count) => `${names} +${count} more`,
    count: (count) => `${count} ${count === 1 ? "collaborator" : "collaborators"}`,
    showDetails: (names) => ` Show collaborators (${names})`,
    button: {
      shared: (members) => `Collaborative (${members})`,
      sharedManage: " Manage collaborators",
      sharedShow: " Show collaborators",
      invite: "Invite",
      inviteTo: " to playlist",
      collaborators: "Collaborators",
      collaboratorsShow: ": show",
    },

    invitePeople: "Invite people",
    searchLabel: "Search accounts by display name",
    searchPlaceholder: "Search display name…",
    searchHint: (playlist) =>
      `People you invite see the invite to “${playlist}” in their library and can accept or decline it.`,
    resultsLabel: "The search results",
    searching: "Searching accounts",
    noAccount: (query) => `No account with “${query}” in the display name found.`,
    results: "Search results",
    invite: (name) => `Invite ${name}`,
    inviting: "Inviting…",
    inviteFailed: (name, cause) => `Couldn’t invite ${name ?? "this person"}: ${cause}`,

    pendingLoading: "Loading pending invites",
    pendingLabel: "The pending invites",
    pending: "Pending invites",
    withdraw: "Withdraw",
    withdrawing: "Withdrawing…",
    withdrawFrom: (name) => `Withdraw invite to ${name}`,
    withdrawFailed: (name, cause) => `Couldn’t withdraw the invite to ${name ?? "this person"}: ${cause}`,

    leave: "Leave playlist",
    close: "Close",
    collaboration: "Collaboration",
    collaborationOnHint:
      "Turning this off withdraws pending invites; current collaborators can still view the playlist.",
    collaborationOffHint: "Turn on collaboration to invite people who have an account.",
    settingFailed: (cause) => `Couldn’t change the setting: ${cause}`,
    paused: "Collaboration is paused. You can still view the playlist and leave it at any time.",
    inviteNeedsCollaboration:
      "You can only invite people while collaboration is on. Turn it on above to search for accounts and invite them.",
    members: "Members",
    canEdit: "Collaborator",
    readOnly: "Read-only",
    remove: (name) => `Remove ${name}`,
    removeFailed: (cause) => `Couldn’t remove the collaborator: ${cause}`,
  },
});
