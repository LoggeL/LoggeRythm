import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSendRequest,
  decodeFriends,
  decodeInbox,
  decodeUnreadCount,
  friendName,
  friendRelation,
  inboxEntryHref,
  newestInboxId,
  sendSubmitLabel,
  socialKeys,
  sentToast,
  unreadLabel,
} from "../src/lib/sendToFriend.ts";
import { shouldRemoveQueryForUserChange } from "../src/lib/queryPersistence.ts";

const track = { id: "123", title: "Über den Wolken", artist: "Reinhard Mey", album: "Wie vor Jahr und Tag", cover: "https://cdn/x.jpg", duration_sec: 200 };

test("a track request carries the full track, trimmed message and multi-artist credit", () => {
  const request = buildSendRequest(
    { kind: "track", track: { ...track, artists: [{ id: 1, name: "Reinhard Mey" }, { id: 2, name: "Gast" }] } },
    [4, 7],
    "  Hör dir das an!  ",
  );
  assert.deepEqual(request.recipient_ids, [4, 7]);
  assert.equal(request.item_type, "track");
  assert.equal(request.item_id, "123");
  assert.equal(request.subtitle, "Reinhard Mey, Gast");
  assert.equal(request.cover_url, "https://cdn/x.jpg");
  assert.equal(request.message, "Hör dir das an!");
  assert.equal(request.track.title, "Über den Wolken");
});

test("album and playlist requests have no track, numeric ids and drop an empty message", () => {
  const album = buildSendRequest({ kind: "album", albumId: 302127, title: "Discovery", artist: "Daft Punk", cover: "" }, [2], "   ");
  assert.equal(album.item_type, "album");
  assert.equal(album.item_id, "302127");
  assert.equal(album.track, null);
  assert.equal(album.cover_url, null);
  assert.equal(album.message, null);
  const playlist = buildSendRequest({ kind: "playlist", playlistId: "42", title: "Sommer", owner: "Jo", cover: null }, [2], "");
  assert.equal(playlist.item_id, "42");
  assert.equal(playlist.subtitle, "Jo");
});

test("building a request fails loudly instead of sending something broken", () => {
  assert.throws(() => buildSendRequest({ kind: "track", track }, [], ""), /Empfänger/);
  assert.throws(() => buildSendRequest({ kind: "album", albumId: "abc", title: "x", artist: "y", cover: null }, [1], ""), /ungültiger ID/);
  assert.throws(() => buildSendRequest({ kind: "track", track }, Array.from({ length: 21 }, (_, i) => i + 1), ""), /Höchstens 20/);
  assert.throws(() => buildSendRequest({ kind: "track", track }, [1], "x".repeat(281)), /280/);
});

test("friends and inbox decode the wire shape and reject drift", () => {
  const friends = decodeFriends([{ id: 3, display_name: null, avatar_url: null, following: true, follows_you: false }]);
  assert.equal(friendName(friends[0]), "Konto #3");
  assert.equal(friendRelation(friends[0]), "Du folgst");
  assert.equal(friendRelation({ following: true, follows_you: true }), "Ihr folgt euch");
  assert.equal(friendRelation({ following: false, follows_you: true }), "Folgt dir");
  assert.throws(() => decodeFriends([{ id: 3, following: "yes", follows_you: false }]), /following/);

  const inbox = decodeInbox({
    unread_count: 1,
    items: [
      { id: 9, sender: { id: 3, display_name: "Jo" }, item_type: "track", item_id: "123", title: "T", subtitle: "A", track, message: null, created_at: "2026-12-01T10:00:00Z", read: false },
      { id: 8, sender: { id: 3, display_name: "Jo" }, item_type: "playlist", item_id: "42", title: "P", subtitle: "", cover_url: null, message: "Hi", created_at: "2026-12-01T09:00:00Z", read: true },
    ],
  });
  assert.equal(inbox.items[0].track.id, "123");
  assert.equal(inbox.items[1].message, "Hi");
  assert.equal(inboxEntryHref(inbox.items[0]), null);
  assert.equal(inboxEntryHref(inbox.items[1]), "/playlist/42");
  assert.equal(inboxEntryHref({ id: 1, item_type: "album", item_id: "77" }), "/album/77");
  assert.throws(
    () => decodeInbox({ unread_count: 0, items: [{ id: 1, sender: { id: 2 }, item_type: "track", item_id: "1", title: "", subtitle: "", created_at: "", read: false }] }),
    /track fehlt/,
  );
  assert.throws(() => decodeInbox({ unread_count: 0, items: [{ id: 1, sender: { id: 2 }, item_type: "video" }] }), /item_type/);
  assert.equal(decodeUnreadCount({ unread_count: 4 }), 4);
  assert.throws(() => decodeUnreadCount({ unread_count: -1 }), /unread_count/);
});

test("German copy pluralizes counts", () => {
  assert.equal(sendSubmitLabel(1), "Senden");
  assert.equal(sendSubmitLabel(3), "An 3 senden");
  assert.equal(sentToast(1), "Gesendet.");
  assert.equal(sentToast(2), "An 2 Personen gesendet.");
  assert.equal(unreadLabel(1), "1 neue Empfehlung");
  assert.equal(unreadLabel(5), "5 neue Empfehlungen");
});

test("friends, inbox and unread count are removed on logout and on account change", () => {
  // Regression: the unscoped social root survived logout/login, so the next account saw the
  // previous account's inbox, unread badge and friends.
  for (const key of Object.values(socialKeys)) {
    assert.equal(shouldRemoveQueryForUserChange(key), true, `logout keeps ${JSON.stringify(key)}`);
    assert.equal(shouldRemoveQueryForUserChange(key, "user-b"), true, `switch keeps ${JSON.stringify(key)}`);
  }
});

test("mark all read targets the newest listed item", () => {
  assert.equal(newestInboxId([{ id: 4 }, { id: 9 }, { id: 7 }]), 9);
  assert.equal(newestInboxId([]), null);
});
