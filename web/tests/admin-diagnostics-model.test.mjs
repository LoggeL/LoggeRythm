import assert from "node:assert/strict";
import test from "node:test";

import {
  AdminDiagnosticsContractError,
  decodeAdminDiagnosticEventsPage,
  decodeAdminDiagnosticsOverview,
  diagnosticKey,
  formatDetailEntries,
} from "../src/lib/adminDiagnostics.ts";

function overview(overrides = {}) {
  return {
    days: 7,
    retention_days: 90,
    since: "2026-11-23T10:00:00Z",
    total_events: 5,
    codes: [
      {
        kind: "smart",
        code: "alignment-failed",
        count: 4,
        users: 2,
        devices: 3,
        first_seen: "2026-11-24T10:00:00Z",
        last_seen: "2026-11-30T09:00:00Z",
        top_app_versions: [{ app_version: "1.0.36", count: 2 }],
      },
    ],
    ...overrides,
  };
}

function eventRow(overrides = {}) {
  return {
    id: 12,
    event_id: "0c7e6a4e-8a4f-4a39-9a0e-3f0f1a2b3c4d",
    user_id: 3,
    user_display_name: "Mia",
    kind: "mixer",
    code: "underrun-burst",
    detail: { count: 7, ratio: 0.125, recovered: true, stage: "decode" },
    from_track_id: null,
    to_track_id: null,
    app_version: "1.0.36",
    device_model: "Pixel 8",
    android_sdk: 35,
    created_at_ms: 1790000000000,
    received_at: "2026-11-30T09:00:00Z",
    ...overrides,
  };
}

test("decodes the diagnostics overview", () => {
  const decoded = decodeAdminDiagnosticsOverview(overview());
  assert.equal(decoded.total_events, 5);
  assert.equal(decoded.codes[0].devices, 3);
  assert.equal(diagnosticKey(decoded.codes[0]), "smart:alignment-failed");
});

test("rejects an overview that breaks the contract, naming the field", () => {
  assert.throws(
    () => decodeAdminDiagnosticsOverview(overview({ codes: [{ ...overview().codes[0], kind: "crossfade" }] })),
    (error) => error instanceof AdminDiagnosticsContractError && error.path === "Diagnose.codes[0].kind",
  );
  assert.throws(
    () => decodeAdminDiagnosticsOverview(overview({ since: "gestern" })),
    /Diagnose\.since/,
  );
  assert.throws(() => decodeAdminDiagnosticsOverview(overview({ total_events: -1 })), /total_events/);
});

test("decodes event pages and their cursor", () => {
  const page = decodeAdminDiagnosticEventsPage({ events: [eventRow()], next_before: 12 });
  assert.equal(page.next_before, 12);
  assert.deepEqual(page.events[0].detail, { count: 7, ratio: 0.125, recovered: true, stage: "decode" });
  assert.equal(decodeAdminDiagnosticEventsPage({ events: [], next_before: null }).next_before, null);
});

test("rejects nested detail values and missing nullable keys", () => {
  assert.throws(
    () => decodeAdminDiagnosticEventsPage({ events: [eventRow({ detail: { inner: { a: 1 } } })], next_before: null }),
    /events\[0\]\.detail\.inner/,
  );
  const missing = eventRow();
  delete missing.to_track_id;
  assert.throws(
    () => decodeAdminDiagnosticEventsPage({ events: [missing], next_before: null }),
    /to_track_id/,
  );
});

test("formats detail entries sorted by key", () => {
  assert.deepEqual(formatDetailEntries({ zeta: true, alpha: 0.5, mid: "x" }), [
    ["alpha", "0,5"],
    ["mid", "x"],
    ["zeta", "true"],
  ]);
});
