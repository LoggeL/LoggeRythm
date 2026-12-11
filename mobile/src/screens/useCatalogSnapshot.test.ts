import { describe, expect, it, vi } from 'vitest';
import { useReleasesSnapshot } from './useCatalogSnapshot';

type StaleTime = (query: { state: { data?: { missing?: string[] } } }) => number;
const captured = vi.hoisted(() => ({ staleTime: null as unknown }));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
  useMutation: () => ({}),
  useQuery: (options: { staleTime: unknown }) => {
    captured.staleTime = options.staleTime;
    return { data: undefined, error: null, isPending: true };
  },
}));
vi.mock('../api/endpoints', () => ({ getRadarState: vi.fn(), getReleasesState: vi.fn() }));
vi.mock('../data/queryKeys', () => ({ queryKeys: { catalog: { root: () => ['catalog'] } } }));

describe('useCatalogSnapshot freshness', () => {
  it('keeps a complete snapshot for an hour and an incomplete one for five minutes', () => {
    useReleasesSnapshot();
    const staleTime = captured.staleTime as StaleTime;
    expect(staleTime({ state: {} })).toBe(60 * 60_000);
    expect(staleTime({ state: { data: { missing: [] } } })).toBe(60 * 60_000);
    expect(staleTime({ state: { data: { missing: ['A'] } } })).toBe(5 * 60_000);
  });
});
