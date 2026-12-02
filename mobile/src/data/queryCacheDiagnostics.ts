import { recordBackgroundDiagnostic } from '../player/nativeAudioCraft';
import {
  MAX_PERSISTED_QUERY_CACHE_CHARS,
  type QueryCachePersistenceReporter,
} from './queryPersistence';

/** Server limit for one diagnostics detail string. */
const MAX_DETAIL_CHARS = 160;

function detailText(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length <= MAX_DETAIL_CHARS ? singleLine : `${singleLine.slice(0, MAX_DETAIL_CHARS - 1)}…`;
}

/** The query key without the account scope (an account id), for the diagnostics outbox. */
export function redactedQueryKeyLabel(queryKey: readonly unknown[], accountScope: string): string {
  return detailText(
    JSON.stringify(queryKey.map((part) => (part === accountScope ? '<account>' : part))),
  );
}

function record(code: string, detail: Record<string, string | number | boolean>): void {
  void recordBackgroundDiagnostic(code, detail).catch((error: unknown) => {
    // The outbox itself failed; logcat is all that is left.
    console.error(`[LoggeRythm] Could not record diagnostics event ${code}:`, error);
  });
}

/**
 * Debounced query cache writes run in the background, so their failures go to
 * the durable diagnostics outbox (and logcat), not to a toast.
 */
export function queryCachePersistenceReporter(accountScope: string): QueryCachePersistenceReporter {
  return {
    writeFailed(error) {
      console.error('[LoggeRythm] Failed to persist query cache:', error);
      record('query-cache-write-failed', {
        error: detailText(error instanceof Error ? `${error.name}: ${error.message}` : String(error)),
      });
    },
    oversizedEntry(entry) {
      console.error(
        `[LoggeRythm] Query ${JSON.stringify(entry.queryKey)} needs ${entry.chars} chars; `
          + `the offline query cache holds ${MAX_PERSISTED_QUERY_CACHE_CHARS}. It is not persisted.`,
      );
      record('query-cache-entry-oversized', {
        query_key: redactedQueryKeyLabel(entry.queryKey, accountScope),
        chars: entry.chars,
        budget_chars: MAX_PERSISTED_QUERY_CACHE_CHARS,
      });
    },
  };
}
