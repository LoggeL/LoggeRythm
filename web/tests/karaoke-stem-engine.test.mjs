import assert from "node:assert/strict";
import test from "node:test";
import { KaraokeStemEngine } from "../src/lib/karaoke/stemEngine.ts";

async function studio(t) {
  const sources = [];
  const ctx = {
    currentTime: 10,
    state: "running",
    outputLatency: 0.1,
    destination: {},
    createGain: () => ({ connect() {}, disconnect() {}, gain: { setTargetAtTime() {} } }),
    decoded: [],
    decodeAudioData: async (bytes) => { ctx.decoded.push(bytes); return { duration: new Uint8Array(bytes)[0] }; },
    createBufferSource() {
      const source = {
        stopped: false,
        disconnected: false,
        connect() {},
        disconnect() { this.disconnected = true; },
        start(...args) { this.args = args; },
        stop() { this.stopped = true; },
      };
      sources.push(source);
      return source;
    },
    async close() { this.state = "closed"; },
  };
  const oldWindow = globalThis.window;
  globalThis.window = { AudioContext: function () { return ctx; } };
  t.after(() => {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  t.mock.method(globalThis, "fetch", async (url) =>
    new Response(Uint8Array.of(url === "instrumental" ? 61 : 60)));
  const engine = new KaraokeStemEngine();
  t.after(() => engine.dispose());
  const ends = [];
  engine.onEnded(() => ends.push(engine.getCurrentTime()));
  await engine.load("instrumental", "vocals");
  return { ctx, sources, engine, ends };
}

test("a phrase schedules both stems to the same endpoint, emits once and replays from the phrase start", async (t) => {
  const { engine, sources, ctx, ends } = await studio(t);
  const range = { start: 5.25, end: 9.75 };
  engine.setPlaybackRange(range);
  range.end = 25; // No later UI edits may change the range already applied.
  assert.equal(engine.getCurrentTime(), 5.25);
  assert.equal(engine.getState().duration, 60);
  await engine.play();
  assert.deepEqual(sources.map((s) => s.args), [[10.02, 5.25, 4.5], [10.02, 5.25, 4.5]]);
  ctx.currentTime = 12.12;
  assert.ok(Math.abs(engine.getCurrentTime() - 7.25) < 1e-9);
  ctx.currentTime = 18; // Main thread delayed, audio already complete.
  assert.equal(engine.getCurrentTime(), 9.75);
  const staleEnd = sources[0].onended;
  staleEnd();
  assert.deepEqual(ends, [9.75]);
  assert.equal(engine.getState().playing, false);
  assert.ok(sources.every((s) => s.disconnected));
  await engine.play();
  staleEnd();
  assert.deepEqual(ends, [9.75]);
  assert.equal(engine.getState().playing, true);
  assert.deepEqual(sources.at(-1).args, [18.02, 5.25, 4.5]);
});

test("pause, seek and resume retain only the remaining phrase duration, even in the final 50 ms", async (t) => {
  const { engine, ctx, sources, ends } = await studio(t);
  engine.setPlaybackRange({ start: 10, end: 18 });
  engine.seek(1);
  assert.equal(engine.getCurrentTime(), 10);
  await engine.play();
  const oldEnded = sources[0].onended;
  ctx.currentTime = 13.12;
  engine.pause();
  assert.ok(sources.every((s) => s.stopped && s.disconnected));
  assert.ok(Math.abs(engine.getCurrentTime() - 13) < 1e-9);
  await engine.play();
  assert.equal(sources.at(-1).args[2], 5);
  engine.seek(16.5);
  oldEnded();
  assert.deepEqual(ends, []);
  assert.deepEqual(sources.at(-1).args.slice(1), [16.5, 1.5]);
  engine.pause();
  engine.seek(17.99);
  await engine.play();
  assert.equal(sources.at(-1).args[1], 17.99);
  engine.seek(60);
  assert.deepEqual(ends, [18]);
  assert.equal(engine.getCurrentTime(), 18);
  assert.equal(engine.getState().playing, false);
  engine.setPlaybackRange(null);
  await engine.play();
  assert.deepEqual(sources.at(-1).args.slice(1), [18, 42]);
});

test("reject invalid ranges without changing playback and forget the range on reload or unload", async (t) => {
  const { engine, sources } = await studio(t);
  engine.setPlaybackRange({ start: 2, end: 4 });
  for (const [start, end] of [[-1, 5], [3, 3], [4, 3], [2, 60.1], [NaN, 5], [0, Infinity]]) {
    assert.throws(() => engine.setPlaybackRange({ start, end }), /Ungültiger Übungsabschnitt/);
  }
  await engine.play();
  assert.throws(() => engine.setPlaybackRange(null), /geladen und pausiert/);
  assert.deepEqual(sources.at(-1).args.slice(1), [2, 2]);
  await engine.load("instrumental", "vocals");
  await engine.play();
  assert.deepEqual(sources.at(-1).args.slice(1), [0, 60]);
  engine.pause();
  engine.setPlaybackRange({ start: 1, end: 2 });
  engine.unload();
  assert.throws(() => engine.setPlaybackRange({ start: 1, end: 2 }), /geladen und pausiert/);
  engine.seek(5);
  assert.equal(engine.getCurrentTime(), 5);
});

test("a late AudioContext resume cannot start a cancelled phrase", async (t) => {
  const { engine, ctx, sources } = await studio(t);
  engine.setPlaybackRange({ start: 2, end: 4 });
  ctx.state = "suspended";
  for (const cancel of [
    () => engine.pause(),
    () => engine.setPlaybackRange({ start: 5, end: 8 }),
    () => engine.load("instrumental", "vocals"),
    () => engine.dispose(),
  ]) {
    const resume = Promise.withResolvers();
    ctx.resume = () => resume.promise;
    const play = engine.play();
    await cancel();
    resume.resolve();
    await play;
    assert.equal(sources.length, 0);
    assert.equal(engine.getState().playing, false);
  }
});

test("a failed resume after seeking stops both sources and publishes an actionable error", async (t) => {
  const { engine, ctx, sources, ends } = await studio(t);
  await engine.play();
  ctx.state = "suspended";
  ctx.resume = async () => { throw new Error("test interruption"); };
  engine.seek(8);
  await Promise.resolve();
  assert.equal(engine.getState().status, "error");
  assert.match(engine.getState().error, /test interruption/);
  assert.ok(sources.every((s) => s.stopped && s.disconnected));
  assert.deepEqual(ends, []);
});

test("a rejected second source cannot leave the instrumental playing alone", async (t) => {
  const { engine, ctx, sources } = await studio(t);
  const make = ctx.createBufferSource;
  ctx.createBufferSource = () => {
    const source = make();
    if (sources.length === 2) source.start = () => { throw new Error("vocals failed"); };
    return source;
  };
  await assert.rejects(engine.play(), /nicht gemeinsam gestartet/);
  assert.equal(sources[0].stopped, true);
  assert.ok(sources.every((s) => s.disconnected));
  assert.equal(engine.getState().playing, false);
});

test("the downloaded stems are decoded without copying them, and a context that cannot close is reported", async (t) => {
  const downloaded = [];
  const read = Response.prototype.arrayBuffer;
  t.mock.method(Response.prototype, "arrayBuffer", async function () {
    const bytes = await read.call(this);
    downloaded.push(bytes);
    return bytes;
  });
  const log = t.mock.method(console, "error", () => {});
  const { ctx, engine } = await studio(t);
  assert.equal(ctx.decoded.length, 2);
  assert.ok(ctx.decoded.every((bytes) => downloaded.includes(bytes)), "both decodes read the download itself");
  const cause = new Error("device lost");
  ctx.close = async () => { throw cause; };
  engine.dispose();
  await new Promise(setImmediate);
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [["[karaoke] failed to close AudioContext", cause]]);
});

test("a track that cannot be loaded is named for the listener, while status and body go to the log", async (t) => {
  const { engine, ctx } = await studio(t);
  const log = t.mock.method(console, "error", () => {});
  const good = () => new Response(Uint8Array.of(60));
  const failing = (answer) => async (url) => (url === "vocals" ? answer() : good());
  const cases = [
    [() => Response.json({ detail: "Der Song wird gerade neu berechnet." }, { status: 409 }), "Die Gesangsspur konnte nicht geladen werden: Der Song wird gerade neu berechnet."],
    [() => new Response("<html>Bad gateway</html>", { status: 502 }), "Die Gesangsspur konnte nicht geladen werden: Der Server meldet Fehler 502."],
    [() => { throw new TypeError("Failed to fetch"); }, "Die Gesangsspur konnte nicht geladen werden: Die Verbindung zum Server ist abgebrochen."],
    [() => new Response(new Uint8Array()), "Die Gesangsspur konnte nicht geladen werden: Die Datei ist leer."],
  ];
  for (const [answer, message] of cases) {
    globalThis.fetch.mock.mockImplementation(failing(answer));
    await assert.rejects(engine.load("instrumental", "vocals"), { message });
    assert.equal(engine.getState().error, message);
  }
  const logged = log.mock.calls.map(({ arguments: args }) => args.map(String).join(" ")).join("\n");
  assert.match(logged, /HTTP 502 vocals <html>Bad gateway/);

  globalThis.fetch.mock.mockImplementation(async () => good());
  const cause = new DOMException("Unable to decode audio data", "EncodingError");
  ctx.decodeAudioData = async () => { throw cause; };
  await assert.rejects(engine.load("instrumental", "vocals"), (error) => {
    assert.match(error.message, /^Die Instrumentalspur ist beschädigt/);
    assert.equal(error.cause.cause, cause);
    return true;
  });
});
