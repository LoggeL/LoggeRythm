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
  assert.equal(webteppich.detail_de, "Erst 4 aktive Tage – dieses Exponat braucht mindestens 7.");
});

test("sparse walk skips unavailable exhibits and empty halls", async () => {
  const data = contract.decodeWrappedExhibition(await load("sparse"));
  const seq = timeline.buildSequence(data);
  assert.deepEqual(
    seq.map((i) => (i.kind === "hall" ? `${i.hall}:${i.numbers.join(",")}` : i.id)),
    ["vernissage", "saal_1:2,4,7", "erster_ton", "bohrkern", "fries", "finissage"],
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
          const key = item.kind === "hall" ? item.hall : item.id;
          const step = item.kind === "hall" ? 0 : item.step;
          const env = scene.makeEnv(s, frame, scene.defaultOptions(data, { wall, mode: "story", step }));
          const painter = painters.PAINTERS[key];
          const copy = painter.copy(env);
          layout.werkLines(copy, data, env.opts);
          for (const p of [0, 0.35, 1]) painter.paint(fakeContext(), env, p);
        }
      }
      if (name === "sparse") {
        const env = scene.makeEnv(s, frame, scene.defaultOptions(data, { mode: "poster" }));
        assert.match(finissage.honestyNote(env), /TAKT: STANDARD – ZU WENIG TEMPODATEN/);
        const catalog = finissage.catalogLines(env);
        assert.equal(catalog.length, 15, "the Finissage catalog lists exhibits 01–15, available or not");
        const salon = catalog[10];
        assert.equal(salon.available, false);
        assert.equal(salon.value, "IN RESTAURIERUNG – ERST 2 KÜNSTLER – DIESES EXPONAT BRAUCHT MINDESTENS 3.");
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
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Für 2026 gibt es noch keine Plays." }, { status: 409 }));
  await assert.rejects(api.statsWrappedExhibition(2026, "Europe/Berlin"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    // The page's empty state shows body.detail (app/wrapped/page.tsx detailOf).
    assert.deepEqual(error.body, { detail: "Für 2026 gibt es noch keine Plays." });
    assert.match(error.message, /Für 2026 gibt es noch keine Plays\./);
    return true;
  });
});

test("the API fixture passes through api.statsWrappedExhibition unchanged", async (t) => {
  const raw = await load("full");
  t.mock.method(globalThis, "fetch", async () => Response.json(raw));
  const data = await api.statsWrappedExhibition(2026, "Europe/Berlin");
  assert.equal(data.snapshot_id, raw.snapshot_id);
});
