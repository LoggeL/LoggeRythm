import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";

// Cross-contract check: the API's generated fixtures (api/tests/fixtures/wrapped_exhibition_*.json) go through the
// web decoder, the walk and every painter. The copies under tests/fixtures must stay byte-identical to the API's.

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const file = new URL(`${specifier}.ts`, context.parentURL);
      const target = existsSync(file) ? file : new URL(`${specifier}/index.ts`, context.parentURL);
      return nextResolve(target.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const contract = await import("../src/lib/exhibition/contract.ts");
const timeline = await import("../src/lib/exhibition/timeline.ts");
const grid = await import("../src/lib/exhibition/grid.ts");
const scene = await import("../src/lib/exhibition/scene.ts");
const images = await import("../src/lib/exhibition/images.ts");
const painters = await import("../src/lib/exhibition/painters/index.ts");
const layout = await import("../src/lib/exhibition/layout.ts");
const poster = await import("../src/lib/exhibition/poster.ts");
const finissage = await import("../src/lib/exhibition/painters/finissage.ts");
const { api, ApiError } = await import("../src/lib/api.ts");
resolver.deregister();

const FIXTURES = {
  full: { copy: "./fixtures/wrapped-exhibition-api.json", api: "../../api/tests/fixtures/wrapped_exhibition_example.json" },
  sparse: { copy: "./fixtures/wrapped-exhibition-api-sparse.json", api: "../../api/tests/fixtures/wrapped_exhibition_sparse.json" },
};

async function load(name) {
  return JSON.parse(await readFile(new URL(FIXTURES[name].copy, import.meta.url), "utf8"));
}

/** A Canvas2D stand-in that accepts every call; gradients/patterns are inert objects. */
function fakeContext() {
  const inert = { addColorStop() {}, setTransform() {} };
  const state = { font: "10px sans-serif" };
  return new Proxy(state, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "measureText") {
        return (text) => {
          const size = Number(/(\d+(?:\.\d+)?)px/.exec(target.font)?.[1] ?? 10);
          return { width: String(text).length * size * 0.55, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2 };
        };
      }
      if (prop === "createLinearGradient" || prop === "createRadialGradient" || prop === "createPattern" || prop === "createConicGradient") {
        return () => inert;
      }
      if (prop === "getLineDash") return () => [];
      if (prop === "canvas") return { width: 1080, height: 1920 };
      return () => undefined;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

class FakeOffscreenCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return fakeContext();
  }
}

/** Path2D stand-in: every path command is accepted and ignored. */
class FakePath2D {
  constructor() {
    return new Proxy(this, { get: (target, prop) => (prop in target ? target[prop] : () => undefined) });
  }
}

test("client fixture copies are byte-identical to the API fixtures", async () => {
  for (const [name, paths] of Object.entries(FIXTURES)) {
    const copy = await readFile(new URL(paths.copy, import.meta.url), "utf8");
    const api = await readFile(new URL(paths.api, import.meta.url), "utf8");
    assert.equal(copy, api, `${name}: web/tests/${paths.copy.slice(2)} drifted from api/tests/fixtures; copy the API fixture over it`);
  }
});

test("decoder accepts the API fixture", async () => {
  const data = contract.decodeWrappedExhibition(await load("full"));
  assert.equal(data.year, 2026);
  assert.equal(data.tracks.length, 125);
  assert.equal(data.exhibits.filter((s) => s.available).length, 16);
  assert.equal(data.palette.source, "covers");
  assert.equal(data.tempo_clock.source, "measured");
});

test("decoder accepts the API sparse fixture; unavailable exhibits carry server detail", async () => {
  const data = contract.decodeWrappedExhibition(await load("sparse"));
  assert.deepEqual(
    data.exhibits.filter((s) => s.available).map((s) => s.id),
    ["vernissage", "erster_ton", "bohrkern", "fries", "finissage"],
  );
  assert.equal(data.palette.source, "monochrome");
  assert.equal(data.pigment, null);
  const webteppich = contract.getExhibitState(data, "webteppich");
  assert.equal(webteppich.reason, "too_few_active_days");
  assert.equal(webteppich.detail_de, "Erst 4 aktive Tage – dieses Bild braucht mindestens 7.");
});

test("revision 2: summary and plain colour names decode; the summary follows the Salon and Die Fünf", async () => {
  const data = contract.decodeWrappedExhibition(await load("full"));
  assert.equal(data.revision, 2);
  const s = data.finissage.summary;
  assert.equal(s.listening_min, Math.floor(data.totals.listening_sec / 60));
  assert.equal(s.peak_hour, data.jahresuhr.peak_hour);
  assert.deepEqual(s.top_artists.map((a) => a.artist), data.salon.artists.slice(0, 5).map((p) => p.artist));
  assert.deepEqual(s.top_tracks.map((t) => t.track), data.die_fuenf.entries.map((e) => e.track));
  assert.equal(new Set(data.palette.pigments.map((p) => p.plain_de)).size, 5);
  const sparse = contract.decodeWrappedExhibition(await load("sparse"));
  assert.equal(sparse.salon, null);
  assert.equal(sparse.finissage.summary.top_artists.length, 2);
  assert.deepEqual(sparse.palette.pigments.map((p) => p.plain_de), ["Grau", "Dunkelgrau", "Hellgrau", "Schwarz", "Weiß"]);
});

test("an exhibition without revision (or an older one) fails loud with the revision message", async () => {
  const raw = await load("full");
  delete raw.revision;
  assert.throws(
    () => contract.decodeWrappedExhibition(raw),
    (err) => err instanceof contract.ExhibitionContractError &&
      err.message === "Hörjahr: Der Server liefert eine ältere Ausstellung (Revision fehlt); bitte später erneut laden.",
  );
  raw.revision = 1;
  assert.throws(() => contract.decodeWrappedExhibition(raw), /Revision 1\)/);
  const noSummary = await load("full");
  delete noSummary.finissage.summary;
  assert.throws(() => contract.decodeWrappedExhibition(noSummary), /finissage\.summary: missing field/);
  const badPicture = await load("full");
  badPicture.finissage.summary.top_artists[0].picture_error = "kaputt";
  assert.throws(() => contract.decodeWrappedExhibition(badPicture), /exactly one of picture and picture_error/);
});

test("sparse walk skips unavailable pictures and keeps their fixed numbers", async () => {
  const data = contract.decodeWrappedExhibition(await load("sparse"));
  const seq = timeline.buildSequence(data);
  assert.deepEqual(
    seq.map((i) => `${i.id}:${i.number}`),
    ["vernissage:1", "erster_ton:2", "bohrkern:4", "fries:7", "finissage:14"],
  );
  assert.throws(() => timeline.sequenceIndexOf(seq, "salon"), /nicht verfügbar/);
});

for (const name of Object.keys(FIXTURES)) {
  test(`every painter draws the API ${name} fixture on every wall`, async () => {
    const previous = { OffscreenCanvas: globalThis.OffscreenCanvas, Path2D: globalThis.Path2D, document: globalThis.document };
    globalThis.OffscreenCanvas = FakeOffscreenCanvas;
    globalThis.Path2D = FakePath2D;
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, "canvas", `painters may only create canvases, not <${tag}>`);
        return new FakeOffscreenCanvas(0, 0);
      },
    };
    try {
      const data = contract.decodeWrappedExhibition(await load(name));
      const s = {
        data,
        images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"),
        fonts: { display: "D", sans: "S", mono: "M" },
      };
      const frame = grid.computeFrame("story", 1080, { werkschild: true, footnoteLines: 2 });
      for (const wall of ["nacht", "tag", "pigment"]) {
        for (const item of timeline.buildSequence(data)) {
          const env = scene.makeEnv(s, frame, scene.defaultOptions(data, { wall, mode: "story", step: item.step }));
          const painter = painters.PAINTERS[item.id];
          const copy = painter.copy(env);
          layout.werkLines(copy, data, env.opts);
          for (const p of [0, 0.35, 1]) painter.paint(fakeContext(), env, p);
        }
      }
      // Every poster format, composed as the Druckstudio does (legend and footnotes narrow the art box).
      const m = { width: (text, f) => Array.from(text).length * 0.55 * f.size, metrics: (f) => ({ ascent: 0.8 * f.size, descent: 0.2 * f.size }) };
      for (const format of ["story", "quadrat", "hochformat", "a4"]) {
        for (const item of timeline.buildSequence(data)) {
          const opts = scene.defaultOptions(data, { mode: format === "story" ? "story" : "poster", step: item.step });
          const comp = poster.compose(s, item.id, format, grid.FORMAT_SIZE[format][0], opts, m);
          comp.painter.paint(fakeContext(), comp.env, 1);
        }
      }
      if (name === "sparse") {
        const env = scene.makeEnv(s, frame, scene.defaultOptions(data, { mode: "poster" }));
        const small = finissage.smallPrint(env);
        // The summary card's small print names only what the card itself shows: the cutoff and its
        // two artist pictures that did not load. No method notes, no list of missing pictures.
        assert.equal(small, "STAND 2. DEZEMBER 13:00 · 2 KÜNSTLERBILDER NICHT GELADEN");
        // 20 minutes of music is never „0 Stunden“.
        const [hoursTile] = finissage.finissageTiles(env);
        assert.deepEqual([hoursTile.number, hoursTile.label, hoursTile.sub], ["20", "Minuten Musik", null]);
        assert.equal(painters.PAINTERS.bohrkern.copy(env).display, "20 Minuten");
        // Without counts the summary keeps four tiles; never a placeholder tile.
        assert.equal(finissage.finissageTiles(env).length, 6);
        const plain = scene.makeEnv(s, frame, scene.defaultOptions(data, { mode: "poster", zahlen: false }));
        assert.equal(finissage.finissageTiles(plain).length, 4);
      }
    } finally {
      globalThis.OffscreenCanvas = previous.OffscreenCanvas;
      globalThis.Path2D = previous.Path2D;
      globalThis.document = previous.document;
    }
  });
}

test("409 (no plays in the year) reaches the page as ApiError 409 with the server's German detail", async (t) => {
  // Body exactly as api/app/routers/stats.py answers (§3.1).
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Für 2026 gibt es noch keine Wiedergaben." }, { status: 409 }));
  await assert.rejects(api.statsWrappedExhibition(2026, "Europe/Berlin"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    // The page's empty state shows body.detail (app/wrapped/page.tsx detailOf).
    assert.deepEqual(error.body, { detail: "Für 2026 gibt es noch keine Wiedergaben." });
    assert.match(error.message, /Für 2026 gibt es noch keine Wiedergaben\./);
    return true;
  });
});

test("the API fixture passes through api.statsWrappedExhibition unchanged", async (t) => {
  const raw = await load("full");
  t.mock.method(globalThis, "fetch", async () => Response.json(raw));
  const data = await api.statsWrappedExhibition(2026, "Europe/Berlin");
  assert.equal(data.snapshot_id, raw.snapshot_id);
});
