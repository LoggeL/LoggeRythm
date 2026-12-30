import { defineStrings } from "@/lib/i18n";

/** Messages of `useToggleAutoRadio` and `useHydratedTrack`. */
export const playbackHookStrings = defineStrings({
  de: {
    autoRadioOn: "Auto-Radio aktiviert – am Ende der Warteschlange laufen ähnliche Titel weiter.",
    autoRadioOff: "Auto-Radio deaktiviert – die Wiedergabe stoppt nach dem letzten Titel.",
    autoRadioFailed: (cause: string) => `Auto-Radio konnte nicht geändert werden: ${cause}`,
    creditsFailed: (trackId: string) => `Mitwirkende für Titel ${trackId} konnten nicht geladen werden.`,
  },
  en: {
    autoRadioOn: "Auto radio is on. Similar tracks keep playing when the queue ends.",
    autoRadioOff: "Auto radio is off. Playback stops after the last track.",
    autoRadioFailed: (cause) => `Couldn’t change auto radio: ${cause}`,
    creditsFailed: (trackId) => `Couldn’t load the credits for track ${trackId}.`,
  },
});
