import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryCachePersistenceReporter, redactedQueryKeyLabel } from './queryCacheDiagnostics';
import { MAX_PERSISTED_QUERY_CACHE_CHARS } from './queryPersistence';

const mocks = vi.hoisted(() => ({
  record: vi.fn(async () => true),
}));

vi.mock('../player/nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.record }));

describe('query cache diagnostics', () => {
  const scope = 'https://music.example.test::user:7';

  beforeEach(() => {
    mocks.record.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('records oversized entries in the outbox without the account scope', () => {
    queryCachePersistenceReporter(scope).oversizedEntry({
      queryKey: ['music', 'library', scope, 'likes'],
      chars: 700_000,
    });
    expect(mocks.record).toHaveBeenCalledWith('query-cache-entry-oversized', {
      query_key: '["music","library","<account>","likes"]',
      chars: 700_000,
      budget_chars: MAX_PERSISTED_QUERY_CACHE_CHARS,
    });
  });

  it('records write failures as a short single-line message', () => {
    queryCachePersistenceReporter(scope).writeFailed(new Error('disk\nfull'));
    expect(mocks.record).toHaveBeenCalledWith('query-cache-write-failed', { error: 'Error: disk full' });
  });

  it('keeps labels within the server detail limit', () => {
    expect(redactedQueryKeyLabel(['music', 'x'.repeat(400)], scope).length).toBeLessThanOrEqual(160);
  });
});
