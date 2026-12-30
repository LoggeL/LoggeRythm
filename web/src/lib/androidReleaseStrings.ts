import { defineStrings } from "./i18n";

export const androidReleaseStrings = defineStrings({
  de: {
    incomplete: "Die Versionsangaben für die Android-App sind unvollständig.",
    noSingleApk: "Für diese Version fehlt ein eindeutiger APK-Download.",
    invalidDownload: "Der Download-Link oder die Dateigröße der Android-App ist ungültig.",
    timeout: "GitHub hat nicht rechtzeitig geantwortet.",
    unavailable: "Die Android-App ist gerade nicht zum Download verfügbar.",
  },
  en: {
    incomplete: "The version details for the Android app are incomplete.",
    noSingleApk: "This version doesn’t have exactly one APK download.",
    invalidDownload: "The Android app’s download link or file size is invalid.",
    timeout: "GitHub didn’t respond in time.",
    unavailable: "The Android app can’t be downloaded right now.",
  },
});
