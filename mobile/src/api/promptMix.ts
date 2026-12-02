import { createPromptMix } from './endpoints';
import { ApiError } from './error';
import type { PromptMixResponse } from './types';

/** Server bounds for `POST /api/me/prompt-mix` (`prompt`, after trimming). */
export const PROMPT_MIX_MIN_LENGTH = 3;
export const PROMPT_MIX_MAX_LENGTH = 200;

export interface PromptMixVariables {
  prompt: string;
  /** Bypass the server's 6-hour cache and ask for a different selection. */
  reroll: boolean;
}

export function promptMixMutationKey(scope: string) {
  return ['music', 'mutation', scope, 'prompt-mix'] as const;
}

/**
 * „Mix beschreiben" is a user-initiated POST, so it is a mutation: the result
 * belongs to this screen visit and the shared mutation defaults never retry
 * (a 422/429 must not be repeated automatically).
 */
export function promptMixMutationOptions(scope: string) {
  return {
    mutationKey: promptMixMutationKey(scope),
    mutationFn: ({ prompt, reroll }: PromptMixVariables): Promise<PromptMixResponse> => {
      const trimmed = prompt.trim();
      if (trimmed.length < PROMPT_MIX_MIN_LENGTH || trimmed.length > PROMPT_MIX_MAX_LENGTH) {
        throw new Error(
          `Prompt mix prompt must be ${PROMPT_MIX_MIN_LENGTH}–${PROMPT_MIX_MAX_LENGTH} characters, got ${trimmed.length}`,
        );
      }
      return createPromptMix(trimmed, reroll);
    },
  };
}

/** The server's `detail` string of a failed request, or null when it has none. */
export function apiErrorDetail(error: ApiError): string | null {
  if (error.body.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(error.body);
  } catch {
    // Not JSON (e.g. a proxy page): the caller falls back to the full error message.
    return null;
  }
  if (parsed !== null && typeof parsed === 'object' && 'detail' in parsed) {
    const detail = (parsed as { detail: unknown }).detail;
    if (typeof detail === 'string' && detail.trim().length > 0) return detail.trim();
  }
  return null;
}
