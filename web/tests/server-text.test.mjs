import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { setLocale } from "../src/lib/i18n.ts";
import { SERVER_STRINGS, serverText } from "../src/lib/serverStrings.ts";
import { userMessage } from "../src/lib/userMessage.ts";

const inEnglish = (run) => {
  setLocale("en");
  try { return run(); } finally { setLocale("de"); }
};
const placeholders = (text) => Array.from(text.matchAll(/\{(\w+)\}/g), ([, name]) => name).sort();

test("server texts stay German in German and are translated in English", () => {
  assert.equal(serverText("Weil du Nachtfalter gehört hast"), "Weil du Nachtfalter gehört hast");
  assert.equal(inEnglish(() => serverText("Weil du Nachtfalter gehört hast")), "Because you listened to Nachtfalter");
  assert.equal(inEnglish(() => serverText("Künstler 27 ist nicht in deiner Bibliothek.")), "Artist 27 isn’t in your library.");
  assert.equal(inEnglish(() => serverText("Gesang wird isoliert (3/12)...")), "Isolating vocals (3/12)…");
});

test("a server text without a translation is shown as it came", () => {
  assert.equal(inEnglish(() => serverText("Ein ganz neuer Satz.")), "Ein ganz neuer Satz.");
  assert.equal(inEnglish(() => serverText("toString")), "toString");
});

test("an API error reads English in the English interface", () => {
  const error = Object.assign(new Error("API /auth/login: Das aktuelle Passwort stimmt nicht."), { userMessage: "Das aktuelle Passwort stimmt nicht." });
  assert.equal(userMessage(error), "Das aktuelle Passwort stimmt nicht.");
  assert.equal(inEnglish(() => userMessage(error)), "The current password is wrong.");
});

test("both sides use the same values", () => {
  for (const [de, en] of Object.entries(SERVER_STRINGS)) assert.deepEqual(placeholders(en), placeholders(de), de);
});

test("every German sentence is still one the API sends", () => {
  const api = new URL("../../api/app/", import.meta.url);
  const source = readdirSync(api, { recursive: true })
    .filter((file) => file.endsWith(".py"))
    .map((file) => readFileSync(new URL(file, api), "utf8"))
    .join("\n")
    .replace(/["']\s*\n\s*f?["']/g, ""); // adjacent literals form one sentence
  const blank = (text) => text.replace(/\{[^{}"\n]*\}/g, "{}"); // a value in a sentence, not a Python dict
  const sent = blank(source);
  const unknown = Object.keys(SERVER_STRINGS).filter((de) => !sent.includes(blank(de)));
  assert.deepEqual(unknown, []);
});
