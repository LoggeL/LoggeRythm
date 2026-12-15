import type { Track } from '../api/types';
import { WifiOnlyDownloadError } from './downloadSettings';

export type WifiDownload =
  | { kind: 'playlist'; scope: string; id: number }
  | { kind: 'track'; scope: string; track: Track }
  | { kind: 'collection'; scope: string; tracks: readonly Track[]; id: string | number };

export async function downloadOrQueue(
  job: WifiDownload,
  start: () => Promise<void>,
): Promise<'queued' | 'downloaded'> {
  try {
    await start();
    return 'downloaded';
  } catch (error) {
    if (!(error instanceof WifiOnlyDownloadError) &&
        (error as { code?: unknown } | null)?.code !== 'wifi-required') throw error;
  }
  const { enqueueWifiDownload } = await import('../player/nativeAudioCraft');
  const { ToastAndroid } = await import('react-native');
  const { strings } = await import('../localization');
  if (!await enqueueWifiDownload(JSON.stringify(job))) throw new Error('Wi-Fi queue rejected download');
  ToastAndroid.show(strings.profile.wifiDownloadQueued, ToastAndroid.LONG);
  return 'queued';
}
