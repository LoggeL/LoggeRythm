import assert from "node:assert/strict";
import test from "node:test";
import { buildAuthHref, landingReturnPath, sanitizeNextPath } from "../src/lib/authRedirect.ts";

test("returning through login or registration keeps the search, filters and selected views", () => {
  for (const path of [
    "/search?q=nur+wegen&type=track&sort=dur-asc",
    "/search?q=O%27Connor+%26+%C3%96l+%2B+50%25",
    "/library?tab=liked",
    "/account?tab=admin&section=usage&range=week&user=12",
    "/wrapped?year=2025&mode=story&exponat=2&freeze=1",
    "/radio/tag/Pop%2FRock",
  ]) {
    const url = new URL(path, "https://example.test");
    const next = landingReturnPath(url.pathname, url.searchParams);
    for (const form of ["/login", "/register"]) {
      const link = new URL(buildAuthHref(form, next), url);
      assert.equal(link.searchParams.get("next"), path);
    }
  }
});

test("landing links forward only the view's own state and keep redirect validation", () => {
  const params = new URLSearchParams("q=one&q=two&tab=liked&code=secret&invite=abc&next=//example.test");
  assert.equal(landingReturnPath("/search", params), "/search?q=one");
  assert.equal(landingReturnPath("/library", params), "/library?tab=liked");
  assert.equal(landingReturnPath("/radio/liked", params), "/radio/liked");
  assert.equal(landingReturnPath("//example.test", params), null);
  assert.equal(landingReturnPath("/login", params), null);
});

test("sanitizeNextPath allows safe relative in-app paths", () => {
  assert.equal(sanitizeNextPath("/library?tab=playlists"), "/library?tab=playlists");
  assert.equal(
    sanitizeNextPath("/playlist/12-roadtrip?tab=tracks#top"),
    "/playlist/12-roadtrip?tab=tracks#top",
  );
  assert.equal(sanitizeNextPath("/"), "/");
});

test("sanitizeNextPath rejects external URLs, protocol-relative paths, backslashes, control chars, and auth loops", () => {
  for (const unsafe of [
    null,
    undefined,
    "",
    "   ",
    "https://evil.example/playlist/12-roadtrip",
    "http://evil.example",
    "//evil.example/playlist/12-roadtrip",
    "/\\evil.example",
    "javascript:alert(1)",
    "playlist/12-roadtrip",
    "/playlist/12-roadtrip\r\nSet-Cookie: x=1",
    "/login",
    "/login?next=/foo",
    "/register",
    "/forgot-password",
    "/reset-password",
  ]) {
    assert.equal(sanitizeNextPath(unsafe), null, `Expected rejection for: ${String(unsafe)}`);
  }
});

test("buildAuthHref appends encoded next path only when safe and non-root", () => {
  assert.equal(buildAuthHref("/login", null), "/login");
  assert.equal(buildAuthHref("/login", "/"), "/login");
  assert.equal(buildAuthHref("/login", "//evil.example"), "/login");
  assert.equal(
    buildAuthHref("/login", "/playlist/12-roadtrip"),
    "/login?next=%2Fplaylist%2F12-roadtrip",
  );
  assert.equal(
    buildAuthHref("/register", "/library?tab=playlists"),
    "/register?next=%2Flibrary%3Ftab%3Dplaylists",
  );
});
