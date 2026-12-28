import assert from "node:assert/strict";
import test from "node:test";
import { compileSource } from "./support/compile.mjs";

const themeUrl = new URL("../src/lib/fullscreenTheme.ts", import.meta.url).href;
const poster = await import(await compileSource("src/lib/poster.ts", { "./fullscreenTheme": themeUrl }, "poster"));
const { contrastRatio } = await import(themeUrl);

test("posterInks mixes a readable two-ink print from any cover colour", () => {
  for (let red = 0; red <= 255; red += 51) {
    for (let green = 0; green <= 255; green += 51) {
      for (let blue = 0; blue <= 255; blue += 51) {
        const { paper, ink } = poster.posterInks([red, green, blue]);
        assert.ok(contrastRatio(paper, ink) >= poster.MIN_INK_CONTRAST, `unreadable for ${red},${green},${blue}`);
      }
    }
  }
  assert.deepEqual(poster.posterInks(null), poster.BRAND_INKS);
  assert.ok(contrastRatio(poster.BRAND_INKS.paper, poster.BRAND_INKS.ink) >= poster.MIN_INK_CONTRAST);
});

test("fitPosterRows keeps every word, in order, inside the box", () => {
  const widths = [310, 240, 150, 420, 90, 380, 200];
  const space = 22;
  const options = { lineHeight: 0.92, maxRows: 5, maxSize: 400 };
  for (const box of [{ width: 1100, height: 700 }, { width: 360, height: 240 }, { width: 2400, height: 300 }]) {
    const rows = poster.fitPosterRows(widths, space, box, options);
    assert.equal(rows[0].from, 0);
    assert.equal(rows.at(-1).to, widths.length);
    rows.forEach((row, i) => {
      if (i) assert.equal(row.from, rows[i - 1].to);
      const natural = widths.slice(row.from, row.to).reduce((sum, w) => sum + w, 0) + space * (row.to - row.from - 1);
      assert.ok((natural / 100) * row.size <= box.width + 0.5, "row wider than its column");
    });
    assert.ok(rows.reduce((sum, row) => sum + row.size * 0.92, 0) <= box.height + 0.5, "block taller than its box");
  }
  // One short word is capped instead of filling the screen.
  assert.equal(poster.fitPosterRows([60], space, { width: 1000, height: 800 }, options)[0].size, 400);
  assert.deepEqual(poster.fitPosterRows([], space, { width: 1000, height: 800 }, options), []);
  assert.deepEqual(poster.fitPosterRows(widths, space, { width: 0, height: 800 }, options), []);
});

test("the active line keeps attached punctuation and does not change the source timestamps", () => {
  const words = ["(", "Test", ")", "passt", "!"].map((text, t) => ({ text, t, end: t + 1 }));
  const line = { t: 0, text: "(Test) passt!", words };
  assert.deepEqual(poster.displayWords(line), [
    { t: 0, end: 3, text: "(Test)" }, { t: 3, end: 5, text: "passt!" },
  ]);
  assert.deepEqual(poster.posterWords(line).map((w) => w.text), ["(Test)", "passt!"]);
  assert.deepEqual(poster.displayWords({ ...line, text: "Abweichender Text" }), words);
  assert.equal(words[0].text, "(");
});

test("posterWords prefers timed words and marks an empty line as a break", () => {
  const timed = poster.posterWords({ t: 1, text: "Halt mich", words: [{ t: 1, end: 1.4, text: " Halt " }, { t: 1.4, end: 2, text: "mich" }] });
  assert.deepEqual(timed.map((w) => w.text), ["Halt", "mich"]);
  assert.deepEqual(timed[0].timing, { t: 1, end: 1.4 });
  assert.deepEqual(poster.posterWords({ t: 1, text: "  fest  bleiben " }), [
    { text: "fest", timing: null },
    { text: "bleiben", timing: null },
  ]);
  assert.deepEqual(poster.posterWords({ t: 1, text: "" }), [{ text: "♪", timing: null }]);
});

test("countInDots counts into a line after a real break and never guesses one", () => {
  assert.equal(poster.countInDots(7.1, 10, 0), 1);
  assert.equal(poster.countInDots(8.5, 10, 0), 2);
  assert.equal(poster.countInDots(9.9, 10, 0), 3);
  assert.equal(poster.countInDots(5, 10, 0), null, "too early");
  assert.equal(poster.countInDots(10, 10, 0), null, "already singing");
  assert.equal(poster.countInDots(8, 10, 6), null, "short gap");
  assert.equal(poster.countInDots(8, 10, null), null, "unknown end of the singing");
  assert.equal(poster.countInDots(8, null, 0), null, "no next line");
});

test("rippleAt travels outwards through the level history", () => {
  const history = [1, 0, 0, 0];
  assert.equal(poster.rippleAt(history, 0), 1);
  assert.equal(poster.rippleAt(history, 1), 0);
  assert.ok(poster.rippleAt([0, 0, 0, 1], 1) > 0);
  assert.ok(poster.rippleAt([1, 1, 1, 1], 1) < poster.rippleAt([1, 1, 1, 1], 0), "weaker at the edge");
  assert.equal(poster.rippleAt([], 0.5), 0);
});

test("reactionLeftPct places a reaction ID on the same spot of every screen", () => {
  for (const id of ["a1b2c3d4e5f6", "000000000000", "ff99aa11bb22"]) {
    const pct = poster.reactionLeftPct(id);
    assert.ok(Number.isFinite(pct) && pct >= 14 && pct < 86, `expected ${pct} in [14, 86)`);
  }
  assert.equal(poster.reactionLeftPct("a1b2c3d4e5f6"), poster.reactionLeftPct("a1b2c3d4e5f6"));
});

test("sungUntil knows the end of a sung line only from its word timings", () => {
  assert.equal(poster.sungUntil(null), 0);
  assert.equal(poster.sungUntil({ t: 4, text: "da da", words: [{ t: 4, end: 4.5, text: "da" }, { t: 5, end: 6, text: "da" }] }), 6);
  assert.equal(poster.sungUntil({ t: 4, text: "line only" }), null);
  assert.equal(poster.sungUntil({ t: 9, text: "" }), 9);
});

test("a line takes over with its first heard word, but at most a second early", () => {
  const line = (...starts) => ({ t: 10, text: "a", words: starts.map((t) => ({ t, end: t + 0.2, text: "a" })) });
  assert.equal(poster.lineStartsAt({ t: 10, text: "a" }), 10);
  assert.equal(poster.lineStartsAt(line(9.6)), 9.6);
  assert.equal(poster.lineStartsAt(line(10.4)), 10);
  assert.equal(poster.lineStartsAt(line(6.5)), 9);
});
