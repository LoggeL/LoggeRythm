import { describe, expect, it, vi } from 'vitest';
import type { DaypartMix, HomeShelf, Track } from '../../api/types';
import type { HomeFeedSection } from '../../screens/useHomeFeed';
import { daypartRailShelves } from '../../data/daypart';
import { mergeForYouSources, withOfflineMixSource, type ForYouSource } from './forYouMixes';

const track = { id: 't1' } as unknown as Track;

function shelf(key: string, tracks: Track[] = [track]): HomeShelf {
  return { key, title: key, subtitle: '', cover: '', tracks };
}

function section(
  data: HomeShelf[] | undefined,
  overrides: Partial<HomeFeedSection<HomeShelf[]>['state']> = {},
): HomeFeedSection<HomeShelf[]> {
  return {
    data,
    state: {
      hasData: data !== undefined,
      pending: data === undefined,
      fetching: false,
      fetchStatus: 'idle',
      stale: false,
      error: null,
      onRetry: vi.fn(),
      ...overrides,
    },
  };
}

function sources(personal: HomeFeedSection<HomeShelf[]>, mixes: HomeFeedSection<HomeShelf[]>): ForYouSource[] {
  return [
    { id: 'personal-mixes', label: 'Personal', section: personal },
    { id: 'mixes', label: 'Mixes', section: mixes },
  ];
}

function daypartMix(overrides: Partial<DaypartMix> = {}): DaypartMix {
  const available = overrides.available ?? true;
  return {
    key: 'daypart',
    title: 'Dein Freitagabend',
    subtitle: available ? 'Mit A, B und mehr' : '',
    cover: '',
    tracks: available ? [track] : [],
    available,
    reason: available ? null : 'Zu wenig Hörverlauf für diese Tageszeit',
    daypart: 'evening',
    weekday: 5,
    day_class: 'weekday',
    valid_until: '2026-12-04T22:00:00+01:00',
    ...overrides,
  };
}

const offline = Object.assign(new Error('offline'), { status: 0 });
const failure = new Error('500');

describe('mergeForYouSources', () => {
  it('puts the personal mixes first and drops duplicate and unplayable shelves', () => {
    const rail = mergeForYouSources(sources(
      section([shelf('on-repeat'), shelf('forgotten-favorites'), shelf('silent', [])]),
      section([shelf('daily'), shelf('on-repeat')]),
    ));
    expect(rail.shelves.map((item) => item.key)).toEqual(['on-repeat', 'forgotten-favorites', 'daily']);
    expect(rail.state).toMatchObject({ hasData: true, error: null, fetchStatus: 'idle' });
    expect(rail.empty).toBe(false);
    expect(rail.failed).toEqual([]);
  });

  it('shows the skeleton while nothing is there and a source still loads', () => {
    const rail = mergeForYouSources(sources(section(undefined, { fetching: true }), section([])));
    expect(rail.state).toMatchObject({ hasData: false, error: null, fetchStatus: 'fetching' });
  });

  it('marks the header as refreshing while one source still loads behind content', () => {
    const rail = mergeForYouSources(sources(section(undefined, { fetching: true }), section([shelf('daily')])));
    expect(rail.shelves.map((item) => item.key)).toEqual(['daily']);
    expect(rail.state).toMatchObject({ hasData: true, fetching: true, error: null });
    expect(rail.failed).toEqual([]);
  });

  it('keeps a failed source visible next to the other source\'s cards', () => {
    const personal = section(undefined, { error: failure });
    const rail = mergeForYouSources(sources(personal, section([shelf('daily')])));
    expect(rail.shelves.map((item) => item.key)).toEqual(['daily']);
    expect(rail.failed.map((source) => source.id)).toEqual(['personal-mixes']);
    expect(rail.state.error).toBeNull();
    rail.state.onRetry();
    expect(personal.state.onRetry).toHaveBeenCalledOnce();
  });

  it('shows the rail error when nothing loaded, offline only if every failure is offline', () => {
    const mixed = mergeForYouSources(sources(
      section(undefined, { error: offline }),
      section(undefined, { error: failure }),
    ));
    expect(mixed.state).toMatchObject({ hasData: false, error: failure });

    const allOffline = mergeForYouSources(sources(
      section(undefined, { error: offline }),
      section(undefined, { fetchStatus: 'paused' }),
    ));
    expect(allOffline.state.hasData).toBe(false);
    expect(allOffline.state.error).toBe(offline);
  });

  it('does not hide a failed source behind an empty successful one', () => {
    const rail = mergeForYouSources(sources(section([]), section(undefined, { error: failure })));
    expect(rail.state).toMatchObject({ hasData: false, error: failure });
    expect(rail.empty).toBe(false);
  });

  it('turns a refresh failure of shown content into the rail\'s cached notice', () => {
    const rail = mergeForYouSources(sources(
      section([shelf('on-repeat')], { error: failure }),
      section([shelf('daily')]),
    ));
    expect(rail.state).toMatchObject({ hasData: true, error: failure });
    expect(rail.failed).toEqual([]);
  });

  it('is empty only when every source loaded without playable shelves', () => {
    const rail = mergeForYouSources(sources(section([]), section([shelf('silent', [])])));
    expect(rail.empty).toBe(true);
    expect(rail.state.hasData).toBe(true);
  });
});

describe('Tagesmix source', () => {
  function withDaypart(
    daypart: HomeFeedSection<HomeShelf[]>,
    personal: HomeFeedSection<HomeShelf[]>,
    mixes: HomeFeedSection<HomeShelf[]>,
  ): ForYouSource[] {
    return [{ id: 'daypart-mix', label: 'Daypart', section: daypart }, ...sources(personal, mixes)];
  }

  it('puts the Tagesmix first in the rail', () => {
    const rail = mergeForYouSources(withDaypart(
      section([shelf('daypart')]),
      section([shelf('on-repeat')]),
      section([shelf('weekly')]),
    ));
    expect(rail.shelves.map((item) => item.key)).toEqual(['daypart', 'on-repeat', 'weekly']);
  });

  it('gives a failed Tagesmix its own notice while the other mixes stay', () => {
    const daypart = section(undefined, { pending: false, error: failure });
    const rail = mergeForYouSources(withDaypart(daypart, section([shelf('on-repeat')]), section([shelf('weekly')])));
    expect(rail.shelves.map((item) => item.key)).toEqual(['on-repeat', 'weekly']);
    expect(rail.failed.map((source) => source.id)).toEqual(['daypart-mix']);
    expect(rail.state.error).toBeNull();
    rail.state.onRetry();
    expect(daypart.state.onRetry).toHaveBeenCalledOnce();
  });

  it('shows no card for an unavailable Tagesmix and no failure either', () => {
    const rail = mergeForYouSources(withDaypart(
      section(daypartRailShelves(daypartMix({ available: false }))),
      section([shelf('on-repeat')]),
      section([]),
    ));
    expect(rail.shelves.map((item) => item.key)).toEqual(['on-repeat']);
    expect(rail.failed).toEqual([]);
  });
});

describe('withOfflineMixSource', () => {
  it('adds the kept mixes when every remote source is offline, keeping their notices', () => {
    const remote = sources(
      section(undefined, { pending: false, error: offline }),
      section(undefined, { pending: false, fetchStatus: 'paused' }),
    );
    const rail = mergeForYouSources(withOfflineMixSource(remote, [shelf('on-repeat')], 'Offline'));
    expect(rail.shelves.map((item) => item.key)).toEqual(['on-repeat']);
    expect(rail.failed.map((source) => source.id)).toEqual(['personal-mixes', 'mixes']);
  });

  it('leaves the rail alone with remote content, a real failure or nothing kept', () => {
    const loaded = sources(section([shelf('daily')]), section(undefined, { pending: false, error: offline }));
    expect(withOfflineMixSource(loaded, [shelf('on-repeat')], 'Offline')).toHaveLength(2);
    const broken = sources(
      section(undefined, { pending: false, error: failure }),
      section(undefined, { pending: false, error: offline }),
    );
    expect(withOfflineMixSource(broken, [shelf('on-repeat')], 'Offline')).toHaveLength(2);
    const offlineOnly = sources(
      section(undefined, { pending: false, error: offline }),
      section(undefined, { pending: false, error: offline }),
    );
    expect(withOfflineMixSource(offlineOnly, [], 'Offline')).toHaveLength(2);
  });
});
