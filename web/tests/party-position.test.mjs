import assert from "node:assert/strict";
import test from "node:test";

const { expectedPartyPosition } = await import("../src/lib/partyPosition.ts");

const base = {
  is_playing: true,
  position_sec: 10,
  playback_updated_at: "2026-12-01T12:00:00+00:00",
  server_time: "2026-12-01T12:03:00+00:00",
};

test("a playing baseline minutes old is extrapolated, not sent back raw", () => {
  const receivedAt = 1_000_000;
  // Frame arrived 3 min after the baseline; the guest taps pause 2 s later.
  assert.equal(expectedPartyPosition(base, receivedAt + 2_000, receivedAt), 10 + 180 + 2);
});

test("extrapolation uses server time, so a skewed browser clock does not shift it", () => {
  // Browser clock is hours off: only the time since receipt counts.
  const receivedAt = Date.parse("2026-12-01T09:00:00Z");
  assert.equal(expectedPartyPosition(base, receivedAt + 500, receivedAt), 190.5);
});

test("a paused party keeps its exact stored position", () => {
  const paused = { ...base, is_playing: false, position_sec: 42 };
  assert.equal(expectedPartyPosition(paused, 9_999_999, 0), 42);
  assert.equal(expectedPartyPosition({ ...base, playback_updated_at: null }, 5_000, 0), 10);
});

test("a missing or broken timestamp fails loudly instead of rewinding", () => {
  assert.throws(() => expectedPartyPosition({ ...base, server_time: "" }, 0, 0), /server_time/);
  assert.throws(() => expectedPartyPosition({ ...base, server_time: undefined }, 0, 0), /server_time/);
  assert.throws(
    () => expectedPartyPosition({ ...base, playback_updated_at: "nope" }, 0, 0),
    /playback_updated_at "nope" is not a date/,
  );
});
