import assert from "node:assert/strict";
import test from "node:test";
import { createFramePacer } from "../src/lib/karaoke/framePacer.ts";

/** Runs 60 fps for `seconds` and returns the times (ms) that were drawn. */
function run(mustDraw, fromMs, seconds, frame) {
  const drawn = [];
  for (let i = 0; i < seconds * 60; i++) {
    const now = fromMs + (i * 1000) / 60;
    const { time, live = false } = frame(i);
    if (mustDraw(now, time, live)) drawn.push(now);
  }
  return drawn;
}

test("a playing song or a live microphone draws every frame", () => {
  const mustDraw = createFramePacer();
  assert.equal(run(mustDraw, 1000, 5, (i) => ({ time: i / 60, live: true })).length, 300);
  assert.equal(run(mustDraw, 6000, 5, () => ({ time: 5, live: true })).length, 300, "paused with a live microphone");
});

test("a paused stage lets effects fade, then redraws four times a second", () => {
  const mustDraw = createFramePacer();
  run(mustDraw, 1000, 1, (i) => ({ time: i / 60, live: true }));
  const settling = run(mustDraw, 2000, 1.4, () => ({ time: 1 }));
  assert.equal(settling.length, 84);
  const idle = run(mustDraw, 4000, 10, () => ({ time: 1 }));
  assert.ok(idle.length >= 36 && idle.length <= 41, `${idle.length} of 600 frames drawn`);
});

test("moving the playhead while paused is drawn at once", () => {
  const mustDraw = createFramePacer();
  run(mustDraw, 1000, 10, () => ({ time: 1 }));
  const [first] = run(mustDraw, 11_000, 0.5, (i) => ({ time: i < 5 ? 1 : 42 })).filter((now) => now >= 11_000 + 5000 / 60);
  assert.ok(first - (11_000 + 5000 / 60) < 1);
});
