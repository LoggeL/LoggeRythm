import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaylistFolder, PlaylistSummary } from '../../api/types';
import { decodePlaylistFolders } from '../../api/decoders';

const mocks = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client', () => ({ apiRequest: mocks.apiRequest }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: vi.fn(),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(),
}));
vi.mock('../../data', () => ({ musicQueries: {}, musicRepository: {}, queryKeys: {} }));
vi.mock('./autoBrowse', () => ({ refreshAutoBrowse: vi.fn() }));

const {
  createPlaylistFolder,
  deletePlaylistFolder,
  movePlaylistToFolder,
  removePlaylistFromFolder,
  renamePlaylistFolder,
  reorderFolderPlaylists,
  reorderPlaylistFolders,
} = await import('../../api/endpoints');
const {
  applyFolderOrder,
  folderOfPlaylist,
  groupPlaylistsByFolder,
  mergeShownPlaylistOrder,
} = await import('./usePlaylistFolders');

function playlist(id: number): PlaylistSummary {
  return { id, name: `P${id}` } as PlaylistSummary;
}

function folder(id: number, playlistIds: number[]): PlaylistFolder {
  return { id, name: `F${id}`, position: id, playlist_ids: playlistIds, created_at: '2026-12-02T00:00:00' };
}

describe('playlist folders', () => {
  beforeEach(() => {
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockResolvedValue(undefined);
  });

  it('splits playlists into folders (in folder order) and the top level', () => {
    const grouped = groupPlaylistsByFolder(
      [playlist(1), playlist(2), playlist(3), playlist(4)],
      [folder(10, [3, 1]), folder(11, [])],
    );
    expect(grouped.folders.map((g) => [g.folder.id, g.playlists.map((p) => p.id)])).toEqual([
      [10, [3, 1]],
      [11, []],
    ]);
    expect(grouped.topLevel.map((p) => p.id)).toEqual([2, 4]);
    expect(folderOfPlaylist([folder(10, [3, 1])], 1)?.id).toBe(10);
    expect(folderOfPlaylist([folder(10, [3, 1])], 2)).toBeNull();
  });

  it('fails loudly when a playlist is filed twice', () => {
    expect(() =>
      groupPlaylistsByFolder([playlist(1)], [folder(10, [1]), folder(11, [1])]),
    ).toThrow('more than one folder');
    expect(() =>
      decodePlaylistFolders([
        { id: 1, name: 'A', position: 0, playlist_ids: [5], created_at: 'x' },
        { id: 2, name: 'B', position: 1, playlist_ids: [5], created_at: 'x' },
      ]),
    ).toThrow('more than one folder');
    expect(() =>
      decodePlaylistFolders([{ id: 1, name: 'A', position: 0, playlist_ids: ['5'], created_at: 'x' }]),
    ).toThrow();
  });

  it('builds the folder endpoint requests', () => {
    createPlaylistFolder('Chill');
    renamePlaylistFolder(3, 'Ruhig');
    deletePlaylistFolder(3);
    movePlaylistToFolder(3, 7);
    removePlaylistFromFolder(3, 7);
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/playlist-folders', {
      method: 'POST',
      body: { name: 'Chill' },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/playlist-folders/3', {
      method: 'PATCH',
      body: { name: 'Ruhig' },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(3, '/api/playlist-folders/3', {
      method: 'DELETE',
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(4, '/api/playlist-folders/3/playlists/7', {
      method: 'PUT',
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(5, '/api/playlist-folders/3/playlists/7', {
      method: 'DELETE',
      decode: expect.any(Function),
    });
  });

  it('builds the reorder requests', () => {
    reorderPlaylistFolders([2, 1]);
    reorderFolderPlaylists(3, [9, 7]);
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(1, '/api/playlist-folders/order', {
      method: 'PUT',
      body: { folder_ids: [2, 1] },
      decode: expect.any(Function),
    });
    expect(mocks.apiRequest).toHaveBeenNthCalledWith(2, '/api/playlist-folders/3/order', {
      method: 'PUT',
      body: { playlist_ids: [9, 7] },
      decode: expect.any(Function),
    });
  });

  it('applies a complete folder order and renumbers positions', () => {
    const ordered = applyFolderOrder([folder(10, []), folder(11, [1])], [11, 10]);
    expect(ordered.map((f) => [f.id, f.position])).toEqual([[11, 0], [10, 1]]);
    expect(() => applyFolderOrder([folder(10, []), folder(11, [])], [11])).toThrow('once');
    expect(() => applyFolderOrder([folder(10, []), folder(11, [])], [11, 11])).toThrow('once');
    expect(() => applyFolderOrder([folder(10, []), folder(11, [])], [11, 12])).toThrow('unknown');
  });

  it('keeps hidden playlists in their slots when the shown ones are reordered', () => {
    expect(mergeShownPlaylistOrder([1, 2, 3], [3, 1, 2])).toEqual([3, 1, 2]);
    // 2 is not in the loaded playlist list yet: it keeps the middle slot.
    expect(mergeShownPlaylistOrder([1, 2, 3], [3, 1])).toEqual([3, 2, 1]);
    expect(() => mergeShownPlaylistOrder([1, 2], [1, 1])).toThrow('twice');
    expect(() => mergeShownPlaylistOrder([1, 2], [4])).toThrow('not in this folder');
  });
});
