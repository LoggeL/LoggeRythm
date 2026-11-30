import assert from "node:assert/strict";
import test from "node:test";
import { JELLYFIN_PRESET, downloadChoices, previewFilename } from "../src/lib/downloadTemplates.ts";

const template = (id, name, is_default = false) => ({
  id,
  name,
  track_pattern: "{title}",
  playlist_pattern: "{index} {title}",
  is_default,
});

test("without templates only the server default is offered", () => {
  assert.deepEqual(downloadChoices("Als MP3 herunterladen", []), [
    { label: "Als MP3 herunterladen", templateId: null },
  ]);
});

test("the default template comes first and is requested without an id", () => {
  const choices = downloadChoices("Export", [template(1, "Auto"), template(2, "DJ", true), template(3, "Archiv")]);
  assert.deepEqual(choices, [
    { label: "Export – DJ", templateId: null },
    { label: "Export – Auto", templateId: 1 },
    { label: "Export – Archiv", templateId: 3 },
  ]);
});

test("templates without a default still offer the built-in default", () => {
  assert.deepEqual(downloadChoices("Export", [template(4, "DJ")]), [
    { label: "Export – Standard", templateId: null },
    { label: "Export – DJ", templateId: 4 },
  ]);
});

test("two defaults are reported instead of silently picking one", () => {
  assert.throws(
    () => downloadChoices("Export", [template(1, "A", true), template(2, "B", true)]),
    /Mehr als eine Standard-Download-Vorlage: A, B/,
  );
});

test("preview fills placeholders, keeps unknown ones visible and sanitizes values", () => {
  assert.equal(previewFilename("{index} - {artist} - {title}"), "01 - Daft Punk - One More Time.mp3");
  assert.equal(previewFilename("{bpm} {title}"), "{bpm} One More Time.mp3");
  assert.equal(previewFilename("   "), "");
});

test("preview renders folder segments for the Jellyfin preset", () => {
  assert.equal(previewFilename(JELLYFIN_PRESET.playlist_pattern), "Daft Punk/Discovery/1-01 One More Time.mp3");
  assert.equal(previewFilename(JELLYFIN_PRESET.track_pattern), "Daft Punk - One More Time.mp3");
});
