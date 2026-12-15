import { captureSessionGuard, hasSession, hydrateApiBaseFromStoredSession } from '../api/client';
import { getPlaylist, me } from '../api/endpoints';
import { refreshOfflineAutoBrowse } from '../components/library/autoBrowse';
import { syncPlaylistWithManifest } from '../components/library/usePlaylistOffline';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data/queryClient';
import { finishWifiDownload } from '../player/nativeAudioCraft';
import { assertDownloadNetworkAllowed } from './downloadSettings';
import { downloadTrackForOffline, downloadTracksBatchForOffline } from './runtime';
import type { WifiDownload } from './wifiQueue';

async function resume(job: WifiDownload): Promise<void> {
  await hydrateApiBaseFromStoredSession();
  if (!await hasSession()) return;
  const current = await captureSessionGuard();
  await assertDownloadNetworkAllowed();
  const scope = musicCacheScope(getCurrentApiBase(), (await me()).id);
  if (!current() || scope !== job.scope) return;
  switch (job.kind) {
    case 'playlist': {
      const playlist = await getPlaylist(job.id);
      if (!current()) return;
      await syncPlaylistWithManifest(scope, playlist, current);
      break;
    }
    case 'track':
      await downloadTrackForOffline(scope, job.track);
      break;
    case 'collection':
      // Commit progress in small batches so a killed process only repeats unfinished work.
      for (let i = 0; i < job.tracks.length; i += 25) {
        if (!current()) return;
        await downloadTracksBatchForOffline(scope, job.id, job.tracks.slice(i, i + 25));
      }
      break;
    default:
      throw new Error('Unknown Wi-Fi download kind');
  }
  if (current()) await refreshOfflineAutoBrowse();
}

export async function runWifiDownload(data: { runId: string; snapshot: string }): Promise<void> {
  try {
    await resume(JSON.parse(data.snapshot) as WifiDownload);
  } catch (error) {
    await finishWifiDownload(data.runId, 'retry');
    throw error;
  }
  await finishWifiDownload(data.runId, 'done');
}
