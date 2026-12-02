import assert from "node:assert/strict";
import test from "node:test";

const { privateSessionRemainingLabel, privateSessionRemainingMs } = await import(
  new URL("../src/lib/privateSession.ts", import.meta.url).href
);

test("remaining time counts down to the server expiry and ends on its own", () => {
  const until = "2026-12-02T18:00:00+00:00";
  const untilMs = Date.parse(until);
  assert.equal(privateSessionRemainingMs(until, untilMs - 60_000), 60_000);
  assert.equal(privateSessionRemainingMs(until, untilMs), null);
  assert.equal(privateSessionRemainingMs(null, 0), null);
});

test("an unparseable expiry fails loudly", () => {
  assert.throws(() => privateSessionRemainingMs("bald", 0), /private_session_until is not a date-time: bald/);
});

test("labels round up to whole minutes", () => {
  assert.equal(privateSessionRemainingLabel(6 * 3_600_000), "endet in 6 Std. 0 Min.");
  assert.equal(privateSessionRemainingLabel(5 * 3_600_000 + 12 * 60_000 - 1), "endet in 5 Std. 12 Min.");
  assert.equal(privateSessionRemainingLabel(1), "endet in 1 Min.");
});
