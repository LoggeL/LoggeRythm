import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveSourceImports } from "./support/resolve.mjs";

// Resolve `@/…` and extensionless relative imports to the TypeScript sources (Node type stripping).
const resolver = resolveSourceImports();

const contract = await import("../src/lib/exhibition/contract.ts");
const format = await import("../src/lib/exhibition/format.ts");
const geometry = await import("../src/lib/exhibition/geometry.ts");
const timeline = await import("../src/lib/exhibition/timeline.ts");
const grid = await import("../src/lib/exhibition/grid.ts");
const clockLib = await import("../src/lib/exhibition/clock.ts");
const strings = await import("../src/lib/exhibition/strings.ts");
const scene = await import("../src/lib/exhibition/scene.ts");
const images = await import("../src/lib/exhibition/images.ts");
const painters = await import("../src/lib/exhibition/painters/index.ts");
const fuenf = await import("../src/lib/exhibition/painters/dieFuenf.ts");
const poster = await import("../src/lib/exhibition/poster.ts");
const layout = await import("../src/lib/exhibition/layout.ts");
const finLayout = await import("../src/lib/exhibition/finissageLayout.ts");
const { setLocale, stringsFor } = await import("../src/lib/i18n.ts");
resolver.deregister();

const fixtureText = await readFile(new URL("./fixtures/wrapped-exhibition.json", import.meta.url), "utf8");
const fixture = () => JSON.parse(fixtureText);

const inEnglish = (run) => {
  setLocale("en");
  try { return run(); } finally { setLocale("de"); }
};

test("the exhibition loads every required font style without requiring local Arial", async () => {
  const families = {
    display: '"Bricolage Grotesque", "Bricolage Grotesque Fallback"',
    sans: '"Geist", "Geist Fallback"',
    mono: '"Geist Mono", "Geist Mono Fallback"',
  };
  const requested = [];
  const missing = new DOMException("A network error occurred.", "NetworkError");
  const load = async (spec) => {
    requested.push(spec);
    if (spec.includes("Fallback")) throw missing;
    return [{ status: "loaded" }];
  };
  await scene.loadExhibitionFonts(families, { load, ready: Promise.resolve() });
  assert.deepEqual(requested, [
    '300 100px "Bricolage Grotesque"', 'condensed 300 100px "Bricolage Grotesque"',
    '700 100px "Bricolage Grotesque"', '400 40px "Geist"', '500 40px "Geist"',
    '400 30px "Geist Mono"', '500 30px "Geist Mono"',
  ]);
  assert.match(families.sans, /Fallback/, "keep the CSS stack for painting");
  await assert.rejects(scene.loadExhibitionFonts(families, { load: async () => [] }), /Schrift.*Hörjahr/);
  await assert.rejects(scene.loadExhibitionFonts(families, { load: async () => { throw missing; } }),
    (error) => error.cause === missing && !error.message.includes("network"));
});

/** Assert `fn` throws an ExhibitionContractError whose message names `path`. */
function rejectsAt(raw, path) {
  assert.throws(
    () => contract.decodeWrappedExhibition(raw),
    (error) => {
      assert.ok(error instanceof contract.ExhibitionContractError, `expected ExhibitionContractError, got ${error}`);
      assert.ok(error.message.startsWith(`wrapped.${path}`), `message „${error.message}“ should name wrapped.${path}`);
      return true;
    },
  );
}

const close = (actual, expected, label = "") => {
  if (typeof expected === "number") {
    assert.ok(Math.abs(actual - expected) < 1e-5, `${label}: ${actual} ≠ ${expected}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.equal(actual.length, expected.length, `${label}: length`);
    expected.forEach((v, i) => close(actual[i], v, `${label}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(expected)) close(actual[k], v, `${label}.${k}`);
};

// ------------------------------------------------------------------ decoder --

test("decoder accepts the fixture", () => {
  const data = contract.decodeWrappedExhibition(fixture());
  assert.equal(data.year, 2026);
  assert.equal(data.exhibits.length, 16);
  assert.equal(data.vernissage.points.length, 4 * data.vernissage.point_count);
});

test("decoder rejects a missing field with its path", () => {
  const raw = fixture();
  delete raw.totals.play_count;
  rejectsAt(raw, "totals.play_count");
  const raw2 = fixture();
  delete raw2.palette;
  rejectsAt(raw2, "palette");
});

test("decoder rejects wrong types with their path", () => {
  const raw = fixture();
  raw.totals.play_count = "4666";
  rejectsAt(raw, "totals.play_count");
  const raw2 = fixture();
  raw2.tracks[3].title = 12;
  rejectsAt(raw2, "tracks[3].title");
  const raw3 = fixture();
  raw3.edition = "sonderausgabe";
  rejectsAt(raw3, "edition");
});

test("decoder rejects references out of range with their path", () => {
  const raw = fixture();
  raw.ohrwurm.track = raw.tracks.length;
  rejectsAt(raw, "ohrwurm.track");
  const raw2 = fixture();
  raw2.erster_ton.first.track = -1;
  rejectsAt(raw2, "erster_ton.first.track");
});

test("available and payload agree", () => {
  const raw = fixture();
  const state = raw.exhibits.find((s) => s.id === "pigment");
  state.available = false;
  state.reason = "no_covers";
  state.detail_de = "Zu wenige Cover.";
  state.detail_en = "Too few covers.";
  // payload still present → rejected
  assert.throws(() => contract.decodeWrappedExhibition(raw), contract.ExhibitionContractError);
  raw.pigment = null;
  const data = contract.decodeWrappedExhibition(raw);
  assert.equal(contract.getExhibitState(data, "pigment").available, false);
  // available exhibit without payload → rejected
  const raw2 = fixture();
  raw2.fluss = null;
  assert.throws(() => contract.decodeWrappedExhibition(raw2), contract.ExhibitionContractError);
});

test("years decoder wants strictly descending years", () => {
  assert.deepEqual(contract.decodeWrappedYears({ years: [2026, 2025], current_year: 2026 }).years, [2026, 2025]);
  assert.throws(() => contract.decodeWrappedYears({ years: [2025, 2026], current_year: 2026 }), contract.ExhibitionContractError);
});

// ------------------------------------------------------------------- format --

test("German formatting", () => {
  assert.equal(format.fmtInt(14212), "14.212");
  assert.equal(format.fmtDuration(6 * 3600 + 12 * 60), "6 Std. 12 Min.");
  assert.equal(format.fmtDuration(912 * 3600), "912 Std.");
  assert.equal(format.fmtDuration(47 * 60), "47 Min.");
  assert.equal(format.fmtDurationLong(912 * 3600), "912 Stunden");
  assert.equal(format.fmtDurationLong(3600), "1 Stunde");
  assert.equal(format.fmtDurationLong(47 * 60), "47 Minuten");
  assert.equal(format.fmtDurationLong(60), "1 Minute");
  assert.equal(format.fmtDate("2026-03-14", 2026), "14. März");
  assert.equal(format.fmtDate("2025-03-14", 2026), "14. März 2025");
  assert.equal(format.fmtMinuteOfDay(161), "02:41");
  assert.equal(format.quote("Laternen"), "„Laternen“");
  assert.equal(format.editionLabel("jahresausgabe", "2027-01-01T00:00:00+01:00", 2026), null, "the annual edition carries no label");
  assert.equal(format.editionLabel("vorpremiere", "2026-05-14T23:59:00+02:00", 2026), "STAND 14. MAI");
});

test("listening time headline: rounded hours, minutes below an hour, never „0 Stunden“", () => {
  assert.deepEqual(format.listeningAmount(282.6 * 3600), { n: 283, unit: "hours" });
  assert.deepEqual(format.listeningAmount(1.6 * 3600), { n: 2, unit: "hours" });
  assert.deepEqual(format.listeningAmount(20 * 60), { n: 20, unit: "minutes" });
  assert.deepEqual(format.listeningAmount(3570), { n: 1, unit: "hours" }, "59.5 minutes round up to an hour, not „60 Minuten“");
  assert.equal(format.fmtListening(282.6 * 3600), "283 Stunden");
  assert.equal(format.fmtListening(3600), "1 Stunde");
  assert.equal(format.fmtListening(20 * 60), "20 Minuten");
  assert.equal(format.fmtListening(60), "1 Minute");
  assert.throws(() => format.listeningAmount(-1), /negative Hörzeit/);
});

test("wrapping keeps a number with the word it counts", () => {
  assert.deepEqual(layout.wrapUnits("gehört: 7. Januar bis 10. Februar."), ["gehört:", "7. Januar", "bis", "10. Februar."]);
  assert.deepEqual(layout.wrapUnits("34 Stunden · 8 % → 0 %"), ["34 Stunden", "·", "8 %", "→", "0 %"]);
  assert.deepEqual(layout.wrapUnits("um 23:00 Uhr"), ["um", "23:00 Uhr"]);
  assert.deepEqual(layout.wrapUnits("bis morgen"), ["bis morgen"], "a no-break space holds");
  const m = { width: (text) => Array.from(text).length, metrics: () => ({ ascent: 1, descent: 0 }) };
  const font = { family: "sans", weight: 400, size: 1, condensed: false, tracking: 0, tabular: false, lineHeight: 1 };
  assert.deepEqual(layout.wrapWords("Am längsten gehört: 34 Stunden.", 22, font, m), ["Am längsten gehört:", "34 Stunden."]);
});

test("every picture has a plain label beside its museum title", () => {
  for (const id of contract.EXHIBIT_IDS) {
    assert.ok(strings.EXHIBIT_PLAIN[id]?.length > 0, `${id}: plain label`);
  }
  assert.equal(strings.EXHIBIT_PLAIN.bohrkern, "Deine Hörzeit");
  assert.equal(strings.EXHIBIT_PLAIN.pigment, "Die Farben deines Jahres");
});

// ------------------------------------------------------- geometry parity ----
// These vectors are the cross-platform contract; the Kotlin geometry test copies them verbatim.

test("parity: spiral point", () => {
  close(geometry.spiralPoint(0, 0, 0, 365, { x: 500, y: 500 }, 400), { x: 500, y: 486.795336 }, "s0");
  close(geometry.spiralPoint(100, 720, 7, 365, { x: 540, y: 600 }, 420), { x: 540, y: 819.810853 }, "s1");
  close(geometry.spiralPoint(364, 1439, 4665, 366, { x: 0, y: 0 }, 1000), { x: -4.349653, y: -996.860811 }, "s2");
});

test("parity: ring arc", () => {
  close(geometry.ringArc(0, 0, 100, 400), { r: 112.5, a0: -1.56556, a1: -1.314233, maxThickness: 21.5 }, "r0");
  close(geometry.ringArc(5, 12, 120, 420), { r: 257.5, a0: 1.576032, a1: 1.82736, maxThickness: 21.5 }, "r1");
  close(geometry.ringArc(11, 23, 200, 500), { r: 487.5, a0: 4.455826, a1: 4.707153, maxThickness: 21.5 }, "r2");
});

test("parity: rug cell", () => {
  assert.deepEqual(geometry.rugCell(0, 3), { col: 0, row: 3 });
  assert.deepEqual(geometry.rugCell(10, 0), { col: 1, row: 3 });
  assert.deepEqual(geometry.rugCell(364, 6), { col: 52, row: 6 });
});

test("parity: treemap rects (4 tiles)", () => {
  close(geometry.squarify([6, 6, 4, 3], { x: 0, y: 0, w: 6, h: 4 }), [
    { x: 0, y: 0, w: 3.789474, h: 2 },
    { x: 0, y: 2, w: 3.789474, h: 2 },
    { x: 3.789474, y: 0, w: 2.210526, h: 2.285714 },
    { x: 3.789474, y: 2.285714, w: 2.210526, h: 1.714286 },
  ], "t0");
  close(geometry.squarify([1, 1, 1, 1], { x: 10, y: 20, w: 200, h: 100 }), [
    { x: 10, y: 20, w: 100, h: 50 },
    { x: 10, y: 70, w: 100, h: 50 },
    { x: 110, y: 20, w: 100, h: 50 },
    { x: 110, y: 70, w: 100, h: 50 },
  ], "t1");
  close(geometry.squarify([8, 1, 1, 1], { x: 0, y: 0, w: 100, h: 100 }), [
    { x: 0, y: 0, w: 72.727273, h: 100 },
    { x: 72.727273, y: 0, w: 27.272727, h: 33.333333 },
    { x: 72.727273, y: 33.333333, w: 27.272727, h: 33.333333 },
    { x: 72.727273, y: 66.666667, w: 27.272727, h: 33.333333 },
  ], "t2");
});

test("parity: Catmull–Rom control points", () => {
  const segs = geometry.catmullRom([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }]);
  close(segs[0], { p0: { x: 0, y: 0 }, cp1: { x: 1.666667, y: 0 }, cp2: { x: 6.666667, y: -1.666667 }, p1: { x: 10, y: 0 } }, "c0");
  close(segs[1], { p0: { x: 10, y: 0 }, cp1: { x: 13.333333, y: 1.666667 }, cp2: { x: 18.333333, y: 8.333333 }, p1: { x: 20, y: 10 } }, "c1");
  const zig = geometry.catmullRom([{ x: 0, y: 0 }, { x: 6, y: 6 }, { x: 12, y: 0 }, { x: 18, y: 6 }]);
  close(zig[1], { p0: { x: 6, y: 6 }, cp1: { x: 8, y: 6 }, cp2: { x: 10, y: 0 }, p1: { x: 12, y: 0 } }, "c2");
});

test("parity: marching squares on 3×3", () => {
  close(geometry.marchingSquares([[0, 0, 0], [0, 10, 0], [0, 0, 0]], 5), [
    { a: { x: 0.5, y: 1 }, b: { x: 1, y: 0.5 } },
    { a: { x: 1, y: 0.5 }, b: { x: 1.5, y: 1 } },
    { a: { x: 0.5, y: 1 }, b: { x: 1, y: 1.5 } },
    { a: { x: 1, y: 1.5 }, b: { x: 1.5, y: 1 } },
  ], "m0");
  close(geometry.marchingSquares([[10, 0, 0], [0, 0, 0], [0, 0, 10]], 5), [
    { a: { x: 0, y: 0.5 }, b: { x: 0.5, y: 0 } },
    { a: { x: 1.5, y: 2 }, b: { x: 2, y: 1.5 } },
  ], "m1");
  close(geometry.marchingSquares([[1, 2, 3], [2, 3, 4], [3, 4, 5]], 3.5), [
    { a: { x: 1.5, y: 1 }, b: { x: 2, y: 0.5 } },
    { a: { x: 0.5, y: 2 }, b: { x: 1, y: 1.5 } },
    { a: { x: 1, y: 1.5 }, b: { x: 1.5, y: 1 } },
  ], "m2");
  assert.deepEqual(geometry.marchingSquares([[0, null], [10, 10]], 5), []);
});

test("parity: salon slot sizes", () => {
  close(geometry.salonFrame({ x: 0, y: 0, w: 900, h: 1000 }, 1, 1000, 1000), { x: 270, y: 270, w: 360, h: 360 }, "f0");
  close(geometry.salonFrame({ x: 0, y: 0, w: 900, h: 1000 }, 2, 250, 1000), { x: 58.23, y: 105.23, w: 189.54, h: 189.54 }, "f1");
  close(geometry.salonFrame({ x: 0, y: 0, w: 1600, h: 900 }, 9, 0, 1000), { x: 1038.52, y: 29.52, w: 66.96, h: 66.96 }, "f2");
  assert.throws(() => geometry.salonFrame({ x: 0, y: 0, w: 900, h: 1000 }, 10, 0, 1), /Rang 10/);
});

test("parity: duotone matrix", () => {
  close(geometry.duotoneMatrix([0, 0, 0], [255, 255, 255]), [0.2126, 0.7152, 0.0722, 0, 0, 0.2126, 0.7152, 0.0722, 0, 0, 0.2126, 0.7152, 0.0722, 0, 0, 0, 0, 0, 1, 0], "d0");
  close(geometry.duotoneMatrix([26, 24, 21], [241, 236, 227]), [
    0.179251, 0.603012, 0.060875, 0, 0.101961,
    0.17675, 0.594598, 0.060025, 0, 0.094118,
    0.171747, 0.577769, 0.058326, 0, 0.082353,
    0, 0, 0, 1, 0,
  ], "d1");
  assert.deepEqual(geometry.applyMatrix(geometry.duotoneMatrix([26, 24, 21], [241, 236, 227]), 0, 0, 0, 255), [26, 24, 21, 255]);
});

test("parity: develop matrix at d = 0, 0.5, 1", () => {
  close(geometry.developMatrix(0), [-1, 0, 0, 0, 1, 0, -0.78, 0, 0, 0.78, 0, 0, -0.55, 0, 0.55, 0, 0, 0, 1, 0], "dev0");
  close(geometry.developMatrix(0.5), [0, 0, 0, 0, 0.5, 0, 0.11, 0, 0, 0.39, 0, 0, 0.225, 0, 0.275, 0, 0, 0, 1, 0], "dev.5");
  close(geometry.developMatrix(1), [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0], "dev1");
});

// ----------------------------------------------------------------- timeline --

test("layer windows and easing", () => {
  assert.equal(timeline.win(0.5, 0, 1), 0.5);
  assert.equal(timeline.win(0.1, 0.2, 0.4), 0);
  assert.equal(timeline.win(0.5, 0.2, 0.4), 1);
  close(timeline.win(0.3, 0.2, 0.4), 0.5);
  assert.equal(timeline.EASE.settle(0), 0);
  assert.equal(timeline.EASE.settle(1), 1);
  assert.ok(timeline.EASE.settle(0.25) > 0.6, "settle front-loads the motion");
});

test("beat quantisation: bpm 120, 3100 → 3500 ms", () => {
  const beat = timeline.beatMs(120);
  assert.equal(beat, 500);
  assert.equal(timeline.quantizeUp(3100, beat), 3500);
  assert.equal(timeline.quantizeUp(3000, beat), 3000);
  assert.equal(timeline.revealStartMs(0.6, 3200, beat), 2000);
  assert.throws(() => timeline.beatMs(0), /BPM/);
  // Dwell: 11 s at 120 bpm stays 11 000 ms; Vernissage adds the 2500 ms lead-in.
  assert.equal(timeline.dwellMs("pigment", 120), 11000);
  assert.equal(timeline.dwellMs("vernissage", 120), 13500);
  assert.equal(timeline.dwellMs("finissage", 120), null);
  assert.equal(timeline.dwellMs("die_fuenf", 120, { guessBoard: true }), null);
});

test("reduced motion: p = 1, no auto-advance, no breathing", () => {
  const plan = timeline.motionPlan(true);
  assert.deepEqual(plan, { drawAtFull: true, transitionMs: 200, autoAdvance: false, breathing: false, particlesMove: false });
  assert.equal(timeline.dwellMs("pigment", 120, { reducedMotion: true }), null);
  let now = 0;
  const clock = new clockLib.StageClock({ startDelayMs: 0, leadMs: 0, drawMs: 3000, instant: true }, () => now);
  assert.equal(clock.progress(), 1);
  now = 50;
  assert.equal(clock.ambientMs(), 0);
});

test("stage clock: delay, lead, pause and ×4", () => {
  let now = 1000;
  const clock = new clockLib.StageClock({ startDelayMs: 1100, leadMs: 2500, drawMs: 3200, instant: false }, () => now);
  now += 1100 + 2500;
  assert.equal(clock.progress(), 0);
  now += 1600;
  close(clock.progress(), 0.5);
  clock.pause();
  now += 5000;
  close(clock.progress(), 0.5);
  clock.resume();
  clock.setRate(4);
  now += 400;
  close(clock.progress(), 1);
  assert.throws(() => clock.setRate(0), /Abspielrate/);
});

test("walk sequence: 14 pictures, no halls, Die Fünf in steps", () => {
  const data = contract.decodeWrappedExhibition(fixture());
  const seq = timeline.buildSequence(data);
  const keys = seq.map((i) => i.id);
  assert.ok(seq.every((i) => i.kind === "exhibit"), "no hall interstitials");
  assert.equal(timeline.SHOWN_TOTAL, 14);
  assert.deepEqual([...new Set(keys)], [...timeline.SHOWN_ORDER], "every shown picture once, in SHOWN_ORDER");
  assert.ok(!keys.includes("sternbild") && !keys.includes("relief"), "sternbild and relief are retired");
  assert.ok(keys.indexOf("salon") < keys.indexOf("fluss"), "the Salon hangs before the Fluss");
  assert.deepEqual(seq.map((i) => i.number).filter((n, i, a) => a.indexOf(n) === i), Array.from({ length: 14 }, (_, i) => i + 1));
  assert.equal(timeline.displayNumber("finissage"), 14);
  assert.throws(() => timeline.displayNumber("sternbild"), /nicht mehr ausgestellt/);
  assert.throws(() => timeline.displayNumber("relief"), /nicht mehr ausgestellt/);
  assert.equal(keys[0], "vernissage");
  assert.equal(keys[1], "erster_ton");
  assert.equal(keys.at(-1), "finissage");
  const steps = seq.filter((i) => i.kind === "exhibit" && i.id === "die_fuenf");
  assert.equal(steps.length, data.die_fuenf.entries.length);
  // The guess opens the chapter, before any rank is revealed; only it waits for the viewer.
  assert.deepEqual(steps.map((i) => i.guessBoard), [true, false, false, false, false]);
  assert.equal(timeline.sequenceIndexOf(seq, "die_fuenf"), seq.indexOf(steps[0]));
  assert.equal(timeline.sequenceIndexOf(seq, "ohrwurm"), keys.indexOf("ohrwurm"));
  assert.equal(seq.indexOf(steps.at(-1)) + 1, timeline.sequenceIndexOf(seq, "ohrwurm"));
});

test("Die Fünf: guess board first, then the countdown #5…#2; #1 is left to the Ohrwurm", () => {
  const data = contract.decodeWrappedExhibition(fixture());
  const s = { data, images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"), fonts: { display: "D", sans: "S", mono: "M" } };
  const frame = grid.computeFrame("story", 1080, { werkschild: true, footnoteLines: 0 });
  const envAt = (step) => scene.makeEnv(s, frame, scene.defaultOptions(data, { step }));
  const board = painters.PAINTERS.die_fuenf.copy(envAt(0));
  assert.equal(board.title, "Was war dein meistgehörter Song?");
  assert.ok(fuenf.isGuessBoard(envAt(0)));
  const ranks = [1, 2, 3, 4].map((step) => fuenf.fuenfEntryForStep(envAt(step)).rank);
  assert.deepEqual(ranks, [5, 4, 3, 2]);
  for (const step of [1, 2, 3, 4]) {
    const entry = data.die_fuenf.entries[ranks[step - 1] - 1];
    assert.equal(painters.PAINTERS.die_fuenf.copy(envAt(step)).title, data.tracks[entry.track].title);
  }
  assert.throws(() => fuenf.fuenfEntryForStep(envAt(0)), /Countdown-Schritt 0/);
  assert.throws(() => fuenf.fuenfEntryForStep(envAt(5)), /Countdown-Schritt 5/);
  assert.equal(fuenf.fuenfStepOfRank(data, 2), 4);
  assert.throws(() => fuenf.fuenfStepOfRank(data, 1), /#1/);
  // Posters print #2 (the last countdown step), never the guess board — same as Android (step 4).
  assert.equal(fuenf.fuenfPosterStep(data), 4);
  assert.equal(fuenf.fuenfEntryForStep(envAt(fuenf.fuenfPosterStep(data))).rank, 2);
});

test("Ohrwurm reveals #1 with the guess: richtig, or knapp daneben with the rank of the pick", () => {
  const data = contract.decodeWrappedExhibition(fixture());
  const s = { data, images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"), fonts: { display: "D", sans: "S", mono: "M" } };
  const frame = grid.computeFrame("story", 1080, { werkschild: true, footnoteLines: 0 });
  const eyebrow = (o) => painters.PAINTERS.ohrwurm.copy(scene.makeEnv(s, frame, scene.defaultOptions(data, o))).eyebrow;
  // The guess result moves into the first note (ohrwurm.guessCorrect/guessWrong); the eyebrow stays plain.
  assert.equal(eyebrow({ guessResult: "correct", guessedTrack: data.die_fuenf.entries[0].track }), "DEIN SONG DES JAHRES");
  const fourth = data.die_fuenf.entries[3];
  assert.equal(eyebrow({ guessResult: "wrong", guessedTrack: fourth.track }), "DEIN SONG DES JAHRES");
  assert.equal(
    strings.t("ohrwurm.guessWrong", { guessed: data.tracks[fourth.track].title, rank: 4 }),
    `Dein Tipp „${data.tracks[fourth.track].title}“ ist Platz 4.`,
  );
  assert.equal(eyebrow({ guessResult: "none" }), "DEIN SONG DES JAHRES");
  assert.throws(() => eyebrow({ guessResult: "wrong", guessedTrack: null }), /ohne getippten Titel/);
});

test("walk sequence: without the Ohrwurm, Die Fünf counts down to #1 instead of asking an unanswered guess", () => {
  const raw = fixture();
  raw.ohrwurm = null;
  const state = raw.exhibits.find((s) => s.id === "ohrwurm");
  Object.assign(state, { available: false, reason: "too_few_plays", detail_de: "zu wenig", detail_en: "too few" });
  const data = contract.decodeWrappedExhibition(raw);
  const steps = timeline.buildSequence(data).filter((i) => i.kind === "exhibit" && i.id === "die_fuenf");
  assert.equal(steps.length, data.die_fuenf.entries.length);
  assert.ok(steps.every((i) => !i.guessBoard));
  const s = { data, images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"), fonts: { display: "D", sans: "S", mono: "M" } };
  const frame = grid.computeFrame("story", 1080, { werkschild: true, footnoteLines: 0 });
  const env = scene.makeEnv(s, frame, scene.defaultOptions(data, { mode: "poster", step: steps.length - 1 }));
  const copy = painters.PAINTERS.die_fuenf.copy(env);
  assert.equal(copy.title, data.tracks[data.die_fuenf.entries[0].track].title);
  const first = scene.makeEnv(s, frame, scene.defaultOptions(data, { mode: "poster", step: 0 }));
  assert.ok(!fuenf.isGuessBoard(first));
  assert.equal(fuenf.fuenfEntryForStep(first).rank, data.die_fuenf.entries.length);
  assert.equal(fuenf.fuenfPosterStep(data), data.die_fuenf.entries.length - 2);
  assert.equal(fuenf.fuenfStepOfRank(data, 1), data.die_fuenf.entries.length - 1);
});

// ------------------------------------------------------------------- grid --

test("poster grid rects for every format", () => {
  for (const f of ["story", "quadrat", "hochformat", "a4"]) {
    const [W, H] = grid.FORMAT_SIZE[f];
    const frame = grid.computeFrame(f, W, { werkschild: true, footnoteLines: 2 });
    const u = frame.u;
    assert.equal(frame.H, H, `${f}: height`);
    const margin = { story: 0.06, quadrat: 0.07, hochformat: 0.07, a4: 0.08 }[f];
    close(frame.m, margin * W, `${f}: m`);
    close(frame.B.x, margin * W + 24 * u, `${f}: B.x`);
    close(frame.A.y, frame.B.y + 72 * u, `${f}: A.y`);
    assert.ok(frame.A.y + frame.A.h + 40 * u <= frame.T.y + 1e-6, `${f}: T below A`);
    assert.ok(frame.T.y + frame.T.h <= frame.foot.y, `${f}: T above footnotes`);
    assert.ok(frame.foot.y + frame.foot.h <= frame.werk.y, `${f}: footnotes above the Werkschild rule`);
    close(frame.werk.w, 0.62 * frame.B.w, `${f}: Werkschild width`);
    close(frame.werk.y + frame.werk.h, frame.B.y + frame.B.h, `${f}: Werkschild at the bottom of B`);
    assert.ok(frame.chips.x + frame.chips.w <= frame.B.x + frame.B.w + 1e-6, `${f}: chips inside B`);
    assert.ok(frame.T.h > 0, `${f}: text block has room`);
  }
  const story = grid.computeFrame("story", 1080, { werkschild: true, footnoteLines: 0 });
  close(story.A.h, story.B.h * 0.56, "story art ratio");
  close(grid.fitStage(1000, 1000), { x: 218.75, y: 0, w: 562.5, h: 1000 }, "stage fit");
});

// -------------------------------------------------------- option semantics --

function copies(overrides) {
  const data = contract.decodeWrappedExhibition(fixture());
  const s = { data, images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"), fonts: { display: "D", sans: "S", mono: "M" } };
  const frame = grid.computeFrame("story", 1080, { werkschild: true, footnoteLines: 0 });
  const opts = scene.defaultOptions(data, { mode: "poster", ...overrides });
  const out = [];
  for (const state of data.exhibits) {
    if (!state.available || state.id === "finissage" || !timeline.isShown(state.id)) continue;
    const steps = timeline.stepsOf(data, state.id);
    for (let step = 0; step < steps; step++) {
      const env = scene.makeEnv(s, frame, { ...opts, step });
      const copy = painters.PAINTERS[state.id].copy(env);
      // What reaches the print: the copy blocks plus the Werkschild lines as composed for these options.
      const werk = layout.werkLines(copy, data, env.opts);
      out.push({ id: state.id, text: [copy.eyebrow, copy.display, copy.title, copy.subtitle, copy.lead, ...copy.notes, ...werk, ...copy.footnotes].filter(Boolean).join(" ¦ ") });
    }
  }
  return { data, out };
}

test("option zahlen=false hides absolute counts", () => {
  const { data, out } = copies({ zahlen: false });
  const plays = format.fmtInt(data.totals.play_count);
  for (const { id, text } of out) {
    assert.ok(!text.includes(plays), `${id} still shows the play count: ${text}`);
    assert.ok(!/\d+ Std\.|\b\d+ Min\.|\d+ Stunden?\b|\d+ Minuten?\b/.test(text), `${id} still shows a duration: ${text}`);
  }
});

test("option abstrakt=true hides every track, artist and album name", () => {
  const { data, out } = copies({ abstrakt: true });
  const names = new Set();
  for (const tr of data.tracks) {
    names.add(tr.title);
    names.add(tr.artist);
    names.add(tr.album);
  }
  for (const a of data.artists) names.add(a.name);
  for (const { id, text } of out) {
    for (const name of names) {
      if (name.length < 4) continue;
      assert.ok(!text.toUpperCase().includes(name.toUpperCase()), `${id} reveals „${name}“: ${text}`);
    }
  }
});

test("option name=false hides the display name", () => {
  const { data, out } = copies({ name: false });
  for (const { id, text } of out) assert.ok(!text.includes(data.user.display_name), `${id} shows the name`);
});

test("strings: placeholders are checked, umlauts are real", () => {
  assert.throws(() => strings.t("regal.title", {}), /album/);
  assert.throws(() => strings.t("vernissage.title", {}), /Text fehlt: vernissage\.title/, "retired keys are gone");
  for (const [key, value] of Object.entries(strings.STRINGS)) {
    assert.ok(!/\b(ae|oe|ue)[a-z]*\b/i.test(value) || /Abstrakt|Queue/.test(value), `${key}: umlaut substitute in „${value}“`);
  }
  assert.equal(contract.EXHIBIT_IDS.filter((id) => strings.EXHIBIT_TITLES[id]).length, 16);
});

test("strings: count templates use the singular for 1", () => {
  assert.equal(strings.tn("regal.footMetaCount", 1, { n: 1 }), "SONGANZAHL UNBEKANNT: 1 ALBUM");
  assert.equal(strings.tn("regal.footMetaCount", 2, { n: 2 }), "SONGANZAHL UNBEKANNT: 2 ALBEN");
  assert.equal(strings.tn("webteppich.current", 1, { days: 1 }), "Gerade läuft eine neue Serie: 1 Tag.");
  assert.equal(strings.tn("webteppich.current", 3, { days: 3 }), "Gerade läuft eine Serie: 3 Tage in Folge.");
  assert.equal(strings.t("fries.discovery", { month: "Mai", n: 1 }), "Die meisten neuen Künstler kamen im Mai dazu: 1.");
  assert.equal(strings.tn("ohrwurm.pause", 1, { days: 1 }), "LÄNGSTE PAUSE 1 TAG");
  assert.equal(strings.tn("salon.footnote", 1, { n: 1, names: "AVA" }), "1 BILD NICHT GELADEN: AVA");
  assert.equal(strings.tn("ohrwurm.material", 1, { plays: "7", days: 1 }), "7 WIEDERGABEN · 1 TAG");
  assert.equal(strings.tn("fin.statStreak", 1), "Tag am Stück");
  assert.equal(strings.tn("fin.heroSub", 1, { dur: "3 Minuten", plays: 1 }), "3 Minuten · 1 Wiedergabe");
  assert.equal(
    strings.t("salon.count", { plays: strings.tn("count.times", 1, { n: 1 }), distinct: strings.tn("salon.distinct", 1, { n: 1 }) }),
    "einmal gehört, 1 Song.",
  );
  assert.equal(
    strings.t("salon.count", { plays: strings.tn("count.times", 312, { n: 312 }), distinct: strings.tn("salon.distinct", 4, { n: 4 }) }),
    "312-mal gehört, 4 verschiedene Songs.",
  );
  for (const key of Object.keys(strings.SINGULAR)) {
    assert.deepEqual(
      [...strings.SINGULAR[key].matchAll(/\{([a-z0-9_]+)\}/gi)].map((m) => m[1]).every((name) => strings.placeholdersOf(key).includes(name)),
      true,
      `${key}: singular uses only placeholders of the plural`,
    );
  }
});

test("strings: both languages have the same keys and placeholders", () => {
  const placeholders = (text) => [...new Set([...text.matchAll(/\{([a-z0-9_]+)\}/gi)].map((m) => m[1]))].sort();
  for (const [name, catalog, german] of [
    ["STRINGS", strings.templateStrings, strings.STRINGS],
    ["SINGULAR", strings.singularStrings, strings.SINGULAR],
  ]) {
    const english = stringsFor(catalog, "en");
    assert.equal(stringsFor(catalog, "de"), german);
    assert.deepEqual(Object.keys(english).sort(), Object.keys(german).sort(), name);
    // "once" needs no count, so an English singular may leave a placeholder out, but never adds one.
    for (const key of Object.keys(german)) {
      if (name === "STRINGS") assert.deepEqual(placeholders(english[key]), placeholders(german[key]), key);
      else assert.ok(placeholders(english[key]).every((it) => strings.placeholdersOf(key).includes(it)), `${name} ${key}`);
    }
  }
});

test("the exhibition speaks English: copy, numbers and dates", () => {
  inEnglish(() => {
    assert.equal(strings.tn("count.times", 1, { n: 1 }), "once");
    assert.equal(format.fmtInt(12345), "12,345");
    assert.equal(format.quote("Song"), "“Song”");
    assert.equal(format.serverText({ plain_de: "Rot", plain_en: "Red" }, "plain"), "Red");
    // Without names nothing in the copy comes from the listener's library.
    for (const { id, text } of copies({ abstrakt: true }).out) {
      assert.doesNotMatch(text, /[äöüß„]|\b(der|das|und|nicht|kein|im|von|mit|für|Uhr|Std|Stunden?|Minuten?|Titel|Wiedergaben?|Tage?)\b/i, `${id}: ${text}`);
    }
  });
  assert.equal(format.serverText({ plain_de: "Rot", plain_en: "Red" }, "plain"), "Rot");
});

/** Story scene and env for `format` (fixture data, optionally edited). */
function envFor(format, edit = (d) => d) {
  const data = edit(contract.decodeWrappedExhibition(fixture()));
  const s = { data, images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"), fonts: { display: "D", sans: "S", mono: "M" } };
  const frame = grid.computeFrame(format, grid.FORMAT_SIZE[format][0], { werkschild: true, footnoteLines: 1 });
  return scene.makeEnv(s, frame, scene.defaultOptions(data, { mode: "poster" }));
}

test("Bohrkern: strata stay positive and fill the core when few days were active", async () => {
  const bohrkern = await import("../src/lib/exhibition/painters/bohrkern.ts");
  for (const format of ["story", "quadrat", "hochformat", "a4"]) {
    for (const activeDays of [3, 25, 150, 336]) {
      const env = envFor(format, (d) => {
        let total = 0;
        d.calendar.forEach((cell, i) => {
          if (i >= activeDays) {
            cell.plays = 0;
            cell.sec = 0;
          } else total += cell.sec;
        });
        d.totals.listening_sec = total;
        return d;
      });
      const list = bohrkern.strata(env);
      for (const s of list) assert.ok(s.h > 0, `${format}/${activeDays}: day ${s.day} has height ${s.h}`);
      const last = list[list.length - 1];
      const top = env.A.y + 0.06 * env.A.h;
      close(last.y + last.h - top, env.A.y + env.A.h - top, `${format}/${activeDays}: stack fills the core`);
    }
  }
});

test("layout: a title longer than two lines shrinks, then ends in an ellipsis", () => {
  const env = envFor("story");
  const m = { width: (text, f) => Array.from(text).length * 0.5 * f.size, metrics: (f) => ({ ascent: 0.8 * f.size, descent: 0.2 * f.size }) };
  const base = painters.PAINTERS.ohrwurm.copy(env);
  const title = "„Ain’t No Mountain High Enough (feat. Tammi Terrell) - Remastered 2011 - Single Version Extended Mix“";
  const { runs } = layout.layoutExhibit({ ...base, title }, env.frame, env.data, env.opts, env.colors, m);
  const lines = runs.filter((r) => r.role === "title").map((r) => r.text);
  assert.equal(lines.length, 2, `title lines: ${JSON.stringify(lines)}`);
  assert.ok(lines[1].endsWith("…"), `second line ends in an ellipsis: ${lines[1]}`);
  const short = layout.layoutExhibit({ ...base, title: "„Bohemian Rhapsody - Remastered 2011“" }, env.frame, env.data, env.opts, env.colors, m);
  const shortLines = short.runs.filter((r) => r.role === "title").map((r) => r.text);
  assert.equal(shortLines.join(" "), "„Bohemian Rhapsody - Remastered 2011“", "a title that fits in two lines keeps every word");
});

test("poster file name", () => {
  const data = contract.decodeWrappedExhibition(fixture());
  assert.equal(poster.posterFileName(data, "jahresuhr", "quadrat"), "loggerythm-2026-05-jahresuhr-quadrat.png");
});

// ------------------------------------------------------------ Finissage card --
// Golden rects (in u) for the summary card with 6 tiles, 5 + 5 list rows and 2 small-print lines.
// LoggeRythmWrappedGeometryTest.finissageMatchesTheWebGoldenRects feeds Android's port the same
// box, u and chips top and expects these same rects.

const FINISSAGE_GOLDEN = {
    story: {"scale": 1, "columns": 1, "head": {"x": 88.8, "y": 152.8, "w": 902.4, "h": 150}, "emblem": {"x": 841.2, "y": 152.8, "w": 150, "h": 150}, "hero": {"x": 88.8, "y": 345.28, "w": 902.4, "h": 260}, "portrait": {"x": 88.8, "y": 345.28, "w": 260, "h": 260}, "stats": {"x": 88.8, "y": 655.76, "w": 902.4, "h": 324}, "artists": {"x": 88.8, "y": 1030.24, "w": 435.2, "h": 364}, "songs": {"x": 556, "y": 1030.24, "w": 435.2, "h": 364}, "accent": {"x": 88.8, "y": 1440.72, "w": 902.4, "h": 64}, "small": {"x": 88.8, "y": 1535.2, "w": 902.4, "h": 64}, "bottom": 1599.2, "rowH": 64},
    quadrat: {"scale": 1, "columns": 2, "head": {"x": 99.6, "y": 163.6, "w": 424.4, "h": 100}, "emblem": null, "hero": {"x": 99.6, "y": 330, "w": 424.4, "h": 220}, "portrait": {"x": 99.6, "y": 370, "w": 180, "h": 180}, "stats": {"x": 99.6, "y": 620.4, "w": 424.4, "h": 344}, "artists": {"x": 556, "y": 163.6, "w": 424.4, "h": 256}, "songs": {"x": 556, "y": 456.53, "w": 424.4, "h": 256}, "accent": {"x": 556, "y": 749.47, "w": 424.4, "h": 48}, "small": {"x": 556, "y": 826.4, "w": 424.4, "h": 60}, "bottom": 886.4, "rowH": 44},
    hochformat: {"scale": 0.95, "columns": 1, "head": {"x": 99.6, "y": 163.6, "w": 880.8, "h": 104.5}, "emblem": {"x": 875.9, "y": 163.6, "w": 104.5, "h": 104.5}, "hero": {"x": 99.6, "y": 297.84, "w": 880.8, "h": 161.5}, "portrait": {"x": 99.6, "y": 297.84, "w": 161.5, "h": 161.5}, "stats": {"x": 99.6, "y": 492.88, "w": 880.8, "h": 224.2}, "artists": {"x": 99.6, "y": 750.62, "w": 424.4, "h": 256.1}, "songs": {"x": 556, "y": 750.62, "w": 424.4, "h": 256.1}, "accent": {"x": 99.6, "y": 1036.46, "w": 880.8, "h": 45.6}, "small": {"x": 99.6, "y": 1100.4, "w": 880.8, "h": 56}, "bottom": 1156.4, "rowH": 44},
    a4: {"scale": 0.95, "columns": 1, "head": {"x": 110.4, "y": 174.4, "w": 859.2, "h": 114}, "emblem": {"x": 855.6, "y": 174.4, "w": 114, "h": 114}, "hero": {"x": 110.4, "y": 318.3, "w": 859.2, "h": 190}, "portrait": {"x": 110.4, "y": 318.3, "w": 190, "h": 190}, "stats": {"x": 110.4, "y": 541.99, "w": 859.2, "h": 247}, "artists": {"x": 110.4, "y": 822.69, "w": 413.6, "h": 342}, "songs": {"x": 556, "y": 822.69, "w": 413.6, "h": 342}, "accent": {"x": 110.4, "y": 1194.58, "w": 859.2, "h": 53.2}, "small": {"x": 110.4, "y": 1266.28, "w": 859.2, "h": 57}, "bottom": 1323.28, "rowH": 60.8},
};

function finissageInput(format, over = {}) {
  const frame = grid.computeFrame(format, grid.FORMAT_SIZE[format][0], { werkschild: false, footnoteLines: 0 });
  return {
    frame,
    input: {
      format, B: frame.B, u: frame.u, chipsY: frame.chips.y,
      reserveActionsU: format === "story" ? 138 : 0,
      tileCount: 6, artistRows: 5, trackRows: 5, smallPrintLines: 2,
      showEmblem: format !== "quadrat", showTempo: false, ...over,
    },
  };
}

test("Finissage layout: golden rects for story, quadrat, hochformat and A4", () => {
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 0.006, `${label}: ${actual} ≠ ${expected}`);
  for (const [format, g] of Object.entries(FINISSAGE_GOLDEN)) {
    const { frame, input } = finissageInput(format);
    const L = finLayout.finissageLayout(input);
    const u = frame.u;
    assert.equal(L.columns, g.columns, `${format}: columns`);
    near(L.scale, g.scale, `${format}: scale`);
    near(L.bottom / u, g.bottom, `${format}: bottom`);
    near(L.rowH / u, g.rowH, `${format}: rowH`);
    for (const key of ["head", "emblem", "hero", "portrait", "stats", "artists", "songs", "accent", "small"]) {
      if (g[key] === null) {
        assert.equal(L[key], null, `${format}: ${key}`);
        continue;
      }
      for (const k of ["x", "y", "w", "h"]) near(L[key][k] / u, g[key][k], `${format}: ${key}.${k}`);
    }
    // Nothing reaches into the chips or (story) into the action band.
    const limit = frame.chips.y - 28 * u - (format === "story" ? 138 * u : 0);
    assert.ok(L.small.y + L.small.h <= limit + 1e-6, `${format}: small print above the chips`);
  }
});

test("Finissage layout: content that cannot fit throws, never clips", () => {
  const { input } = finissageInput("story");
  assert.throws(
    () => finLayout.finissageLayout({ ...input, smallPrintLines: 40 }),
    /Hörjahr: Finissage passt nicht ins Format story \(\d+u > \d+u\)\./,
  );
  assert.throws(() => finLayout.finissageLayout({ ...input, tileCount: 0 }), /0 Kacheln/);
  assert.throws(() => finLayout.finissageLayout({ ...input, smallPrintLines: -1 }), /-1 Zeilen Kleingedrucktem/);
  // A finished year with every picture loaded has no small print: no block, no gap for it.
  const bare = finLayout.finissageLayout({ ...input, smallPrintLines: 0 });
  assert.equal(bare.small.h, 0);
  assert.ok(Math.abs(bare.small.y - bare.bottom) < 1e-6, "accent ends the card");
});

test("layout: every shown picture fits every format with fixture text (no overflow throw)", () => {
  const data = contract.decodeWrappedExhibition(fixture());
  const s = { data, images: images.failedImageBank(images.collectImageUrls(data), "test: keine Bilder"), fonts: { display: "D", sans: "S", mono: "M" } };
  const m = { width: (text, f) => Array.from(text).length * 0.55 * f.size, metrics: (f) => ({ ascent: 0.8 * f.size, descent: 0.2 * f.size }) };
  const variants = [{}, { werkschild: true }, { zahlen: false }, { abstrakt: true }, { name: false }];
  const fits = () => {
    for (const format of ["story", "quadrat", "hochformat", "a4"]) {
      for (const id of timeline.availableExhibits(data)) {
        if (id === "finissage") continue;
        for (let step = 0; step < timeline.stepsOf(data, id); step++) {
          for (const v of variants) {
            const opts = scene.defaultOptions(data, { mode: format === "story" ? "story" : "poster", step, ...v });
            const comp = poster.compose(s, id, format, grid.FORMAT_SIZE[format][0], opts, m);
            const { runs } = layout.layoutExhibit(comp.copy, comp.frame, data, comp.env.opts, comp.env.colors, m);
            assert.ok(runs.length > 0, `${format}/${id}/${step}: no text`);
            // Vernissage and Pigment explain their art in a note, the Erster Ton needs no key; every chart has a legend.
            const explained = id === "vernissage" || id === "pigment"
              ? comp.copy.notes.length > 0
              : id === "erster_ton" || fuenf.isGuessBoard(comp.env) || runs.some((r) => r.role === "legend");
            assert.ok(explained, `${format}/${id}/${step}: the art is not explained`);
            for (const r of runs) {
              if (r.role === "legend") assert.ok(r.font.size >= 22 * comp.frame.u - 1e-6, `${format}/${id}: legend at ${r.font.size / comp.frame.u}u`);
            }
          }
        }
      }
    }
  };
  fits();
  inEnglish(fits);
});
