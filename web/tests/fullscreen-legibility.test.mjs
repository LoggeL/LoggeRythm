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

test("LyricsPanel and KaraokeLine keep text legible in the text sheet", () => {
  const lyricsPanel = readSrc("components/now-playing/LyricsPanel.tsx");
  const karaokeLine = readSrc("components/KaraokeLine.tsx");

  // LyricsPanel active/inactive lines have crisp text-shadow, raised contrast, and no horizontal pill clipping.
  assert.match(lyricsPanel, /overflow-y-auto overflow-x-hidden/);
  assert.doesNotMatch(lyricsPanel, /ring-1 ring-white\/\[0\.09\][^"]*scale-\[/, "active bordered pill must not scale past scroll container");
  assert.match(lyricsPanel, /text-shadow/);
  assert.doesNotMatch(lyricsPanel, /text-foreground\/30\b/, "inactive lyrics must not drop to 30% opacity");

  // KaraokeLine clears inherited text-shadow on bg-clip-text gradient words so fill never muddies,
  // and keeps the word separator outside the inline-block wrapper so spaces never collapse.
  assert.match(karaokeLine, /bg-clip-text text-transparent \[text-shadow:none\]/);
  assert.match(karaokeLine, /<\/span>\s*\{sep\}/);
});
