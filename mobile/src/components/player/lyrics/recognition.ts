import type { LyricsResponse } from '../../../api/types';
import type { LyricsQueryState } from '../../../screens/lyricsModel';
import { wave2Strings } from '../../../localization/wave2Strings';

/** A queued response is a successful HTTP request, even between polls. */
export function recognitionState(
  task: Pick<LyricsQueryState, 'data' | 'error' | 'isFetching' | 'fetchStatus'>,
  offline: boolean,
): { recognition: string | null; taskError: unknown } {
  const job: LyricsResponse['transcription'] = task.data?.transcription;
  const taskError = task.error ?? (!task.isFetching && job?.state === 'failed' ? new Error(job.message) : null);
  const recognition = (() => {
    if (taskError || task.fetchStatus === 'paused' || offline) return null;
    if (job?.state === 'queued') return wave2Strings.lyrics.queued(job.position);
    if (job?.state !== 'processing') return null;
    return job.stage === 'separating' && job.stage_percent !== undefined
      ? wave2Strings.lyrics.separated(job.stage_percent)
      : wave2Strings.lyrics[job.stage];
  })();
  return { recognition, taskError };
}
