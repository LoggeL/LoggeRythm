import assert from "node:assert/strict";
import test from "node:test";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KaraokeScorer } from "../src/lib/karaoke/scoring.ts";
import { compileSource, moduleUrl } from "./support/compile.mjs";

const feedbackUrl = await compileSource("src/lib/karaoke/phraseFeedback.ts", {
  "./practice": import.meta.resolve("../src/lib/karaoke/practice.ts"),
  "./scoring": import.meta.resolve("../src/lib/karaoke/scoring.ts"),
});
const { getPhraseFeedback } = await import(feedbackUrl);
const { default: PhraseFeedback } = await import(await compileSource(
  "src/components/karaoke/PhraseFeedback.tsx",
  {
    "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    "@/components/icons": moduleUrl("export const RepeatIcon = () => null;"),
    "@/lib/format": import.meta.resolve("../src/lib/format.ts"),
    "@/lib/karaoke/phraseFeedback": feedbackUrl,
    "./phraseFeedback.module.css": moduleUrl("export default {};"),
  },
));

function note(start, end, text, rap = false) {
  return { start, end, text, rap, midi: 69, midi_float: 69, confidence: 1, golden: false };
}

function sing(scorer, start, duration, midi, level = 0) {
  for (let frame = 0; frame < Math.round(duration * 20); frame++) {
    scorer.evaluateFrame(start + (frame + 0.5) / 20, midi, 0.05, level);
  }
}

function practiceButtons(node) {
  if (!isValidElement(node)) return [];
  if (node.type === "button") return [node];
  return Children.toArray(node.props.children).flatMap(practiceButtons);
}

const lyrics = { synced: true, lines: [{ t: 1, text: "Leise" }, { t: 3, text: "Laut" }] };
const pitch = { notes: [note(1, 2, "Leise"), note(3, 4, "Laut")] };

test("evaluated duration includes misses, excludes unplayed time and respects reset", () => {
  const scorer = new KaraokeScorer(pitch.notes);
  sing(scorer, 1, 0.4, null);
  scorer.finalizeSong();
  assert.ok(Math.abs(scorer.getNoteCreditedDuration(0) - 0.4) < 1e-8);
  assert.equal(scorer.getNoteCoverage(0), 0);
  assert.equal(scorer.getNoteCreditedDuration(1), 0);
  assert.throws(() => scorer.getNoteCreditedDuration(2), /Notenindex/);
  scorer.reset();
  assert.equal(scorer.getNoteCreditedDuration(0), 0);
});

test("a missed long note has more weight than a short hit and gets a pitch cue", () => {
  const melody = { notes: [note(1, 2, "Leise"), note(3, 3.2, "und"), note(3.2, 4, "Laut")] };
  const scorer = new KaraokeScorer(melody.notes);
  sing(scorer, 1, 1, 69);
  sing(scorer, 3, 0.2, 69);
  sing(scorer, 3.2, 0.8, 63);
  scorer.finalizeSong();
  const before = scorer.getSnapshot();
  const result = getPhraseFeedback(lyrics, melody, 5, scorer);
  assert.equal(result.best.percent, 100);
  assert.equal(result.practice.percent, 20);
  assert.equal(result.practice.tip, "Halte A4 bei „Laut“.");
  assert.deepEqual(scorer.getSnapshot(), before);
});

test("word timing and original indices survive non-chronological lyrics, gaps and a skipped line", () => {
  const words = { synced: true, lines: [
    { t: 6, text: "Später" },
    { t: 1, text: "Leise", words: [{ t: 1, end: 2, text: "Leise" }] },
    { t: 5, text: "Laut", words: [{ t: 3, end: 4, text: "Laut" }] },
  ] };
  const track = { notes: [
    note(1, 2, "Leise"), note(2.1, 2.9, null), note(3, 4, "Laut", true), note(6, 8, "Später"),
  ] };
  const scorer = new KaraokeScorer(track.notes);
  sing(scorer, 1, 1, 69);
  sing(scorer, 2.1, 0.8, null);
  sing(scorer, 3, 0.5, null, 0.08);
  sing(scorer, 3.5, 0.5, null);
  sing(scorer, 6, 0.4, null);
  scorer.finalizeSong();
  const result = getPhraseFeedback(words, track, 9, scorer);
  assert.equal(result.best.index, 1);
  assert.equal(result.best.percent, 100);
  assert.equal(result.practice.index, 2);
  assert.equal(result.practice.start, 3);
  assert.equal(result.practice.percent, 40);
  assert.equal(result.practice.tip, "Sprich „Laut“ im Takt.");
  let practiced;
  const view = PhraseFeedback({
    lyrics: words, pitch: track, duration: 9, scorer,
    onPractice: (index) => { practiced = index; },
  });
  const html = renderToStaticMarkup(view);
  assert.match(html, /Zeile bei 0:03 üben: Laut/);
  const buttons = practiceButtons(view);
  assert.equal(buttons.length, 1);
  buttons[0].props.onClick();
  assert.equal(practiced, 2);
});

test("a note crossing a line break is assigned once, to the larger overlap", () => {
  const track = { notes: [note(1, 2, "Leise"), note(2.9, 3.9, "Laut")] };
  const scorer = new KaraokeScorer(track.notes);
  sing(scorer, 1, 1, 69);
  sing(scorer, 2.9, 1, null);
  scorer.finalizeSong();
  const result = getPhraseFeedback(lyrics, track, 5, scorer);
  assert.equal(result.best.percent, 100);
  assert.equal(result.practice.percent, 0);
});

test("no fabricated comparison for silent, skipped, unsynced or equally perfect lines", () => {
  const scorer = new KaraokeScorer(pitch.notes);
  scorer.finalizeSong();
  assert.equal(getPhraseFeedback(lyrics, pitch, 5, scorer), null);
  scorer.reset();
  sing(scorer, 1, 0.75, 69);
  assert.equal(getPhraseFeedback(lyrics, pitch, 5, scorer), null);
  sing(scorer, 3, 1, 69);
  scorer.finalizeSong();
  assert.equal(getPhraseFeedback({ ...lyrics, synced: false }, pitch, 5, scorer), null);
  const result = getPhraseFeedback(lyrics, pitch, 5, scorer);
  assert.equal(result.best.percent, 100);
  assert.equal(result.practice, null);
  assert.throws(() => getPhraseFeedback(lyrics, { notes: [] }, 5, scorer), /Noten/);
});
