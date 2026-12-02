import type {
  AdminDiagnosticEvent,
  AdminDiagnosticEventsPage,
  AdminDiagnosticsOverview,
  DiagnosticCodeSummary,
  DiagnosticDetailValue,
  DiagnosticKind,
} from "@/types";

/** Selectable windows for the aggregate view; the server keeps 90 days. */
export const DIAGNOSTICS_DAY_OPTIONS: readonly number[] = [1, 7, 30, 90];

export const DIAGNOSTIC_KIND_LABELS: Record<DiagnosticKind, string> = {
  smart: "Smart-Crossfade",
  dj: "DJ-Übergang",
  mixer: "Mixer",
  background: "Hintergrund",
  alarm: "Wecker",
};

const KINDS = new Set<string>(["smart", "dj", "mixer", "background", "alarm"]);

export class AdminDiagnosticsContractError extends Error {
  readonly path: string;

  constructor(path: string, expectation: string) {
    super(`Ungültige Diagnosedaten (${path}): ${expectation}.`);
    this.name = "AdminDiagnosticsContractError";
    this.path = path;
  }
}

type JsonObject = Record<string, unknown>;

function fail(path: string, expectation: string): never {
  throw new AdminDiagnosticsContractError(path, expectation);
}

function requireObject(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(path, "muss ein Objekt sein");
  }
  return value as JsonObject;
}

function requireArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "muss eine Liste sein");
  return value;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path, "muss Text sein");
  return value;
}

function requireNullableString(value: unknown, path: string): string | null {
  if (value === null) return null;
  return requireString(value, path);
}

function requireInt(value: unknown, path: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    fail(path, minimum > 0 ? "muss eine positive ganze Zahl sein" : "muss eine nicht-negative ganze Zahl sein");
  }
  return value;
}

function requireTimestamp(value: unknown, path: string): string {
  const text = requireString(value, path);
  if (Number.isNaN(Date.parse(text))) fail(path, "muss ein gültiger ISO-8601-Zeitstempel sein");
  return text;
}

function requireKind(value: unknown, path: string): DiagnosticKind {
  if (typeof value === "string" && KINDS.has(value)) return value as DiagnosticKind;
  fail(path, "muss „smart“, „dj“, „mixer“, „background“ oder „alarm“ sein");
}

function decodeDetail(value: unknown, path: string): Record<string, DiagnosticDetailValue> {
  const source = requireObject(value, path);
  const detail: Record<string, DiagnosticDetailValue> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (typeof entry === "string" || typeof entry === "boolean") {
      detail[key] = entry;
    } else if (typeof entry === "number" && Number.isFinite(entry)) {
      detail[key] = entry;
    } else {
      fail(`${path}.${key}`, "muss Text, eine Zahl oder ein Wahrheitswert sein");
    }
  }
  return detail;
}

function decodeCodeSummary(value: unknown, path: string): DiagnosticCodeSummary {
  const source = requireObject(value, path);
  return {
    kind: requireKind(source.kind, `${path}.kind`),
    code: requireString(source.code, `${path}.code`),
    count: requireInt(source.count, `${path}.count`, 1),
    users: requireInt(source.users, `${path}.users`, 1),
    devices: requireInt(source.devices, `${path}.devices`, 1),
    first_seen: requireTimestamp(source.first_seen, `${path}.first_seen`),
    last_seen: requireTimestamp(source.last_seen, `${path}.last_seen`),
    top_app_versions: requireArray(source.top_app_versions, `${path}.top_app_versions`).map((item, index) => {
      const entry = requireObject(item, `${path}.top_app_versions[${index}]`);
      return {
        app_version: requireString(entry.app_version, `${path}.top_app_versions[${index}].app_version`),
        count: requireInt(entry.count, `${path}.top_app_versions[${index}].count`, 1),
      };
    }),
  };
}

export function decodeAdminDiagnosticsOverview(value: unknown): AdminDiagnosticsOverview {
  const source = requireObject(value, "Diagnose");
  return {
    days: requireInt(source.days, "Diagnose.days", 1),
    retention_days: requireInt(source.retention_days, "Diagnose.retention_days", 1),
    since: requireTimestamp(source.since, "Diagnose.since"),
    total_events: requireInt(source.total_events, "Diagnose.total_events"),
    codes: requireArray(source.codes, "Diagnose.codes").map((item, index) =>
      decodeCodeSummary(item, `Diagnose.codes[${index}]`),
    ),
  };
}

function decodeEvent(value: unknown, path: string): AdminDiagnosticEvent {
  const source = requireObject(value, path);
  return {
    id: requireInt(source.id, `${path}.id`, 1),
    event_id: requireString(source.event_id, `${path}.event_id`),
    user_id: requireInt(source.user_id, `${path}.user_id`, 1),
    user_display_name: requireNullableString(source.user_display_name, `${path}.user_display_name`),
    kind: requireKind(source.kind, `${path}.kind`),
    code: requireString(source.code, `${path}.code`),
    detail: decodeDetail(source.detail, `${path}.detail`),
    from_track_id: requireNullableString(source.from_track_id, `${path}.from_track_id`),
    to_track_id: requireNullableString(source.to_track_id, `${path}.to_track_id`),
    app_version: requireString(source.app_version, `${path}.app_version`),
    device_model: requireString(source.device_model, `${path}.device_model`),
    android_sdk: requireInt(source.android_sdk, `${path}.android_sdk`, 1),
    created_at_ms: requireInt(source.created_at_ms, `${path}.created_at_ms`, 1),
    received_at: requireTimestamp(source.received_at, `${path}.received_at`),
  };
}

export function decodeAdminDiagnosticEventsPage(value: unknown): AdminDiagnosticEventsPage {
  const source = requireObject(value, "Diagnoseereignisse");
  const next = source.next_before;
  return {
    events: requireArray(source.events, "Diagnoseereignisse.events").map((item, index) =>
      decodeEvent(item, `Diagnoseereignisse.events[${index}]`),
    ),
    next_before: next === null ? null : requireInt(next, "Diagnoseereignisse.next_before", 1),
  };
}

export function diagnosticKey(summary: Pick<DiagnosticCodeSummary, "kind" | "code">): string {
  return `${summary.kind}:${summary.code}`;
}

/** Stable, readable rendering of an event's detail map (sorted keys). */
export function formatDetailEntries(detail: Record<string, DiagnosticDetailValue>): [string, string][] {
  return Object.keys(detail)
    .sort()
    .map((key) => {
      const value = detail[key];
      return [key, typeof value === "number" ? new Intl.NumberFormat("de-DE", { maximumFractionDigits: 4 }).format(value) : String(value)];
    });
}
