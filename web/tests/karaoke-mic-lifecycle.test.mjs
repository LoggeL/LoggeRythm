import assert from "node:assert/strict";
import { test } from "node:test";
import { isMicAccessDenied, MicPitchTracker } from "../src/lib/karaoke/micPitch.ts";

function mediaStream() {
  const tracks = [0, 1].map(() => ({
    stops: 0,
    stop() { this.stops++; },
  }));
  return {
    getTracks: () => tracks,
    assertStops: (count) => assert.deepEqual(tracks.map(track => track.stops), [count, count]),
  };
}

function browser(t, { suspended = false, deferModule = false, failure } = {}) {
  const permissions = [];
  const contexts = [];
  const resuming = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const loading = Promise.withResolvers();
  const loaded = Promise.withResolvers();

  class Node {
    frequency = {};
    Q = {};
    gain = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
    disconnects = 0;
    constructor(ctx) { ctx.nodes.push(this); }
    connect() {}
    disconnect() { this.disconnects++; }
  }

  class WorkletNode extends Node {
    constructor(ctx) {
      if (failure === "raw tap" && ctx.ports.length > 0) throw new Error("raw tap unavailable");
      super(ctx);
      this.port = {
        closes: 0,
        onmessage: null,
        close() { this.closes++; },
      };
      ctx.ports.push(this.port);
    }
  }

  class Context {
    sampleRate = 48_000;
    currentTime = 0;
    state = suspended ? "suspended" : "running";
    nodes = [];
    ports = [];
    closes = 0;
    constructor() {
      if (failure === "context") throw new Error("context exploded");
      contexts.push(this);
    }
    audioWorklet = {
      addModule: async (url) => {
        loading.resolve(url);
        if (failure === "module") throw new Error("module unavailable");
        if (deferModule) await loaded.promise;
      },
    };
    async resume() {
      resuming.resolve();
      await resumed.promise;
    }
    createMediaStreamSource() { return new Node(this); }
    createBiquadFilter() { return new Node(this); }
    createGain() { return new Node(this); }
    createOscillator() {
      if (failure === "tone") throw new Error("tone unavailable");
      this.oscillator = Object.assign(new Node(this), { start() {}, stop() {} });
      return this.oscillator;
    }
    async close() {
      this.closes++;
      this.state = "closed";
      if (failure === "close") throw new Error("context close failed");
    }
    assertReleased() {
      assert.equal(this.closes, 1);
      for (const node of this.nodes) assert.equal(node.disconnects, 1);
      for (const port of this.ports) {
        assert.equal(port.onmessage, null);
        assert.equal(port.closes, 1);
      }
    }
  }

  function replace(target, key, value) {
    const original = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(target, key, original);
      else delete target[key];
    });
  }

  replace(globalThis, "window", { AudioContext: Context });
  replace(globalThis, "AudioWorkletNode", WorkletNode);
  replace(navigator, "mediaDevices", {
    getUserMedia: (constraints) => {
      const request = Promise.withResolvers();
      permissions.push({ ...request, constraints });
      return request.promise;
    },
  });
  const revoked = t.mock.method(URL, "revokeObjectURL");
  return { permissions, contexts, loading, loaded, resuming, resumed, revoked };
}

const cancelled = { name: "AbortError" };

test("closing before permission stops every late track without opening an AudioContext", async (t) => {
  const env = browser(t);
  const tracker = new MicPitchTracker();
  const stream = mediaStream();
  const started = tracker.start();
  await tracker.stop();
  env.permissions[0].resolve(stream);
  await assert.rejects(started, cancelled);
  stream.assertStops(1);
  assert.equal(env.contexts.length, 0);
  assert.equal(tracker.isActive(), false);
  assert.equal(tracker.getSampleRate(), null);
});

for (const stage of ["resume", "worklet"]) {
  test("stop during " + stage + " immediately releases capture even if the operation stalls", async (t) => {
    const env = browser(t, { suspended: stage === "resume", deferModule: true });
    const tracker = new MicPitchTracker();
    const stream = mediaStream();
    const started = tracker.start();
    env.permissions[0].resolve(stream);
    const url = await (stage === "resume" ? env.resuming : env.loading).promise;

    const closed = tracker.stop();
    stream.assertStops(1);
    env.contexts[0].assertReleased();
    await Promise.all([closed, assert.rejects(started, cancelled)]);
    if (stage === "worklet") assert.deepEqual(env.revoked.mock.calls.map(c => c.arguments[0]), [url]);

    env.resumed.resolve();
    env.loaded.resolve();
    await tracker.stop();
    stream.assertStops(1);
    env.contexts[0].assertReleased();
    assert.equal(env.contexts[0].nodes.length, 0);
    assert.equal(tracker.isActive(), false);
  });
}

test("concurrent starts share the prompt and stale worklet events cannot reach a new session", async (t) => {
  const env = browser(t);
  const tracker = new MicPitchTracker();
  const stream = mediaStream();
  const chunks = [];
  const seen = [];
  tracker.subscribe(sample => seen.push(sample));
  const first = tracker.start();
  const second = tracker.start({ onAudioChunk: (...args) => chunks.push(args) });
  assert.equal(env.permissions.length, 1);
  env.permissions[0].resolve(stream);
  await Promise.all([first, second]);
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.getSampleRate(), 48_000);
  const [pitch, tap] = env.contexts[0].ports.map(port => port.onmessage);
  const chunk = { data: { samples: new Float32Array([0.3]), sampleRate: 48_000 } };
  const sample = { data: { hz: 440, midi: 69, rms: 0.1, clarity: 0.98 } };
  pitch(sample);
  tap(chunk);
  assert.equal(seen.length, 1);
  assert.deepEqual(chunks, [[chunk.data.samples, 48_000]]);
  const next = tracker.start({ echoCancellation: false });
  stream.assertStops(1);
  await new Promise(resolve => setImmediate(resolve));
  env.contexts[0].assertReleased();
  assert.equal(env.permissions[1].constraints.audio.echoCancellation, false);
  const replacement = mediaStream();
  env.permissions[1].resolve(replacement);
  await next;
  pitch(sample);
  tap(chunk);
  assert.equal(seen.length, 1);
  assert.equal(chunks.length, 1);
  assert.equal(tracker.getLatestSample().midi, null);
  assert.equal(tracker.getEchoCancellation(), false);
  await tracker.stop();
  replacement.assertStops(1);
  env.contexts[1].assertReleased();
});

for (const permission of ["grant", "deny"]) {
  test("an old " + permission + " cannot affect a newer start", async (t) => {
    const env = browser(t);
    const tracker = new MicPitchTracker();
    const old = tracker.start();
    const current = tracker.start({ echoCancellation: false });
    await new Promise(resolve => setImmediate(resolve));
    const replacement = mediaStream();
    env.permissions[1].resolve(replacement);
    await current;
    const stale = mediaStream();
    if (permission === "grant") env.permissions[0].resolve(stale);
    else env.permissions[0].reject(new DOMException("Denied", "NotAllowedError"));
    await assert.rejects(old, cancelled);
    if (permission === "grant") stale.assertStops(1);
    replacement.assertStops(0);
    assert.equal(env.contexts.length, 1);
    assert.equal(tracker.isActive(), true);
    assert.equal(tracker.getEchoCancellation(), false);
    await tracker.stop();
    replacement.assertStops(1);
    env.contexts[0].assertReleased();
  });
}

test("only denied permission requires an explicit microphone retry", () => {
  for (const name of ["NotAllowedError", "PermissionDeniedError"]) {
    const cause = new DOMException("Denied", name);
    assert.equal(isMicAccessDenied(cause), true);
    assert.equal(isMicAccessDenied(new Error("Start failed", { cause })), true);
  }
  assert.equal(isMicAccessDenied(new Error("NotAllowedError")), false);
  assert.equal(isMicAccessDenied(new DOMException("Busy", "NotReadableError")), false);
});

test("a real permission error stays actionable and permits a fresh retry", async (t) => {
  const env = browser(t);
  const tracker = new MicPitchTracker();
  const denied = tracker.start();
  env.permissions[0].reject(new DOMException("Denied", "NotAllowedError"));
  await assert.rejects(denied, (error) => {
    assert.equal(isMicAccessDenied(error), true);
    assert.match(error.message, /Mikrofonzugriff wurde verweigert.*Browser/);
    return true;
  });
  const granted = tracker.start();
  const stream = mediaStream();
  env.permissions[1].resolve(stream);
  await granted;
  assert.equal(tracker.isActive(), true);
  await tracker.stop();
  env.contexts[0].assertReleased();
  stream.assertStops(1);
});

for (const failure of ["context", "module", "raw tap"]) {
  test("failed " + failure + " setup releases all partially acquired resources", async (t) => {
    const env = browser(t, { failure });
    const tracker = new MicPitchTracker();
    const stream = mediaStream();
    const started = tracker.start();
    env.permissions[0].resolve(stream);
    await assert.rejects(started, new RegExp(failure));
    assert.equal(tracker.isActive(), false);
    stream.assertStops(1);
    if (failure !== "context") {
      env.contexts[0].assertReleased();
      assert.equal(env.revoked.mock.callCount(), 1);
    }
  });
}

test("teardown failures are reported after all releases have been attempted", async (t) => {
  const env = browser(t, { failure: "close" });
  const tracker = new MicPitchTracker();
  const stream = mediaStream();
  const started = tracker.start();
  env.permissions[0].resolve(stream);
  await started;
  env.contexts[0].nodes[0].disconnect = () => { throw new Error("disconnect failed"); };
  await assert.rejects(tracker.stop(), /disconnect failed, context close failed/);
  assert.equal(tracker.isActive(), false);
  stream.assertStops(1);
  for (const node of env.contexts[0].nodes.slice(1)) assert.equal(node.disconnects, 1);
});

test("standalone calibration releases the test tone on studio exit", async (t) => {
  const env = browser(t);
  const tracker = new MicPitchTracker();
  const tone = tracker.playCalibrationTone();
  await Promise.all([assert.rejects(tone, cancelled), tracker.stop()]);
  assert.equal(env.contexts[0].oscillator.onended, null);
  env.contexts[0].assertReleased();
});

test("standalone calibration closes its context if oscillator setup fails", async (t) => {
  const env = browser(t, { failure: "tone" });
  const tracker = new MicPitchTracker();
  await assert.rejects(tracker.playCalibrationTone(), /tone unavailable/);
  env.contexts[0].assertReleased();
});

test("normal calibration borrows the active context and stop cancels a second tone", async (t) => {
  const env = browser(t);
  const tracker = new MicPitchTracker();
  const stream = mediaStream();
  const started = tracker.start();
  env.permissions[0].resolve(stream);
  await started;
  const tone = tracker.playCalibrationTone();
  env.contexts[0].oscillator.onended();
  assert.equal((await tone).targetHz, 440);
  assert.equal(env.contexts.length, 1);
  assert.equal(env.contexts[0].closes, 0);
  stream.assertStops(0);
  assert.equal(tracker.isActive(), true);
  const secondTone = tracker.playCalibrationTone();
  await Promise.all([assert.rejects(secondTone, cancelled), tracker.stop()]);
  stream.assertStops(1);
  env.contexts[0].assertReleased();
});
