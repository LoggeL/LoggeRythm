import assert from "node:assert/strict";
import test from "node:test";
import { decodeFriends, decodeSocialUser, socialKeys } from "../src/lib/sendToFriend.ts";
import { shouldRemoveQueryForUserChange } from "../src/lib/queryPersistence.ts";

test("friends and social users decode the wire shape and reject drift", () => {
  const user = decodeSocialUser({ id: 7, display_name: "Mina", avatar_url: null });
  assert.deepEqual(user, { id: 7, display_name: "Mina", avatar_url: null });

  const friends = decodeFriends([
    { id: 3, display_name: null, avatar_url: null, following: true, follows_you: false },
    { id: 4, display_name: "Jo", avatar_url: "https://cdn/jo.jpg", following: true, follows_you: true },
  ]);
  assert.equal(friends.length, 2);
  assert.equal(friends[0].id, 3);
  assert.equal(friends[0].display_name, null);
  assert.equal(friends[0].following, true);
  assert.equal(friends[0].follows_you, false);
  assert.equal(friends[1].display_name, "Jo");
  assert.equal(friends[1].avatar_url, "https://cdn/jo.jpg");

  assert.throws(() => decodeFriends([{ id: 3, following: "yes", follows_you: false }]), /following/);
  assert.throws(() => decodeFriends([{ id: 0, following: true, follows_you: false }]), /positive Konto-ID/);
  assert.throws(() => decodeFriends("not-an-array"), /Liste/);
});

test("friends query keys are evicted on logout and on account change", () => {
  for (const key of Object.values(socialKeys)) {
    assert.equal(shouldRemoveQueryForUserChange(key), true, `logout keeps ${JSON.stringify(key)}`);
    assert.equal(shouldRemoveQueryForUserChange(key, "user-b"), true, `switch keeps ${JSON.stringify(key)}`);
  }
});
