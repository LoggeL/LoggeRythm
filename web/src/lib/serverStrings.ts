import { getLocale, type AppLocale } from "./i18n";

/**
 * The API answers in German. These are its sentences people get to see, with
 * their English wording; `{…}` stands for a value the server fills in and has
 * to appear on both sides. tests/server-text.test.mjs checks the German side
 * against the API source, so a reworded sentence is noticed.
 *
 * A text without an entry is shown as the server sent it.
 */
export const SERVER_STRINGS: Readonly<Record<string, string>> = {
  // Account, sign-in, passkeys
  "Dein Konto wartet noch auf Freigabe durch einen Admin.": "Your account is still waiting for an admin’s approval.",
  "Der Link ist ungültig, abgelaufen oder wurde schon benutzt.": "The link is invalid, has expired or was already used.",
  "Mailversand ist auf diesem Server nicht eingerichtet.": "Sending email isn’t set up on this server.",
  "Die Mail konnte nicht verschickt werden: {cause}": "Couldn’t send the email: {cause}",
  "Der Google-Anmeldecode ist ungültig oder abgelaufen.": "The Google sign-in code is invalid or has expired.",
  "Dieses Google-Konto ist schon mit einem anderen Konto verknüpft.": "This Google account is already linked to another account.",
  "Dein Konto ist schon mit einem anderen Google-Konto verknüpft.": "Your account is already linked to another Google account.",
  "Google-Anmeldung ist auf diesem Server nicht eingerichtet.": "Google sign-in isn’t set up on this server.",
  "Bitte gib dein aktuelles Passwort ein. Fehlt das Feld dafür, aktualisiere die App.": "Enter your current password. If there is no field for it, update the app.",
  "Das aktuelle Passwort stimmt nicht.": "The current password is wrong.",
  "E-Mail ist bereits vergeben.": "This email is already in use.",
  "Das Konto hat sich inzwischen geändert.": "The account has changed in the meantime.",
  "Der letzte Admin kann sein Konto nicht löschen.": "The last admin can’t delete their account.",
  "Die Crossfade-Dauer muss zwischen 0 und 12 Sekunden liegen.": "The crossfade must be between 0 and 12 seconds.",
  "Dieser Passkey ist bereits registriert.": "This passkey is already registered.",
  "Passkeys sind auf diesem Server nicht eingerichtet.": "Passkeys aren’t set up on this server.",
  "Die Passkey-Anfrage ist abgelaufen oder wurde schon benutzt. Bitte versuch es noch einmal.": "The passkey request has expired or was already used. Please try again.",
  "Dieser Passkey ist für kein Konto auf diesem Server registriert.": "This passkey isn’t registered for any account on this server.",
  "Das ist deine letzte Anmeldemethode. Lege zuerst ein Passwort oder einen weiteren Passkey an, bevor du diesen entfernst.": "This is your last way to sign in. Add a password or another passkey before you remove it.",
  "Passkey nicht gefunden.": "Passkey not found.",
  "Der Passkey braucht einen Namen.": "The passkey needs a name.",
  "Die Passkey-Antwort enthält keine Credential-ID.": "The passkey response has no credential ID.",
  "Die Passkey-Antwort ist unvollständig.": "The passkey response is incomplete.",
  "Die Passkey-Antwort enthält einen ungültigen userHandle.": "The passkey response contains an invalid userHandle.",
  "Der Passkey konnte nicht geprüft werden: {cause}": "Couldn’t verify the passkey: {cause}",
  "Bilddatei ist zu groß (maximal 5 MB).": "The image is too large (5 MB at most).",
  "Bilddatei ist beschädigt oder hat das falsche Format.": "The image is damaged or has the wrong format.",

  // Administration
  "Du kannst dich nicht selbst löschen": "You can’t delete yourself",
  "Du kannst keinen anderen Admin löschen": "You can’t delete another admin",
  "Bitte öffne die Adminansicht direkt in LoggeRythm.": "Please open the admin view directly in LoggeRythm.",
  "Die Eingabe ist zu lang.": "The input is too long.",
  "Bitte nur den ARL-Wert einfügen.": "Paste the ARL value only.",
  "Bitte nur den ARL-Wert ohne Cookie-Namen einfügen.": "Paste the ARL value only, without the cookie name.",
  "Deezer hat die Sitzung oder die Wiedergabe abgelehnt.": "Deezer refused the session or playback.",
  "Deezer konnte den ARL nicht prüfen. Versuch es später erneut.": "Deezer couldn’t check the ARL. Try again later.",
  "Der Server konnte den ARL nicht verschlüsselt speichern.": "The server couldn’t store the ARL encrypted.",

  // Deezer, catalog, streaming, radio
  "Deezer hat nicht rechtzeitig geantwortet.": "Deezer didn’t respond in time.",
  "Deezer ist gerade nicht erreichbar.": "Deezer can’t be reached right now.",
  "Deezer hat das Anfragelimit erreicht. Versuche es später erneut.": "Deezer’s request limit has been reached. Try again later.",
  "Der Katalog konnte nicht aktualisiert werden. Versuche es später erneut.": "Couldn’t refresh the catalog. Try again later.",
  "Dieser Titel ist bei Deezer derzeit nicht verfügbar.": "This track isn’t available on Deezer right now.",
  "Ungültige Deezer-ID für das Radio.": "Invalid Deezer ID for the radio.",
  "KI-Mix ist auf diesem Server nicht eingerichtet (GROQ_API_KEY fehlt)": "AI mix isn’t set up on this server (GROQ_API_KEY is missing)",
  "Stundenlimit von {limit} KI-Mixen erreicht. Bitte in {minutes} Min. erneut versuchen.": "You’ve reached the limit of {limit} AI mixes per hour. Try again in {minutes} min.",
  "Dieser Eintrag ist nicht in deinem Hörverlauf.": "This entry isn’t in your listening history.",

  // Following and sending
  "Künstlername oder Bildadresse zu lang.": "The artist name or image address is too long.",
  "Du kannst dir nicht selbst folgen.": "You can’t follow yourself.",
  "Du kannst dir nichts selbst senden.": "You can’t send something to yourself.",
  "Du kannst nur Leuten senden, denen du folgst oder die dir folgen ({name}).": "You can only send to people you follow or who follow you ({name}).",
  "Benutzer nicht gefunden.": "User not found.",
  "Du kannst keinen Blend mit dir selbst erstellen.": "You can’t create a blend with yourself.",

  // Library, folders, playlists
  "Die Reihenfolge muss jeden angehefteten Eintrag genau einmal enthalten. Lade die Bibliothek neu und versuche es erneut.": "The order has to contain every pinned item exactly once. Reload the library and try again.",
  "Du kannst höchstens {limit} Einträge anheften": "You can pin {limit} items at most",
  "{kind} {id} ist nicht in deiner Bibliothek.": "{kind} {id} isn’t in your library.",
  "Die Reihenfolge muss jeden deiner Ordner genau einmal enthalten.": "The order has to contain each of your folders exactly once.",
  "Die Reihenfolge muss jede Playlist dieses Ordners genau einmal enthalten.": "The order has to contain every playlist in this folder exactly once.",
  "Playlist nicht in deiner Mediathek.": "The playlist isn’t in your library.",
  "Playlist liegt nicht in diesem Ordner.": "The playlist isn’t in this folder.",
  "Ordner nicht gefunden.": "Folder not found.",
  "Die Playlist wurde geändert. Bitte neu laden.": "The playlist has changed. Please reload.",
  "Playlist wurde geändert oder gelöscht. Bitte neu laden.": "The playlist was changed or deleted. Please reload.",
  "Die Auswahl hat sich geändert. Bitte Duplikate erneut prüfen.": "The selection has changed. Please check for duplicates again.",
  "Suchbegriff darf nicht leer sein.": "Enter a search term.",
  "Aktiviere zuerst die Zusammenarbeit für diese Playlist.": "Turn on collaboration for this playlist first.",
  "Kein freigegebenes Konto gefunden.": "No approved account found.",
  "Der Eigentümer ist bereits Mitglied dieser Playlist.": "The owner is already a member of this playlist.",
  "Dieses Konto ist bereits Mitwirkender dieser Playlist.": "This account already collaborates on this playlist.",
  "Dieses Konto ist bereits eingeladen.": "This account has already been invited.",
  "Der Eigentümer kann nicht als Mitwirkender entfernt werden.": "The owner can’t be removed as a collaborator.",
  "Mitwirkender nicht gefunden.": "Collaborator not found.",
  "Der Eigentümer kann seine eigene Playlist nicht verlassen.": "The owner can’t leave their own playlist.",
  "Du bist kein Mitwirkender dieser Playlist.": "You don’t collaborate on this playlist.",
  "Nur der Eigentümer dieser Playlist kann diese Aktion ausführen.": "Only the owner of this playlist can do this.",
  "Diese Playlist ist derzeit nicht für gemeinsame Bearbeitung freigegeben.": "This playlist isn’t open for collaboration right now.",
  "Keine Berechtigung zum Bearbeiten dieser Playlist.": "You’re not allowed to edit this playlist.",
  "Einladung nicht gefunden.": "Invite not found.",

  // Imports and exports
  "Kein gültiger Spotify-Link (Playlist, Album oder Titel).": "Not a valid Spotify link (playlist, album or track).",
  "Spotify-Ressource nicht gefunden.": "Couldn’t find this on Spotify.",
  "Spotify-Import ist nicht konfiguriert (SPOTIFY_CLIENT_ID/SPOTIFY_CLIENT_SECRET fehlen).": "Spotify import isn’t set up (SPOTIFY_CLIENT_ID/SPOTIFY_CLIENT_SECRET are missing).",
  "Der Import ist bereits beendet und kann nicht mehr abgebrochen werden.": "The import has already finished and can’t be canceled anymore.",
  "Import nicht gefunden. Er wurde gelöscht oder gehört zu einem anderen Konto.": "Import not found. It was deleted or belongs to another account.",
  "Ziel-Playlist nicht gefunden.": "Target playlist not found.",
  "Keine Berechtigung zum Bearbeiten der Ziel-Playlist.": "You’re not allowed to edit the target playlist.",
  "Es laufen bereits {limit} Importe. Warte, bis einer fertig ist, oder brich einen ab.": "{limit} imports are already running. Wait for one to finish or cancel one.",
  "Der Import konnte nicht gestartet werden. Bitte versuche es erneut.": "Couldn’t start the import. Please try again.",
  "Der Import wurde unerwartet abgebrochen.": "The import stopped unexpectedly.",
  "Ziel-Playlist {id} wurde gelöscht.": "Target playlist {id} was deleted.",
  "Berechtigung für Ziel-Playlist {id} wurde entzogen.": "You no longer have access to target playlist {id}.",
  "Import konnte nicht gespeichert werden: {type}: {cause}": "Couldn’t save the import: {type}: {cause}",
  "Für den neuen Import fehlt der Playlistname.": "The new import needs a playlist name.",
  "Der Server wurde neu gestartet, bevor der Import fertig war. Starte den Import erneut.": "The server restarted before the import was done. Start the import again.",
  "Playlist-Name ist als Dateiname ungeeignet: {cause}": "The playlist name can’t be used as a file name: {cause}",

  // Download templates
  "Download-Vorlage nicht gefunden.": "Download template not found.",
  "Es gibt bereits eine Download-Vorlage namens „{name}“.": "There is already a download template called “{name}”.",
  "Der Name der Vorlage ist leer.": "The template has no name.",
  "Das Muster ist leer.": "The pattern is empty.",
  "Das Muster ist länger als {limit} Zeichen.": "The pattern is longer than {limit} characters.",
  "Das Muster ergibt einen leeren Datei- oder Ordnernamen.": "The pattern results in an empty file or folder name.",
  "„{segment}“ ist kein gültiger Ordner- oder Dateiname.": "“{segment}” isn’t a valid folder or file name.",
  "Das Muster enthält Zeichen, die in Dateinamen nicht erlaubt sind: {characters}.": "The pattern contains characters that aren’t allowed in file names: {characters}.",
  "Ein Ordnername im Muster ist leer (doppelter oder führender/abschließender „/“).": "A folder name in the pattern is empty (double, leading or trailing “/”).",
  "Ordner („/“) gibt es nur im Playlist-Muster; ein einzelner Song ist eine Datei.": "Folders (“/”) only work in the playlist pattern; a single song is one file.",
  "Hauptkünstler": "Main artist",
  "Alle Künstler, mit Komma getrennt": "All artists, separated by commas",
  "Songtitel": "Song title",
  "Albumtitel": "Album title",
  "Deezer-Track-ID": "Deezer track ID",
  "Album-Künstler (bei Samplern z. B. „Various Artists“)": "Album artist (“Various Artists” on compilations, for example)",
  "Tracknummer auf dem Album, zweistellig": "Track number on the album, two digits",
  "CD-Nummer des Albums": "Disc number of the album",
  "Erscheinungsjahr des Albums": "Release year of the album",
  "Position in der Playlist, mit führenden Nullen": "Position in the playlist, with leading zeros",
  "Name der Playlist": "Name of the playlist",

  // Lyrics and karaoke
  "Es war kein deutlicher Gesang zu erkennen.": "No clear vocals were found.",
  "Die neue Fassung wirkt unvollständig. Der bisherige Text bleibt erhalten.": "The new version looks incomplete. The previous lyrics are kept.",
  "Die lokale Gesangserkennung ist auf diesem Server nicht eingerichtet.": "Local vocal recognition isn’t set up on this server.",
  "Die lokale Gesangserkennung ist fehlgeschlagen.": "Local vocal recognition failed.",
  "Der Songtext hat sich inzwischen geändert.": "The lyrics have changed in the meantime.",
  "Für diese Fassung gibt es keinen Text zum Übersetzen.": "This version has no lyrics to translate.",
  "Die Übersetzung ist gerade nicht möglich. Versuch es später erneut.": "Translation isn’t possible right now. Try again later.",
  "Die Gesangserkennung wird beendet.": "Vocal recognition is shutting down.",
  "Alle Plätze für die Gesangserkennung sind belegt. Versuch es später erneut.": "Vocal recognition is fully booked. Try again later.",
  "Die Gesangserkennung wurde abgebrochen oder hat zu lange gedauert.": "Vocal recognition was canceled or took too long.",
  "Keine verständlichen Wörter erkannt.": "No intelligible words were recognized.",
  "Die Gesangserkennung wurde abgebrochen.": "Vocal recognition was canceled.",
  "Audiodatei wird bereitgestellt…": "Preparing the audio file…",
  "In der Warteschlange…": "Waiting in line…",
  "Karaoke wird gerade beendet.": "Karaoke is shutting down.",
  "Track {id} ist noch nicht für Karaoke vorbereitet.": "Track {id} isn’t prepared for karaoke yet.",
  "Karaoke-Vorbereitung für Track {id} ist fehlgeschlagen: {cause}": "Preparing track {id} for karaoke failed: {cause}",
  "Karaoke-Vorbereitung für Track {id} nach {seconds}s abgebrochen (Zeitüberschreitung).": "Preparing track {id} for karaoke was stopped after {seconds}s (timeout).",
  "Karaoke-Daten für Track {id} werden noch vorbereitet ({stage}).": "Karaoke data for track {id} is still being prepared ({stage}).",
  "Karaoke-Cache für Track {id} konnte nicht gelöscht werden: {cause}": "Couldn’t delete the karaoke cache for track {id}: {cause}",
  "Karaoke-Cache für Track {id} ist unvollständig (fehlend oder leer: {files}).": "The karaoke cache for track {id} is incomplete (missing or empty: {files}).",
  "Karaoke-Artefakte für Track {id} entsprechen nicht dem Schema: {cause}": "The karaoke files for track {id} don’t match the schema: {cause}",
  "Karaoke-Stem {stem} für Track {id} ist nicht vorhanden.": "Karaoke stem {stem} for track {id} doesn’t exist.",
  "Audiodatei für Track {id} ist nicht im lokalen Speicher vorhanden.": "The audio file for track {id} isn’t in local storage.",
  "Karaoke-Worker für Track {id} beendete ohne Abschluss-Event.": "The karaoke worker for track {id} stopped without finishing.",
  "Karaoke-Worker meldete Fertigstellung, aber manifest.json für Track {id} fehlt oder ist veraltet.": "The karaoke worker reported success, but manifest.json for track {id} is missing or out of date.",
  "Karaoke manifest.json für Track {id} ist ungültig: {cause}": "The karaoke manifest.json for track {id} is invalid: {cause}",
  "Karaoke manifest.json für Track {id} fehlen Pflichtfelder duration_s/prepared_at.": "The karaoke manifest.json for track {id} lacks the required fields duration_s/prepared_at.",
  "Gesangsaktivität wird analysiert...": "Analyzing vocal activity…",
  "Instrumental-Track (kein Gesang erkannt)": "Instrumental track (no vocals found)",
  "LRCLIB-Referenztext wird geprüft...": "Checking the LRCLIB reference lyrics…",
  "Gesangsspur wird als Zeitanker analysiert...": "Analyzing the vocal track for timing…",
  "Referenztext wird wortgenau ausgerichtet...": "Aligning the reference lyrics word by word…",
  "Gesangsabschnitte werden gepackt...": "Packing vocal sections…",
  "Gesangsspur wird transkribiert...": "Transcribing the vocal track…",
  "Referenztext wird mit Gesangsspur abgeglichen...": "Matching the reference lyrics with the vocal track…",
  "Karaoke-Zeilen werden formatiert...": "Formatting karaoke lines…",
  "Gesang wird isoliert ({done}/{total})...": "Isolating vocals ({done}/{total})…",
  "Gesang wird isoliert...": "Isolating vocals…",
  "Gesangsspur wird ausgerichtet...": "Aligning the vocal track…",
  "SingStar-Tonhöhen werden analysiert...": "Analyzing pitches…",
  "Tonhöhen extrahiert": "Pitches extracted",
  "Instrumental-Spur wird kodiert...": "Encoding the instrumental track…",
  "Gesangsspur wird kodiert...": "Encoding the vocal track…",
  "Karaoke-Daten werden gespeichert...": "Saving karaoke data…",
  "Bereit für Karaoke!": "Ready for karaoke!",

  // Party and connected devices
  "Füge zuerst mindestens einen Titel hinzu, bevor Auto-DJ Titel vorschlagen kann.": "Add at least one track before Auto DJ can suggest tracks.",
  "Es läuft gerade kein Titel zum Überspringen.": "No track is playing that could be skipped.",
  "Der Host kann sich nicht selbst aus der Party entfernen.": "The host can’t remove themselves from the Jam.",
  "Der Nickname darf nicht nur aus Leerzeichen bestehen.": "The nickname can’t be only spaces.",
  "Der Nickname „{name}“ ist in dieser Party schon vergeben.": "The nickname “{name}” is already taken in this Jam.",
  "Diese Party hat schon {limit} Gäste; es kann niemand mehr anonym beitreten.": "This Jam already has {limit} guests; no one else can join as a guest.",
  "Der Titel läuft gerade; nur der Host kann ihn jetzt entfernen.": "This track is playing; only the host can remove it now.",
  "Du kannst nur Titel entfernen, die du selbst hinzugefügt hast.": "You can only remove tracks you added yourself.",
  "Nur der Host kann diese Aktion ausführen.": "Only the host can do this.",
  "Nur der Host kann die Wiedergabe steuern.": "Only the host can control playback.",
  "Du bist kein Mitglied dieser Party.": "You’re not a member of this Jam.",
  "Nur angemeldete Mitglieder können zum Host gemacht werden.": "Only signed-in members can become the host.",
  "Dieses Mitglied ist bereits der Host dieser Party.": "This member is already the host of this Jam.",
  "Die Wiedergabe hat sich geändert. Bitte versuche den Gerätewechsel erneut.": "Playback has changed. Please try switching devices again.",
  "Ein Gerätewechsel läuft bereits.": "A device switch is already in progress.",

  // Titles of home shelves
  "Was gerade die Welt bewegt": "What the world is listening to",
  "Die größten Pop-Hits": "The biggest pop hits",
  "Neue Bars, heiße Beats": "New bars, hot beats",
  "Gitarren laut gestellt": "Guitars turned up loud",
  "Club Sounds & elektronische Hits": "Club sounds & electronic hits",
  "Weil du {artist} gehört hast": "Because you listened to {artist}",
  "Ähnliche Künstler:innen, die dir gefallen könnten": "Similar artists you might like",
  "Dein Mix der Woche": "Your mix of the week",
  "Aus deinen Dauerfavoriten und den letzten zwei Wochen": "Based on your all-time favourites and the past two weeks",
  "Entspannt am Abend": "Easy evening",
  "Lehne dich zurück und genieße den Moment": "Lean back and enjoy the moment",
  "Entdecke Neues": "Discover something new",
  "Neue Musik von Künstler:innen, die du noch nicht kennst": "New music from artists you don’t know yet",
  "Die größten Songs gerade": "The biggest songs right now",
  "Auf Wiederholung": "On repeat",
  "Deine meistgehörten Songs der letzten 30 Tage": "Your most played songs of the last 30 days",
  "Vergessene Favoriten": "Forgotten favorites",
  "Songs, die du vor Monaten oft gehört hast – seit 60 Tagen nicht mehr": "Songs you played a lot months ago, but not in the last 60 days",
  "Ungehörte Tracks deiner Artists": "Unheard tracks from your artists",
  "Songs von Künstler:innen, denen du folgst – noch nie gespielt": "Songs from artists you follow that you’ve never played",

  // Words the server puts into the sentences above
  "Ordner": "Folder",
  "Künstler": "Artist",
  "Lieblingstitel": "Liked song",
};

const PLACEHOLDER = /\{(\w+)\}/g;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let patterns: { pattern: RegExp; names: string[]; en: string }[] | null = null;

function templates() {
  return (patterns ??= Object.entries(SERVER_STRINGS)
    .filter(([de]) => de.includes("{"))
    .map(([de, en]) => ({
      pattern: new RegExp(`^${de.split(PLACEHOLDER).map((part, index) => (index % 2 ? "([\\s\\S]+?)" : escape(part))).join("")}$`),
      names: Array.from(de.matchAll(PLACEHOLDER), ([, name]) => name),
      en,
    })));
}

/** A text from the API in the app language, or unchanged when it has no entry. */
export function serverText(text: string): string {
  return serverTextIn(getLocale(), text);
}

/** The same for a given language, e.g. to recognise a label made before a language change. */
export function serverTextIn(locale: AppLocale, text: string): string {
  if (locale === "de") return text;
  if (Object.hasOwn(SERVER_STRINGS, text)) return SERVER_STRINGS[text];
  for (const { pattern, names, en } of templates()) {
    const match = pattern.exec(text);
    if (match) return en.replace(PLACEHOLDER, (_all, name: string) => serverTextIn(locale, match[names.indexOf(name) + 1]));
  }
  return text;
}
