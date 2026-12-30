import { defineStrings } from "@/lib/i18n";

/** Following other listeners and what friends are playing. */
export const socialStrings = defineStrings({
  de: {
    follow: "Folgen",
    following: "Gefolgt",
    followBack: "Zurückfolgen",
    followsYou: "Folgt dir",
    followName: (name: string) => `${name} folgen`,
    unfollowName: (name: string) => `${name} entfolgen`,
    followed: (name: string) => `Du folgst jetzt ${name}.`,
    unfollowed: (name: string) => `Du folgst ${name} nicht mehr.`,
    /** These are followed by the cause. */
    followFailed: "Folgen fehlgeschlagen.",
    unfollowFailed: "Entfolgen fehlgeschlagen.",
    statusFailed: "Folgen-Status konnte nicht geladen werden.",

    friends: {
      title: "Freunde hören gerade",
      privacy: "Privatsphäre",
      failed: (cause: string) => `Freunde-Aktivität konnte nicht geladen werden: ${cause}`,
      play: (title: string) => `${title} abspielen`,
      online: "Online",
      join: (code: string) => `Jam beitreten (${code})`,
      itemsMissing: 'Feld "items" fehlt oder ist kein Array.',
      invalidEvent: (cause: string) => `Ungültiges Aktivitäts-Event: ${cause}`,
      disconnected: "Live-Verbindung für Freunde-Aktivität wurde geschlossen.",
    },
  },
  en: {
    follow: "Follow",
    following: "Following",
    followBack: "Follow back",
    followsYou: "Follows you",
    followName: (name) => `Follow ${name}`,
    unfollowName: (name) => `Unfollow ${name}`,
    followed: (name) => `You’re now following ${name}.`,
    unfollowed: (name) => `You no longer follow ${name}.`,
    followFailed: "Couldn’t follow.",
    unfollowFailed: "Couldn’t unfollow.",
    statusFailed: "Couldn’t load the follow status.",

    friends: {
      title: "Friends listening now",
      privacy: "Privacy",
      failed: (cause) => `Couldn’t load what friends are playing: ${cause}`,
      play: (title) => `Play ${title}`,
      online: "Online",
      join: (code) => `Join Jam (${code})`,
      itemsMissing: 'The field "items" is missing or isn’t an array.',
      invalidEvent: (cause) => `Invalid activity event: ${cause}`,
      disconnected: "The live connection to your friends’ activity was closed.",
    },
  },
});
