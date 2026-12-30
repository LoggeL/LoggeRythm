// The Web Audio graph sits between every song and the speakers: when it fails,
// the listener must learn why. The browser's autoplay rule is not a failure.
import assert from "node:assert/strict";
import test from "node:test";
import { resolveSourceImports } from "./support/resolve.mjs";

resolveSourceImports();

class Param { value = 0; setTargetAtTime() {} setValueAtTime(value) { this.value = value; } cancelScheduledValues() {} }
const node = () => ({ connect() {}, disconnect() {}, gain: new Param(), frequency: new Param(), Q: new Param(), threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });

let modules = 0;
/** A fresh copy of the module in a browser whose AudioContext behaves as given. */
async function player({ resume = async () => {}, construct = () => {}, source = () => {}, state = "suspended" } = {}) {
  const page = new EventTarget();
  const contexts = [];
  page.setTimeout = setTimeout;
  page.clearTimeout = clearTimeout;
  page.localStorage = { getItem: () => null }; // no language chosen: German
  page.AudioContext = class {
    constructor() {
      construct();
      Object.assign(this, { state, currentTime: 0, destination: node(), resumes: 0 });
      contexts.push(this);
    }
    async resume() { this.resumes += 1; await resume(this); this.state = "running"; }
    createGain() { return node(); }
    createAnalyser() { return node(); }
    createBiquadFilter() { return node(); }
    createDynamicsCompressor() { return node(); }
    createMediaElementSource() { source(); return node(); }
  };
  globalThis.window = page;
  const audio = await import(`../src/lib/audioAnalyser.ts?copy=${++modules}`);
  const failures = [];
  const play = async (deck = { volume: 0.5 }) => {
    audio.ensureAnalyser(deck, (failure) => failures.push(failure));
    await new Promise(setImmediate);
    return deck;
  };
  return { play, failures, contexts, gesture: async (type) => { page.dispatchEvent(new Event(type)); await new Promise(setImmediate); } };
}
const blocked = () => { throw new DOMException("play() needs a gesture", "NotAllowedError"); };

test("a context blocked until a gesture is no error and starts on the next one, once", async () => {
  let allowed = false;
  const { play, failures, contexts, gesture } = await player({ resume: () => { if (!allowed) blocked(); } });
  await play();
  await play();
  assert.deepEqual(failures, []);
  await gesture("keydown");
  assert.equal(contexts[0].state, "suspended", "still refused: keeps waiting");
  allowed = true;
  await gesture("pointerup");
  assert.equal(contexts[0].state, "running");
  const { resumes } = contexts[0];
  await gesture("pointerup");
  assert.equal(contexts[0].resumes, resumes, "no listener is left behind");
  assert.deepEqual(failures, []);
});

test("a device that cannot start is reported as silent playback on every attempt", async () => {
  const cause = new DOMException("Failed to start the audio device", "InvalidStateError");
  const { play, failures } = await player({ resume: () => { throw cause; } });
  await play();
  await play();
  assert.equal(failures.length, 2);
  assert.deepEqual(failures[0], { message: "Tonausgabe konnte nicht gestartet werden: Failed to start the audio device", cause, silent: true });
});

test("a context interrupted by a phone call starts again with the next song", async () => {
  const { play, contexts, failures } = await player({ state: "interrupted" });
  await play();
  assert.equal(contexts[0].state, "running");
  await play();
  assert.equal(contexts[0].resumes, 1, "a running context is left alone");
  assert.deepEqual(failures, []);
});

test("a missing graph leaves the element audible by itself and is reported once", async () => {
  for (const broken of [
    { construct: () => { throw new Error("too many contexts"); } },
    { source: () => { throw new Error("already routed"); } },
  ]) {
    const { play, failures } = await player(broken);
    const deck = await play();
    await play();
    assert.equal(deck.volume, 0.5, "the element keeps its own volume");
    assert.equal(failures.length, 1);
    assert.match(failures[0].message, /^Equalizer und Visualizer sind nicht verfügbar: (too many contexts|already routed)$/);
    assert.equal(failures[0].silent, false);
  }
});
