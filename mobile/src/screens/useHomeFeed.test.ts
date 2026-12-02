import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homeFeedSection, useHomeFeed } from './useHomeFeed';

interface FakeQueryOptions {
  queryKey: string[];
  enabled: boolean;
}

const harness = vi.hoisted(() => ({
  options: [] as { queryKey: string[]; enabled: boolean }[],
  refetch: new Map<string, ReturnType<typeof vi.fn>>(),
  fetching: new Set<string>(),
  setRefreshing: vi.fn(),
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: <T,>(initial: T) => [initial, harness.setRefreshing],
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: FakeQueryOptions) => {
    harness.options.push(options);
    const name = options.queryKey[0];
    const refetch = vi.fn(async () => undefined);
    harness.refetch.set(name, refetch);
    return {
      data: options.enabled ? [name] : undefined,
      isPending: !options.enabled,
      isFetching: harness.fetching.has(name),
      fetchStatus: harness.fetching.has(name) ? 'fetching' : 'idle',
      isStale: false,
      error: null,
      refetch,
    };
  },
}));
vi.mock('./useCatalogSnapshot', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    useRadarSnapshot: (_scope: string, enabled: boolean) => useQuery({ queryKey: ['releaseRadar'], enabled }),
  };
});
vi.mock('./useHomeShelves', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  const names = { mixes: 'homeMixes', because: 'becauseYouListened' };
  return { useHomeShelves: (_scope: string, group: keyof typeof names, enabled: boolean) =>
    useQuery({ queryKey: [names[group]], enabled }) };
});
vi.mock('./useCurrentDaypart', () => ({
  useCurrentDaypart: () => ({ timeZone: 'Europe/Berlin', daypartId: '2026-12-04:evening' }),
}));
vi.mock('../data', () => {
  const query = (name: string) => (...args: unknown[]) => ({ queryKey: [name, ...args.map(String)] });
  return {
    musicQueries: {
      stats: query('stats'),
      personalMixes: query('personalMixes'),
      daypartMix: query('daypartMix'),
      homeMixes: query('homeMixes'),
      releaseRadar: query('releaseRadar'),
      becauseYouListened: query('becauseYouListened'),
      mood: query('mood'),
    },
  };
});

const PERSONAL = ['stats', 'daypartMix', 'personalMixes', 'homeMixes', 'releaseRadar', 'becauseYouListened'];
/** Entdecken owns these; Home must never load them. */
const DISCOVER_TAB_SOURCES = [
  'homeChartCollections',
  'charts',
  'newReleases',
  'publicPlaylists',
  'genres',
];

function enabledQueries(): string[] {
  return harness.options.filter((options) => options.enabled).map((options) => options.queryKey[0]);
}

function refetched(): string[] {
  return [...harness.refetch].filter(([, refetch]) => refetch.mock.calls.length > 0).map(([name]) => name);
}

describe('homeFeedSection', () => {
  it('maps a query to the section contract and passes the error through untouched', () => {
    const refetch = vi.fn(async () => undefined);
    const error = Object.assign(new Error('offline'), { status: 0 });
    const section = homeFeedSection({
      data: undefined,
      isPending: true,
      isFetching: false,
      fetchStatus: 'paused',
      isStale: true,
      error,
      refetch,
    });

    expect(section.data).toBeUndefined();
    expect(section.state).toMatchObject({
      hasData: false,
      pending: true,
      fetching: false,
      fetchStatus: 'paused',
      stale: true,
    });
    expect(section.state.error).toBe(error);
    section.state.onRetry();
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('treats a successful empty response as loaded data', () => {
    const section = homeFeedSection({
      data: [],
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
      isStale: false,
      error: null,
      refetch: vi.fn(async () => undefined),
    });
    expect(section.state.hasData).toBe(true);
  });
});

describe('useHomeFeed', () => {
  beforeEach(() => {
    harness.options.length = 0;
    harness.refetch.clear();
    harness.fetching.clear();
    harness.setRefreshing.mockClear();
  });

  it('loads and refreshes only the personal sources on the top view', () => {
    const feed = useHomeFeed('origin::user:7', null);

    expect(harness.options).toHaveLength(7);
    expect(enabledQueries()).toEqual(PERSONAL);
    for (const source of DISCOVER_TAB_SOURCES) {
      expect(harness.options.some((options) => options.queryKey[0] === source)).toBe(false);
    }
    expect(harness.options[0].queryKey).toEqual(['stats', 'origin::user:7']);
    expect(harness.options[1].queryKey).toEqual(['daypartMix', 'origin::user:7', 'Europe/Berlin', '2026-12-04:evening']);
    expect(feed.personalMixes.data).toEqual(['personalMixes']);
    expect(feed.mixes.data).toEqual(['homeMixes']);
    expect(feed.mood.state.hasData).toBe(false);
    expect(feed.refreshing).toBe(false);

    feed.refresh();
    expect(refetched()).toEqual(PERSONAL);
  });

  it('leaves offscreen discovery sources idle while the first rows load', () => {
    const feed = useHomeFeed('origin::user:7', null, false);
    expect(enabledQueries()).toEqual(['stats', 'daypartMix', 'personalMixes', 'homeMixes', 'releaseRadar']);
    feed.refresh();
    expect(refetched()).toEqual(['stats', 'daypartMix', 'personalMixes', 'homeMixes', 'releaseRadar']);
  });

  it('spins for a pull-to-refresh until every source has settled', async () => {
    const feed = useHomeFeed('origin::user:7', null);

    feed.refresh();
    expect(harness.setRefreshing.mock.calls).toEqual([[true]]);
    await vi.waitFor(() => {
      expect(harness.setRefreshing.mock.calls).toEqual([[true], [false]]);
    });
  });

  it('loads and refreshes only the mood rail while a mood is selected', () => {
    harness.fetching.add('mood');
    harness.fetching.add('stats');
    const feed = useHomeFeed('origin::user:7', 'chill');

    expect(enabledQueries()).toEqual(['mood']);
    expect(harness.options[6].queryKey).toEqual(['mood', 'chill']);
    // A background refetch (e.g. stats after a recorded play) is not a pull:
    // the spinner must not drop into the page by itself.
    expect(feed.refreshing).toBe(false);

    feed.refresh();
    expect(refetched()).toEqual(['mood']);
  });
});
