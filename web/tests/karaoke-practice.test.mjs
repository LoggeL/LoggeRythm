import assert from "node:assert/strict";
import test from "node:test";
import { compileSource } from "./support/compile.mjs";
import { practiceSelection, practiceStart, recordAttempt, selectRange, timedPhrases } from "../src/lib/karaoke/practice.ts";

const { PracticeSession } = await import(await compileSource("src/lib/karaoke/practiceSession.ts", {
  "./scoring": import.meta.resolve("../src/lib/karaoke/scoring.ts"),
  "./practice": import.meta.resolve("../src/lib/karaoke/practice.ts"),
}));

const lyrics = [
  { t: 1, text: "Licht", words: [{ t: 1.25, end: 2.8, text: "Licht" }] },
  { t: 8, text: "Nachts" },
  { t: 3, text: "Schnee" },
  { t: 6, text: "♪" },
];

test("practice uses original indices, actual word endpoints and chronological line boundaries", () => {
  const phrases = timedPhrases(lyrics, 11);
  assert.deepEqual(phrases.map(p => [p.index, p.start, p.end]), [[0, 1.25, 2.8], [2, 3, 6], [1, 8, 11]]);
  assert.equal(practiceStart(phrases, 0), 0);
  assert.equal(practiceStart(phrases, 2.9), 1);
  assert.equal(practiceStart(phrases, 11), 2);
  assert.deepEqual(selectRange(phrases, 1, 0), { first: phrases[0], last: phrases[1], start: 1.25, end: 6 });
  assert.equal(selectRange(phrases, 2, 2).start, 8);
  assert.equal(timedPhrases(lyrics, 2)[0].end, 2);
  assert.throws(() => selectRange(phrases, 0, 3), /Zeilen/);
  assert.throws(() => timedPhrases([{ t: NaN, text: "Licht" }], 8), /Zeitangabe/);
});

test("the picker preserves an active range and opens a suggested middle line on its own", () => {
  const phrases = timedPhrases(lyrics, 11);
  assert.deepEqual(practiceSelection(phrases, 1, undefined), { from: 0, to: 1 });
  assert.deepEqual(practiceSelection(phrases, 11, undefined, 2), { from: 1, to: 1 });
  assert.deepEqual(practiceSelection(phrases, 6, selectRange(phrases, 0, 2)), { from: 0, to: 2 });
  assert.throws(() => practiceSelection(phrases, 1, undefined, 3), /außerhalb/);
});

test("three recent passes and personal best distinguish zero from no microphone", () => {
  let scores = { count: 0, recent: [], best: null };
  for (const value of [.91, 0, .54, null]) scores = recordAttempt(scores, value);
  assert.deepEqual(scores, { count: 4, best: .91, recent: [0, .54, null] });
  assert.throws(() => recordAttempt(scores, NaN), /Treffergenauigkeit/);
});

function setup(t, demonstrate = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = { time: 8.5, playing: true, starts: 0, instrumentalGain: .7, vocalsGain: .2, error: null };
  const views = [], errors = [];
  const audio = {
    getState: () => a,
    getCurrentTime: () => a.time,
    seek(time) { a.time = time; },
    setPlaybackRange(range) {
      assert(!a.playing);
      a.range = range;
      if (range) a.time = range.start;
    },
    setVocalsGain(level) { a.vocalsGain = level; },
    setInstrumentalGain(level) { a.instrumentalGain = level; },
    pause() { a.playing = false; },
    async play() {
      if (a.error) throw a.error;
      a.playing = true;
      a.starts++;
    },
  };
  const notes = [{ start: 1.25, end: 2.8, midi: 60, midi_float: 60, golden: false, rap: false, confidence: 1, text: "Licht" }];
  const range = selectRange(timedPhrases(lyrics, 11), 0, 0);
  const session = new PracticeSession(audio, notes, false, range, demonstrate,
    view => views.push(view), message => errors.push(message));
  session.restart();
  return { session, a, view: () => views.at(-1), errors, tick: () => t.mock.timers.tick(700) };
}

test("reference pass uses both stems and never enters scores, looping restores position and mix", (t) => {
  const { session, a, view, tick } = setup(t, true);
  assert.deepEqual(a.range, { start: 1.25, end: 2.8 });
  assert.equal(a.vocalsGain, 1);
  assert.equal(a.instrumentalGain, 1);
  for (const beat of [3, 2, 1]) {
    assert.equal(view().countdown, beat);
    assert(!a.playing);
    tick();
  }
  assert(a.playing);
  session.completePass();
  assert.equal(view().count, 0);
  assert.equal(a.vocalsGain, .2);
  assert.equal(a.instrumentalGain, .7);
  assert(!session.demonstrating);
  tick(); tick(); tick();
  assert.equal(session.includes(1.2), false);
  assert.equal(session.includes(1.25), true);
  assert.equal(session.includes(2.8), false);
  session.scorer.evaluateFrame(1.4, 60, .05);
  session.completePass();
  assert.deepEqual(view().recent, [1]);
  assert.equal(session.scorer.hasEvaluation(), false);
  tick(); tick(); tick();
  session.completePass();
  assert.deepEqual(view().recent, [1, null]);
  session.exit();
  tick(); tick(); tick();
  assert.equal(a.range, null);
  assert.equal(a.time, 8.5);
  assert.equal(a.playing, false);
  assert.equal(a.starts, 3);
});

test("pause, changing range and teardown cancel delayed starts", (t) => {
  const { session, a, view, tick } = setup(t);
  tick();
  session.pause();
  tick(); tick(); tick();
  assert.equal(a.starts, 0);
  assert.equal(view().countdown, 2);
  session.toggle();
  tick(); tick();
  assert.equal(a.starts, 1);
  session.restart();
  tick();
  session.dispose();
  tick(); tick();
  assert.equal(a.starts, 1);
});

test("rejected practice playback stays paused and reports the cause", async (t) => {
  const { session, a, view, tick, errors } = setup(t);
  a.error = new Error("AudioContext blockiert");
  tick(); tick(); tick();
  await Promise.resolve();
  assert.match(errors[0], /AudioContext blockiert/);
  assert.equal(view().paused, true);
  assert(!a.playing);
  session.exit();
});
