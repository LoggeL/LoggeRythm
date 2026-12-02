import assert from "node:assert/strict";
import test from "node:test";
import {
  folderCountLabel,
  folderOfPlaylist,
  layoutPlaylistFolders,
  numericPlaylistId,
  withoutPlaylist,
} from "../src/lib/playlistFolders.ts";

const folder = (id, name, playlistIds) => ({
  id,
  name,
  position: id,
  playlist_ids: playlistIds,
  created_at: "2026-12-01T10:00:00Z",
});

const playlists = [
  { id: 1, name: "Roadtrip", track_count: 3 },
  { id: "2", name: "Laufen", track_count: 4 },
  { id: 3, name: "Yoga", track_count: 5 },
];

test("folders keep their playlists in folder order and leave the rest at the top level", () => {
  const layout = layoutPlaylistFolders(playlists, [folder(7, "Sport", [3, 2]), folder(8, "Leer", [])]);
  assert.deepEqual(
    layout.groups.map((group) => [group.folder.name, group.playlists.map((p) => p.name)]),
    [
      ["Sport", ["Yoga", "Laufen"]],
      ["Leer", []],
    ],
  );
  assert.deepEqual(layout.topLevel.map((p) => p.name), ["Roadtrip"]);
});

test("a folder naming a playlist outside the library fails loudly", () => {
  assert.throws(
    () => layoutPlaylistFolders(playlists, [folder(7, "Sport", [99])]),
    /Ordner „Sport“ enthält Playlist 99/,
  );
});

test("folder lookup, detaching and labels", () => {
  const folders = [folder(7, "Sport", [2, 3]), folder(8, "Chill", [1])];
  assert.equal(folderOfPlaylist(folders, 3)?.name, "Sport");
  assert.equal(folderOfPlaylist(folders, 42), null);
  assert.deepEqual(
    withoutPlaylist(folders, 3).map((f) => f.playlist_ids),
    [[2], [1]],
  );
  assert.equal(folderCountLabel(1), "1 Playlist");
  assert.equal(folderCountLabel(0), "0 Playlists");
});

test("only numeric library playlist ids can go into folders", () => {
  assert.equal(numericPlaylistId({ id: "12" }), 12);
  assert.equal(numericPlaylistId({ id: 5 }), 5);
  assert.throws(() => numericPlaylistId({ id: "deezer-abc" }), /keine Bibliotheks-Playlist/);
});
