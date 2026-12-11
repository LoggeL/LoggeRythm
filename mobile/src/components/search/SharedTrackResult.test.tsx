import { describe, expect, it, vi } from 'vitest';
import { byTestId } from '../../test/render';
import { SharedTrackResult } from './SharedTrackResult';

const mocks = vi.hoisted(() => ({ query: vi.fn(), lookup: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.query }));
vi.mock('../../data', () => ({ musicQueries: { track: mocks.lookup } }));
vi.mock('../ui', () => ({ SectionHeader: 'SectionHeader' }));
vi.mock('../track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('./SearchResults', () => ({ searchTrackRadioOccurrence: vi.fn() }));
vi.mock('./SearchRemoteStates', () => ({
  SearchErrorNotice: 'SearchErrorNotice', SearchLoadingStatus: 'SearchLoadingStatus',
}));

function render() {
  const props = {
    trackId: '52', onPlay: vi.fn(), onActions: vi.fn(), onOpenAlbum: vi.fn(), onOpenArtist: vi.fn(),
  };
  return { props, tree: SharedTrackResult(props) };
}

describe('shared recording', () => {
  it('uses the exact track ID and only plays when tapped', () => {
    const data = { id: '52', title: 'Echo', album: 'EP' };
    mocks.query.mockReturnValue({ data });
    const { props, tree } = render();
    expect(mocks.lookup).toHaveBeenCalledWith('52');
    const row = byTestId(tree, 'search-shared-track');
    expect(row.props).toMatchObject({ track: data, highlighted: true, showAlbumLabel: true });
    expect(props.onPlay).not.toHaveBeenCalled();
    (row.props.onActions as () => void)();
    expect(props.onActions).toHaveBeenCalledExactlyOnceWith(data);
    (row.props.onPlay as () => void)();
    expect(props.onPlay).toHaveBeenCalledExactlyOnceWith(data);
  });

  it('offers retry on failure and refuses to substitute another edition', () => {
    const refetch = vi.fn();
    mocks.query.mockReturnValue({ isError: true, refetch });
    (byTestId(render().tree, 'search-shared-track-error').props.onAction as () => void)();
    expect(refetch).toHaveBeenCalledOnce();
    mocks.query.mockReturnValue({ data: { id: '53' } });
    expect(() => render()).toThrow('different recording');
  });
});
