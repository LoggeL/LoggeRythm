import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const readSrc = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), "utf8");

test("fullscreen.module.css keeps dark surfaces on the poster readable and the type fitting its measure", () => {
  const css = readSrc("components/now-playing/fullscreen.module.css");

  // Queue, lyrics and similar tracks keep the app's light-on-dark tokens on top of any cover colour.
  assert.match(css, /\.dark,\s*\.sheet,\s*\.sticker\s*\{[\s\S]*?--foreground:\s*#f4f0e6/);
  assert.match(css, /\.sheet\s*\{[\s\S]*?background:\s*var\(--dark\)/);
  // Letter spacing sits on the sized rows; inherited em values would overflow the column.
  assert.match(css, /\.typeRow,\s*\.typeMeasure > span\s*\{\s*letter-spacing/);
  // Party mode hides chrome and cursor when idle.
  assert.match(css, /\.root\[data-idle="true"\]\s*\{\s*cursor:\s*none/);
  assert.match(css, /prefers-reduced-motion/);
});

test("KaraokeLine keeps its fill clean and its word gaps in the lyrics dock", () => {
  const karaokeLine = readSrc("components/KaraokeLine.tsx");

  // KaraokeLine clears inherited text-shadow on bg-clip-text gradient words so fill never muddies,
  // and keeps the word separator outside the inline-block wrapper so spaces never collapse.
  assert.match(karaokeLine, /bg-clip-text text-transparent \[text-shadow:none\]/);
  assert.match(karaokeLine, /<\/span>\s*\{sep\}/);
});

test("the karaoke view takes the poster's place, so the words are never shown twice", () => {
  const css = readSrc("components/now-playing/fullscreen.module.css");
  assert.match(css, /\.sheet\[data-view="lyrics"\]\s*\{[\s\S]*?left:\s*0;[\s\S]*?width:\s*auto;[\s\S]*?background:\s*transparent/);
  assert.match(css, /\.poster\[data-covered="true"\]\s*\{\s*visibility:\s*hidden/);
  const shell = readSrc("components/now-playing/NowPlaying.tsx");
  assert.match(shell, /data-covered=\{view === "lyrics" \? "true" : undefined\}\s*inert=\{view === "lyrics"\}/);
});

test("the sung word keeps its faint rest, and the karaoke stage pads by its own height", () => {
  const css = readSrc("components/now-playing/fullscreen.module.css");
  // Two layers: the ink as far as sung, the faint one under the whole word.
  assert.match(css, /\.inking\s*\{[\s\S]*?background-size:\s*var\(--sung\) 100%, 100% 100%;/);
  const word = readSrc("components/now-playing/InkedWord.tsx");
  assert.doesNotMatch(word, /backgroundSize/);
  assert.match(word, /"--sung":/);
  assert.match(css, /\.verses \.inking\s*\{[\s\S]*?text-shadow:\s*none/);

  // The stage is shorter than the screen: viewport padding would push the lines out of it.
  assert.match(css, /\.reading\s*\{[\s\S]*?container-type:\s*size/);
  assert.match(css, /\.verses\[data-timed="true"\]\s*\{\s*padding-block:[^;]*cqh/);
  assert.doesNotMatch(css.slice(css.indexOf(".reading {"), css.indexOf(".translation {")), /\dvh\b/);
});

test("a phone held sideways keeps a stage: one rail row, one control row", () => {
  const css = readSrc("components/now-playing/fullscreen.module.css");
  const sideways = css.slice(css.indexOf("@media (max-height: 520px) and (min-width: 520px)"));
  assert.match(sideways, /grid-template-areas:\s*"close tabs tools"/);
  assert.match(sideways, /\.controls\s*\{\s*grid-template-columns:\s*auto minmax\(0, 1fr\)/);
});
