import { defineStrings } from "@/lib/i18n";
import type { AdminSection } from "./sections";

export const adminStrings = defineStrings({
  de: {
    sectionsLabel: "Verwaltungsbereiche",
    sections: {
      usage: "Nutzung",
      users: "Benutzer & Einladungen",
      storage: "Speicher",
      status: "Systemstatus",
      diagnostics: "Diagnose",
    } as Record<AdminSection, string>,
  },
  en: {
    sectionsLabel: "Administration sections",
    sections: {
      usage: "Usage",
      users: "Users & invites",
      storage: "Storage",
      status: "System status",
      diagnostics: "Diagnostics",
    },
  },
});
