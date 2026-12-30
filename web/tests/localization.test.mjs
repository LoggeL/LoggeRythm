import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { findHardcodedText, findInTree } from "../scripts/find-hardcoded-text.mjs";
import {
  defineStrings, formatDate, formatNumber, getLocale, LOCALE_STORAGE_KEY, setLocale, stringsFor, subscribeLocale,
} from "../src/lib/i18n.ts";
import { formatCompact, formatRelativeDate } from "../src/lib/format.ts";
import { userMessage } from "../src/lib/userMessage.ts";

const src = new URL("../src/", import.meta.url);
const catalogFiles = readdirSync(src, { recursive: true }).filter((file) => /(^|\/)([a-z]\w*S|s)trings\.ts$/.test(file)).sort();

const inEnglish = (run) => {
  setLocale("en");
  try { return run(); } finally { setLocale("de"); }
};

test("the interface starts in German and answers in the language chosen last", () => {
  const strings = defineStrings({ de: { queue: "Warteschlange" }, en: { queue: "Queue" } });
  assert.equal(getLocale(), "de");
  assert.equal(strings.queue, "Warteschlange");
  assert.equal(inEnglish(() => strings.queue), "Queue");
  assert.equal(strings.queue, "Warteschlange");
  assert.equal(stringsFor(strings, "en").queue, "Queue");
});

test("a change is announced once, and an unknown language is refused", () => {
  let calls = 0;
  const stop = subscribeLocale(() => { calls += 1; });
  setLocale("en");
  setLocale("en");
  setLocale("de");
  stop();
  setLocale("en");
  setLocale("de");
  assert.equal(calls, 2);
  assert.throws(() => setLocale("fr"), /Unsupported app language: fr/);
  assert.equal(getLocale(), "de");
});

test("a choice the browser cannot store throws and changes nothing", () => {
  globalThis.window = { localStorage: { setItem(key) { assert.equal(key, LOCALE_STORAGE_KEY); throw new Error("quota"); } } };
  try {
    assert.throws(() => setLocale("en"), /quota/);
    assert.equal(getLocale(), "de");
  } finally {
    delete globalThis.window;
  }
});

test("numbers, dates and errors follow the language", () => {
  const day = new Date(2026, 11, 30, 15, 5);
  const both = (run) => [run(), inEnglish(run)];
  assert.deepEqual(both(() => formatNumber(1234.5)), ["1.234,5", "1,234.5"]);
  assert.deepEqual(both(() => formatCompact(1_839_543)).map((text) => text.replace(/\s/g, " ")), ["1,8 Mio.", "1.8M"]);
  assert.deepEqual(both(() => formatDate(day, { dateStyle: "medium" })), ["30.12.2026", "Dec 30, 2026"]);
  assert.deepEqual(both(() => formatRelativeDate(new Date(Date.now() - 86_400_000).toISOString())), ["gestern", "yesterday"]);
  assert.deepEqual(both(() => userMessage(new Error("Failed to fetch"))), ["Keine Verbindung zum Server.", "No connection to the server."]);
});

/** Pairs up both languages of a catalog, leaf by leaf. */
function leaves(de, en, path, found = []) {
  if (de !== null && typeof de === "object") {
    assert.deepEqual(Object.keys(en).sort(), Object.keys(de).sort(), `${path} has the same entries in both languages`);
    for (const key of Object.keys(de)) leaves(de[key], en[key], `${path}.${key}`, found);
  } else {
    assert.equal(typeof en, typeof de, `${path} has the same kind of entry in both languages`);
    found.push({ path, de, en });
  }
  return found;
}

test("every catalog has the same entries in both languages, and no German in the English half", async () => {
  assert.ok(catalogFiles.length > 0);
  for (const file of catalogFiles) {
    for (const [name, strings] of Object.entries(await import(new URL(file, src)))) {
      let german;
      try { german = stringsFor(strings, "de"); } catch { continue; } // a helper exported next to the catalog
      for (const { path, en } of leaves(german, stringsFor(strings, "en"), `${file}: ${name}`)) {
        const text = typeof en === "function" ? String(en) : en;
        if (typeof text !== "string") continue;
        assert.doesNotMatch(text, /[äöüÄÖÜß„]|\b(der|das|und|nicht|kein|keine|wird|werden|ist|dein|deine|ein|eine|mit|auf|für)\b/, `${path} is English`);
      }
    }
  }
});

test("the finder reports text outside a catalog and reads that freeze the language", () => {
  const kinds = (source) => findHardcodedText(source, "src/Example.tsx").map(({ kind }) => kind);
  assert.deepEqual(kinds(`const a = <p title="Settings">Queue</p>;`), ["text", "text"]);
  assert.deepEqual(kinds(`const a = <p>{open ? "Close" : "Open"}</p>;`), ["text", "text"]);
  assert.deepEqual(kinds(`throw new Error("Die Antwort ist leer.");`), ["text"]);
  assert.deepEqual(kinds(`const f = (n: number) => n.toLocaleString("de-DE");`), ["locale", "locale"]);
  assert.deepEqual(kinds(`import { xStrings } from "./xStrings";\nconst T = [xStrings.a]; const f = () => xStrings.a;`), ["frozen"]);
  assert.deepEqual(kinds(`const a = <p className="flex" id="x">LoggeRythm · 3 MB</p>;`), []);
  assert.deepEqual(kinds(`// i18n-ignore: name of a playlist on Deezer\nconst a = "Die Charts";`), []);
});

test("all interface text is in a language catalog", () => {
  const findings = findInTree();
  assert.deepEqual(findings.map(({ file, line, kind, text }) => `${file}:${line} [${kind}] ${text}`), []);
});

test("clock times read naturally in both languages", () => {
  const time = new Date(2026, 0, 5, 14, 5);
  const options = { hour: "2-digit", minute: "2-digit" };
  try {
    assert.equal(formatDate(time, options), "14:05");
    setLocale("en");
    assert.equal(formatDate(time, options).replace(/\s/gu, " "), "2:05 PM");
  } finally {
    setLocale("de");
  }
});
