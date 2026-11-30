import assert from "node:assert/strict";
import test from "node:test";
import { compileInto } from "./support/compile.mjs";

const stubs = {};
await compileInto(
  stubs,
  [
    ["./authRedirect", "src/lib/authRedirect.ts"],
    ["googleAuth", "src/lib/googleAuth.ts"],
  ],
  "googleAuth",
);

const {
  buildGoogleAuthStartHref,
  googleOAuthErrorMessage,
  googleLinkErrorMessage,
  readGoogleLinkReturn,
  handleGoogleLinkReturn,
  GOOGLE_LINK_START_HREF,
  GOOGLE_LINK_RETURN_PARAMS,
} = await import(stubs.googleAuth);

test("buildGoogleAuthStartHref builds relative start URLs with safe next paths and invites", () => {
  assert.equal(
    buildGoogleAuthStartHref({ origin: "/login" }),
    "/api/auth/google/start?origin=%2Flogin",
  );
  assert.equal(
    buildGoogleAuthStartHref({ origin: "/login", nextPath: "/" }),
    "/api/auth/google/start?origin=%2Flogin",
  );
  assert.equal(
    buildGoogleAuthStartHref({
      origin: "/register",
      nextPath: "/library?tab=playlists",
      invite: " ABC12345 ",
    }),
    "/api/auth/google/start?origin=%2Fregister&next=%2Flibrary%3Ftab%3Dplaylists&invite=ABC12345",
  );
});

test("buildGoogleAuthStartHref strips unsafe next paths", () => {
  for (const unsafe of [
    "https://evil.example/steal",
    "//evil.example/steal",
    "/\\evil.example",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
  ]) {
    assert.equal(
      buildGoogleAuthStartHref({ origin: "/login", nextPath: unsafe }),
      "/api/auth/google/start?origin=%2Flogin",
    );
  }
});

test("googleOAuthErrorMessage maps known errors and surfaces unknown codes loudly", () => {
  assert.equal(googleOAuthErrorMessage(null), null);
  assert.equal(googleOAuthErrorMessage(undefined), null);
  assert.equal(googleOAuthErrorMessage("   "), null);

  for (const code of [
    "access_denied",
    "invalid_state",
    "invalid_invite",
    "google_email_unverified",
    "google_account_conflict",
    "google_exchange_failed",
    "google_invalid_token",
    "google_auth_failed",
    "not_configured",
    "google_link_required",
    "google_account_in_use",
    "google_already_linked",
  ]) {
    const message = googleOAuthErrorMessage(code);
    assert.ok(message && message.length > 0, `Missing message for ${code}`);
  }

  const unknown = googleOAuthErrorMessage("unexpected_upstream_code");
  assert.ok(unknown && unknown.includes("unexpected_upstream_code"));
});

test("googleOAuthErrorMessage tells existing accounts to sign in and link Google in the profile", () => {
  const message = googleOAuthErrorMessage("google_link_required");
  assert.match(message, /bereits ein Konto/);
  assert.match(message, /Passwort oder Passkey/);
  assert.match(message, /Profil/);
  assert.ok(!message.includes("google_link_required"));
  assert.match(googleOAuthErrorMessage("google_account_in_use"), /anderen Konto verknüpft/);
  assert.match(googleOAuthErrorMessage("google_already_linked"), /anderen Google-Konto verknüpft/);
});

test("googleLinkErrorMessage words errors for the profile link flow", () => {
  assert.match(googleLinkErrorMessage("access_denied"), /Verknüpfung mit Google wurde abgebrochen/);
  assert.match(googleLinkErrorMessage("invalid_state"), /anderen Sitzung/);
  assert.equal(googleLinkErrorMessage("google_account_in_use"), googleOAuthErrorMessage("google_account_in_use"));
  assert.equal(googleLinkErrorMessage(" google_already_linked "), googleOAuthErrorMessage("google_already_linked"));
  assert.equal(googleLinkErrorMessage("google_email_unverified"), googleOAuthErrorMessage("google_email_unverified"));
  assert.equal(googleLinkErrorMessage("brand_new_code"), "Google-Verknüpfung fehlgeschlagen (brand_new_code).");
  assert.throws(() => googleLinkErrorMessage("  "), /Fehlercode/);
});

test("readGoogleLinkReturn reads the link flow's return to /account", () => {
  assert.equal(GOOGLE_LINK_START_HREF, "/api/auth/google/link/start");
  assert.deepEqual([...GOOGLE_LINK_RETURN_PARAMS], ["google_linked", "oauth_error"]);

  assert.equal(readGoogleLinkReturn(new URLSearchParams("")), null);
  assert.equal(readGoogleLinkReturn(new URLSearchParams("tab=profile")), null);

  const linked = readGoogleLinkReturn(new URLSearchParams("google_linked=1"));
  assert.equal(linked.ok, true);
  assert.match(linked.message, /verknüpft/);

  assert.deepEqual(readGoogleLinkReturn(new URLSearchParams("oauth_error=google_account_in_use")), {
    ok: false,
    message: googleLinkErrorMessage("google_account_in_use"),
  });
  assert.deepEqual(readGoogleLinkReturn(new URLSearchParams("tab=stats&oauth_error=invalid_state")), {
    ok: false,
    message: googleLinkErrorMessage("invalid_state"),
  });
});

test("readGoogleLinkReturn never turns an unexpected return into a success", () => {
  const blank = readGoogleLinkReturn(new URLSearchParams("oauth_error="));
  assert.equal(blank.ok, false);
  assert.match(blank.message, /keinen Fehlercode/);

  const odd = readGoogleLinkReturn(new URLSearchParams("google_linked=yes"));
  assert.equal(odd.ok, false);
  assert.match(odd.message, /google_linked=yes/);

  const both = readGoogleLinkReturn(new URLSearchParams("google_linked=1&oauth_error=google_already_linked"));
  assert.deepEqual(both, { ok: false, message: googleLinkErrorMessage("google_already_linked") });
});

function recordEffects() {
  const calls = { success: [], invalidateMe: 0, replace: [] };
  return {
    calls,
    effects: {
      success: (message) => calls.success.push(message),
      invalidateMe: () => {
        calls.invalidateMe += 1;
      },
      replace: (href) => calls.replace.push(href),
    },
  };
}

test("handleGoogleLinkReturn confirms a link once, refreshes the user and cleans the URL", () => {
  const { calls, effects } = recordEffects();
  assert.equal(handleGoogleLinkReturn("google_linked=1", effects), true);
  assert.equal(calls.success.length, 1);
  assert.equal(calls.invalidateMe, 1);
  assert.deepEqual(calls.replace, ["/account?tab=profile"]);
});

test("handleGoogleLinkReturn never reports success for an error and keeps other parameters", () => {
  const { calls, effects } = recordEffects();
  assert.equal(handleGoogleLinkReturn("tab=stats&oauth_error=invalid_state&section=x", effects), true);
  assert.deepEqual(calls.success, []);
  assert.equal(calls.invalidateMe, 0);
  assert.deepEqual(calls.replace, ["/account?tab=profile&section=x"]);
});

test("handleGoogleLinkReturn leaves URLs without a link result alone", () => {
  const { calls, effects } = recordEffects();
  assert.equal(handleGoogleLinkReturn("tab=stats", effects), false);
  assert.deepEqual(calls, { success: [], invalidateMe: 0, replace: [] });
});
