import { defineStrings } from "./i18n";

export const userMessageStrings = defineStrings({
  de: {
    deezerTimeout: "Deezer hat nicht rechtzeitig geantwortet.",
    serverTimeout: "Der Server hat nicht rechtzeitig geantwortet.",
    deezerUnreachable: "Deezer ist gerade nicht erreichbar.",
    musicServiceUnreachable: "Der Musikdienst ist gerade nicht erreichbar.",
    noConnection: "Keine Verbindung zum Server.",
    serverUnreachable: "Der Server ist gerade nicht erreichbar.",
    serverFailed: "Der Server konnte die Anfrage nicht verarbeiten.",
  },
  en: {
    deezerTimeout: "Deezer didn’t respond in time.",
    serverTimeout: "The server didn’t respond in time.",
    deezerUnreachable: "Deezer can’t be reached right now.",
    musicServiceUnreachable: "The music service can’t be reached right now.",
    noConnection: "No connection to the server.",
    serverUnreachable: "The server can’t be reached right now.",
    serverFailed: "The server couldn’t process the request.",
  },
});
