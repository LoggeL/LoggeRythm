import type { DiagnosticKind } from "@/types";
import { defineStrings } from "./i18n";

/** Names and errors of the Android diagnostics data. */
export const adminDiagnosticsStrings = defineStrings({
  de: {
    kinds: {
      smart: "Smart-Crossfade",
      dj: "DJ-Übergang",
      mixer: "Mixer",
      background: "Hintergrund",
      alarm: "Wecker",
    } as Record<DiagnosticKind, string>,
    invalid: (path: string, expectation: string) => `Ungültige Diagnosedaten (${path}): ${expectation}.`,
    /** Roots of the field paths in the error above. */
    overviewRoot: "Diagnose",
    eventsRoot: "Diagnoseereignisse",
  },
  en: {
    kinds: {
      smart: "Smart crossfade",
      dj: "DJ transition",
      mixer: "Mixer",
      background: "Background",
      alarm: "Alarm",
    },
    invalid: (path, expectation) => `Invalid diagnostics data (${path}): ${expectation}.`,
    overviewRoot: "diagnostics",
    eventsRoot: "diagnosticEvents",
  },
});
