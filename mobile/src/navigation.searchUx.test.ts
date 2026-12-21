import { describe, expect, it } from 'vitest';
import { CommonActions, TabRouter } from '@react-navigation/routers';
import { navigateToSearch } from './navigationActions';

describe('native navigation search placement', () => {
  it('selects the Search tab while preserving the Home detail stack', () => {
    const router = TabRouter({ initialRouteName: 'HomeTab' });
    const config = {
      routeNames: ['HomeTab', 'DiscoverTab', 'SearchTab', 'LibraryTab'],
      routeParamList: {},
      routeGetIdList: {},
    };
    const initial = router.getInitialState(config);
    const home = {
      ...initial.routes[0],
      state: {
        index: 1,
        routes: [
          { name: 'Home' },
          { name: 'Album', params: { albumId: '123', title: 'Current album' } },
        ],
      },
    };
    const current = { ...initial, routes: [home, ...initial.routes.slice(1)] };
    let next = current;

    navigateToSearch({
      navigate: (route, params) => {
        expect(route).toBe('Tabs');
        const result = router.getStateForAction(
          current,
          CommonActions.navigate(params.screen, params.params),
          config,
        );
        expect(result).not.toBeNull();
        next = result as typeof current;
      },
    });

    expect(next.routes[next.index]).toMatchObject({
      name: 'SearchTab',
      params: { screen: 'Search' },
    });
    expect(next.routes[0]).toBe(home);
  });
});
