import assert from "node:assert/strict";
import test from "node:test";
import { PitchCoach } from "../src/lib/karaoke/pitchCoach.ts";
import { classifyPitchHit, KaraokeScorer } from "../src/lib/karaoke/scoring.ts";

function frame(sungMidi, octaveTolerant = true) {
  const comparison = sungMidi === null ? null : classifyPitchHit(sungMidi, 60, octaveTolerant);
  return {
    activeNoteIndex: 0,
    playing: true,
    micActive: true,
    sungMidi,
    comparison,
    hitNow: comparison !== null && comparison.quality !== "miss",
    rapNow: false,
  };
}

test("cue direction corrects the error and the German distance uses the scorer's octave setting", () => {
  const coach = new PitchCoach();
  coach.update(frame(46.8), 0);
  coach.update(frame(46.8), 100);
  assert.equal(coach.cue, "higher");
  assert.equal(coach.distance, "1,2 Halbtöne");
  coach.update(frame(73), 110);
  assert.equal(coach.cue, "idle", "do not carry the previous direction into a pitch change");
  assert.equal(coach.distance, "");
  coach.update(frame(73), 210);
  assert.equal(coach.cue, "lower");
  assert.equal(coach.distance, "1 Halbton");
  coach.update(frame(73, false), 350);
  assert.equal(coach.distance, "13 Halbtöne");
});

test("vibrato and note attacks do not flash contradictory instructions", () => {
  const coach = new PitchCoach();
  for (let i = 0; i < 15; i++) {
    coach.update(frame(i % 2 ? 59.1 : 60.9), i * 40);
    assert.equal(coach.cue, "idle");
  }
  coach.update(frame(61.5), 680);
  assert.equal(coach.cue, "lower");
  assert.equal(coach.distance, "1,5 Halbtöne");
  coach.update(frame(61.7), 740);
  assert.equal(coach.distance, "1,5 Halbtöne");
  coach.update(frame(61.7), 820);
  assert.equal(coach.distance, "1,7 Halbtöne");
});

test("a sustained hit earns a hold cue only on the same note with uninterrupted samples", () => {
  const coach = new PitchCoach();
  for (const ms of [0, 100, 200, 300]) coach.update(frame(72.04), ms);
  assert.equal(coach.cue, "center");
  coach.update(frame(72.04), 420);
  assert.equal(coach.cue, "hold");
  assert.equal(coach.distance, "");
  coach.update({ ...frame(72.04), activeNoteIndex: 1 }, 430);
  assert.equal(coach.cue, "idle");
  coach.update({ ...frame(72.04), activeNoteIndex: 1 }, 800);
  assert.equal(coach.cue, "idle", "a tab stall cannot count as holding a note");
});

test("silence, rests, mic off, pause and seeking clear pending and visible cues immediately", () => {
  const coach = new PitchCoach();
  for (const interruption of [frame(null), { activeNoteIndex: -1 }, { micActive: false }, { playing: false }]) {
    coach.update(frame(58), 0);
    coach.update(frame(58), 100);
    assert.equal(coach.cue, "higher");
    coach.update({ ...frame(58), ...interruption }, 120);
    assert.equal(coach.cue, "idle");
    assert.equal(coach.distance, "");
    coach.update(frame(58), 140);
    assert.equal(coach.cue, "idle");
    coach.reset();
  }
});

test("rap cues respond to consonant timing and never suggest changing pitch", () => {
  const scorer = new KaraokeScorer([
    { start: 0, end: 0.6, midi: 60, midi_float: 60, golden: false, rap: true, confidence: 1, text: null },
  ]);
  const coach = new PitchCoach();
  coach.update({ ...frame(null), ...scorer.evaluateFrame(0.1, null, 0.02, 0.001) }, 100);
  assert.equal(coach.cue, "rhythm");
  coach.update({ ...frame(null), ...scorer.evaluateFrame(0.2, null, 0.02, 0.1) }, 200);
  assert.equal(coach.cue, "inTime");
  coach.update({ ...frame(42), ...scorer.evaluateFrame(0.3, 42, 0.02) }, 300);
  assert.equal(coach.cue, "inTime");
  assert.equal(coach.distance, "");
});
