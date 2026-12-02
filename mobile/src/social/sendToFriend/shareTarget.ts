import type { DeezerId, Track } from '../../api/types';
import { trackArtistLabel } from '../../api/trackArtists';
import { shareAlbum, sharePlaylist, shareTrack } from '../../share/outboundShare';
import type { SendItemRequest } from './api';

/** What the Teilen sheet shares: one track, album or LoggeRythm playlist. */
export type ShareTarget =
  | { kind: 'track'; track: Track }
  | { kind: 'album'; albumId: DeezerId; title: string; artist: string; cover: string | null }
  | { kind: 'playlist'; playlistId: number; title: string; owner: string; cover: string | null };

export interface ShareTargetSummary {
  title: string;
  subtitle: string;
  cover: string | null;
}

export function shareTargetSummary(target: ShareTarget): ShareTargetSummary {
  switch (target.kind) {
    case 'track':
      return {
        title: target.track.title,
        subtitle: trackArtistLabel(target.track),
        cover: target.track.cover.length > 0 ? target.track.cover : null,
      };
    case 'album':
      return { title: target.title, subtitle: target.artist, cover: target.cover };
    case 'playlist':
      return { title: target.title, subtitle: target.owner, cover: target.cover };
  }
}

/** The system share sheet with the item's web link (the previous single "Teilen" action). */
export function shareTargetLink(target: ShareTarget): Promise<void> {
  switch (target.kind) {
    case 'track':
      return shareTrack(target.track);
    case 'album':
      return shareAlbum(target.albumId, target.title, target.artist);
    case 'playlist':
      return sharePlaylist(target.playlistId, target.title);
  }
}

/** Build the inbox send request; the message is trimmed and dropped when empty. */
export function buildSendRequest(
  target: ShareTarget,
  recipientIds: readonly number[],
  message: string,
): SendItemRequest {
  if (recipientIds.length === 0) {
    throw new Error('Cannot send to a friend without at least one recipient');
  }
  const summary = shareTargetSummary(target);
  const trimmed = message.trim();
  const base = {
    recipient_ids: [...recipientIds],
    title: summary.title,
    subtitle: summary.subtitle,
    cover_url: summary.cover,
    message: trimmed.length > 0 ? trimmed : null,
  };
  switch (target.kind) {
    case 'track':
      return { ...base, item_type: 'track', item_id: String(target.track.id), track: target.track };
    case 'album': {
      const albumId = String(target.albumId).trim();
      if (!/^\d+$/u.test(albumId)) {
        throw new Error(`Cannot send album with invalid id "${albumId}"`);
      }
      return { ...base, item_type: 'album', item_id: albumId, track: null };
    }
    case 'playlist':
      if (!Number.isInteger(target.playlistId) || target.playlistId <= 0) {
        throw new Error(`Cannot send playlist with invalid id ${String(target.playlistId)}`);
      }
      return { ...base, item_type: 'playlist', item_id: String(target.playlistId), track: null };
  }
}
