import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { PlaylistFolder } from '../../api/types';
import { queryKeys } from '../../data/queryKeys';

const mocks = vi.hoisted(() => ({
  client: undefined as unknown as QueryClient,
  reorderPlaylistFolders: vi.fn(),
  reorderFolderPlaylists: vi.fn(),
}));

vi.mock('react', () => ({ useMemo: (factory: () => unknown) => factory() }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // The hook's mutations are exercised through their options, outside React.
  useMutation: (options: unknown) => options,
  useQuery: () => ({}),
  useQueryClient: () => mocks.client,
}));
vi.mock('../../data', async () => ({
  queryKeys: (await import('../../data/queryKeys')).queryKeys,
  musicQueries: { playlistFolders: () => ({}) },
  musicRepository: {
    reorderPlaylistFolders: mocks.reorderPlaylistFolders,
    reorderFolderPlaylists: mocks.reorderFolderPlaylists,
  },
}));
vi.mock('./autoBrowse', () => ({ refreshAutoBrowse: vi.fn() }));

// Called outside React on purpose: react-query and useMemo are mocked above.
const { usePlaylistFolders: buildFolderMutations } = await import('./usePlaylistFolders');

type MutationOptions<V> = {
  onMutate: (variables: V) => Promise<{ previous: PlaylistFolder[] }>;
  onError: (error: Error, variables: V, context: { previous: PlaylistFolder[] }) => Promise<void>;
};

const scope = 'account-7';
const folder = (id: number, playlistIds: number[]): PlaylistFolder => ({
  id,
  name: `F${id}`,
  position: id,
  playlist_ids: playlistIds,
  created_at: '2026-12-02T00:00:00',
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.client = client;
  const key = queryKeys.playlists.folders(scope);
  client.setQueryData(key, [folder(1, [10, 11, 12]), folder(2, [20])]);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const hook = buildFolderMutations(scope) as unknown as {
    reorderFolders: MutationOptions<readonly number[]>;
    reorderPlaylists: MutationOptions<{ folderId: number; playlistIds: readonly number[] }>;
  };
  return { client, key, invalidate, hook };
}

describe('usePlaylistFolders reorder failures', () => {
  it('restores the snapshot and refetches the folders when a playlist reorder is rejected', async () => {
    const { client, key, invalidate, hook } = setup();
    const variables = { folderId: 1, playlistIds: [12, 11, 10] };
    const context = await hook.reorderPlaylists.onMutate(variables);
    expect(client.getQueryData<PlaylistFolder[]>(key)?.[0].playlist_ids).toEqual([12, 11, 10]);

    await hook.reorderPlaylists.onError(new Error('400'), variables, context);

    expect(client.getQueryData<PlaylistFolder[]>(key)?.[0].playlist_ids).toEqual([10, 11, 12]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key, exact: true });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('restores the snapshot and refetches the folders when a folder reorder is rejected', async () => {
    const { client, key, invalidate, hook } = setup();
    const context = await hook.reorderFolders.onMutate([2, 1]);
    expect(client.getQueryData<PlaylistFolder[]>(key)?.map(({ id }) => id)).toEqual([2, 1]);

    await hook.reorderFolders.onError(new Error('400'), [2, 1], context);

    expect(client.getQueryData<PlaylistFolder[]>(key)?.map(({ id }) => id)).toEqual([1, 2]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key, exact: true });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
