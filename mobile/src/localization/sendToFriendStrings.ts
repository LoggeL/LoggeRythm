import * as localization from './index';
import type { AppLocale } from './index';

/** Copy for "An Freund:in senden", the "Gesendet an dich" inbox and following people. */
const catalogs = {
  de: {
    share: {
      title: 'Teilen',
      shareLink: 'Link teilen …',
      sendToFriend: 'An Freund:in senden',
      shareFailed: 'Teilen fehlgeschlagen.',
      close: 'Teilen schließen',
      back: 'Zurück',
    },
    send: {
      title: 'An Freund:in senden',
      friendsLoading: 'Freund:innen werden geladen …',
      friendsFailed: 'Freund:innen konnten nicht geladen werden.',
      noFriendsTitle: 'Noch keine Freund:innen',
      noFriendsBody:
        'Folge Leuten auf ihrem Profil. Senden kannst du an alle, denen du folgst oder die dir folgen.',
      relation: (following: boolean, followsYou: boolean): string =>
        following && followsYou
          ? 'Ihr folgt euch'
          : following
            ? 'Du folgst'
            : 'Folgt dir',
      messageLabel: 'Nachricht (optional)',
      messagePlaceholder: 'Hör dir das an!',
      submit: (count: number) =>
        count <= 1 ? 'Senden' : `An ${count} senden`,
      sent: (count: number) =>
        count === 1 ? 'Gesendet.' : `An ${count} Personen gesendet.`,
      failed: 'Senden fehlgeschlagen.',
      unnamed: (id: number) => `Konto #${id}`,
    },
    inbox: {
      title: 'Gesendet an dich',
      summary: 'Titel, Alben und Playlists von Freund:innen',
      unreadSummary: (count: number) =>
        count === 1 ? '1 neue Empfehlung' : `${count} neue Empfehlungen`,
      empty: 'Noch nichts erhalten',
      emptyBody: 'Wenn dir jemand Musik sendet, erscheint sie hier.',
      loading: 'Gesendetes wird geladen …',
      loadFailed: 'Posteingang konnte nicht geladen werden.',
      markReadFailed: 'Konnte nicht als gelesen markiert werden.',
      openFailed: 'Konnte nicht geöffnet werden.',
      close: 'Gesendet an dich schließen',
      from: (name: string) => `von ${name}`,
      kindTrack: 'Titel',
      kindAlbum: 'Album',
      kindPlaylist: 'Playlist',
      unread: 'Neu',
      playLabel: (title: string, name: string) => `${title} abspielen, gesendet von ${name}`,
      openLabel: (title: string, name: string) => `${title} öffnen, gesendet von ${name}`,
    },
    notifications: {
      label: 'Benachrichtigungen bei Empfehlungen von Freund:innen',
      hint: 'Etwa alle 30 Minuten prüft die App, ob dir Freund:innen Musik gesendet haben, und meldet jede neue Empfehlung.',
      saveFailed: 'Einstellung konnte auf diesem Gerät nicht gespeichert werden.',
      loadFailed: 'Einstellung konnte nicht gelesen werden.',
      channelName: 'Von Freund:innen',
      channelDescription: 'Titel, Alben und Playlists, die dir Freund:innen senden.',
      notificationTitle: (name: string, title: string) => `${name} hat dir ${title} geschickt`,
      summaryTitle: (count: number) =>
        count === 1 ? '1 neue Empfehlung von Freund:innen' : `${count} neue Empfehlungen von Freund:innen`,
      markReadFailed: 'Die Empfehlung konnte nicht als gelesen markiert werden.',
    },
    avatar: {
      openProfileUnread: (count: number) =>
        count === 1
          ? 'Profil öffnen, 1 neue Empfehlung'
          : `Profil öffnen, ${count} neue Empfehlungen`,
    },
    follow: {
      follow: 'Folgen',
      following: 'Gefolgt',
      followLabel: (name: string) => `${name} folgen`,
      unfollowLabel: (name: string) => `${name} entfolgen`,
      failed: 'Folgen fehlgeschlagen.',
    },
  },
  en: {
    share: {
      title: 'Share',
      shareLink: 'Share link…',
      sendToFriend: 'Send to a friend',
      shareFailed: 'Sharing failed.',
      close: 'Close sharing',
      back: 'Back',
    },
    send: {
      title: 'Send to a friend',
      friendsLoading: 'Loading friends…',
      friendsFailed: 'Could not load friends.',
      noFriendsTitle: 'No friends yet',
      noFriendsBody:
        'Follow people on their profile. You can send to anyone you follow or who follows you.',
      relation: (following: boolean, followsYou: boolean): string =>
        following && followsYou
          ? 'You follow each other'
          : following
            ? 'You follow'
            : 'Follows you',
      messageLabel: 'Message (optional)',
      messagePlaceholder: 'Listen to this!',
      submit: (count: number) =>
        count <= 1 ? 'Send' : `Send to ${count}`,
      sent: (count: number) =>
        count === 1 ? 'Sent.' : `Sent to ${count} people.`,
      failed: 'Sending failed.',
      unnamed: (id: number) => `Account #${id}`,
    },
    inbox: {
      title: 'Sent to you',
      summary: 'Tracks, albums and playlists from friends',
      unreadSummary: (count: number) =>
        count === 1 ? '1 new recommendation' : `${count} new recommendations`,
      empty: 'Nothing received yet',
      emptyBody: 'When someone sends you music, it shows up here.',
      loading: 'Loading what was sent to you…',
      loadFailed: 'Could not load your inbox.',
      markReadFailed: 'Could not mark as read.',
      openFailed: 'Could not open this item.',
      close: 'Close Sent to you',
      from: (name: string) => `from ${name}`,
      kindTrack: 'Track',
      kindAlbum: 'Album',
      kindPlaylist: 'Playlist',
      unread: 'New',
      playLabel: (title: string, name: string) => `Play ${title}, sent by ${name}`,
      openLabel: (title: string, name: string) => `Open ${title}, sent by ${name}`,
    },
    notifications: {
      label: 'Notify me about recommendations from friends',
      hint: 'About every 30 minutes the app checks whether friends sent you music and notifies you about each new recommendation.',
      saveFailed: 'The setting could not be saved on this device.',
      loadFailed: 'The setting could not be read.',
      channelName: 'From friends',
      channelDescription: 'Tracks, albums and playlists friends send you.',
      notificationTitle: (name: string, title: string) => `${name} sent you ${title}`,
      summaryTitle: (count: number) =>
        count === 1 ? '1 new recommendation from friends' : `${count} new recommendations from friends`,
      markReadFailed: 'Could not mark the recommendation as read.',
    },
    avatar: {
      openProfileUnread: (count: number) =>
        count === 1
          ? 'Open profile, 1 new recommendation'
          : `Open profile, ${count} new recommendations`,
    },
    follow: {
      follow: 'Follow',
      following: 'Following',
      followLabel: (name: string) => `Follow ${name}`,
      unfollowLabel: (name: string) => `Unfollow ${name}`,
      failed: 'Could not update follow.',
    },
  },
} satisfies Record<AppLocale, object>;

type SendToFriendStrings = (typeof catalogs)['de'];

// Same lookup as wave2Strings: resolves the active locale on every access and
// stays importable when a test mocks '../localization' without this catalog.
function currentLocale(): AppLocale {
  const candidate = (localization as { activeLocale?: unknown }).activeLocale;
  return candidate === 'en' ? 'en' : 'de';
}

export const sendToFriendStrings: SendToFriendStrings = new Proxy({} as SendToFriendStrings, {
  get(_target, property) {
    return Reflect.get(catalogs[currentLocale()], property);
  },
});
