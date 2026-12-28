import assert from "node:assert/strict";
import test from "node:test";
import { toast, useToastStore } from "../src/store/toast.ts";
import { usePartyStore } from "../src/store/party.ts";
import { compileSource, moduleUrl } from "./support/compile.mjs";

const { openPartyStream } = await import(await compileSource("src/lib/partySocket.ts", {
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/store/toast": new URL("../src/store/toast.ts", import.meta.url).href,
}));

const frame = (code = "PARTY1") => ({ data: JSON.stringify({ code, tracks: [], members: [] }) });
const items = () => useToastStore.getState().toasts;
function stream(t) {
  const sources = [], statuses = [], states = [];
  const original = globalThis.EventSource;
  globalThis.EventSource = class {
    static CLOSED = 2;
    readyState = 0;
    constructor() { sources.push(this); }
    close() { this.readyState = 2; }
  };
  useToastStore.setState({ toasts: [] });
  const dispose = openPartyStream("Party1", (s) => states.push(s), {
    onStatus: (status) => statuses.push(status),
  });
  t.after(() => {
    dispose();
    if (original === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = original;
  });
  return { source: sources[0], dispose, statuses, states };
}

test("a connection that only returns keepalives never announces a restored Jam", (t) => {
  const { source, dispose, statuses, states } = stream(t);
  toast.info("Unrelated notification");
  source.onerror();
  const firstDrop = items().at(-1).id;
  source.onopen?.();
  source.onerror();
  assert.ok(!statuses.includes("live"));
  assert.deepEqual(items().map((item) => item.kind), ["info", "error"]);
  source.onmessage(frame());
  assert.equal(statuses.at(-1), "live");
  assert.equal(states.length, 1);
  useToastStore.getState().dismiss(firstDrop);
  assert.deepEqual(items().map((item) => item.kind), ["info", "success"]);
  source.onerror();
  assert.deepEqual(items().map((item) => item.kind), ["info", "error"]);
  source.readyState = EventSource.CLOSED;
  source.onerror();
  assert.match(items().at(-1).message, /beendet/);
  assert.equal(statuses.at(-1), "error");
  dispose();
  assert.equal(items().length, 1);
  assert.equal(source.onmessage, null);
  assert.equal(source.onerror, null);
});

test("reject a wrong Jam or a corrupt frame without displaying the raw payload", (t) => {
  const { source, states, statuses } = stream(t);
  assert.throws(() => source.onmessage(frame("OTHER1")), /anderen Jam/);
  assert.throws(() => source.onmessage({ data: "<html>private detail" }), /ungültige Aktualisierung/);
  assert.equal(states.length, 0);
  assert.equal(statuses.at(-1), "error");
  assert.equal(items().length, 1);
  assert.doesNotMatch(items()[0].message, /private|html|JSON/);
  source.onmessage(frame());
  assert.equal(states.length, 1);
  assert.equal(items()[0].kind, "success");
});

test("a stale reload only reconnects the currently failed stream and respects leave", () => {
  const { setActiveCode, retryStream, setStreamStatus, beginExit } = usePartyStore.getState();
  const retries = () => usePartyStore.getState().streamRetry;
  setActiveCode("PARTY1");
  setStreamStatus("error", "Closed");
  retryStream("OTHER1");
  assert.equal(retries(), 0);
  retryStream("party1");
  assert.equal(retries(), 1);
  setStreamStatus("live");
  retryStream("PARTY1");
  assert.equal(retries(), 1);
  setStreamStatus("error", "Closed");
  beginExit("PARTY1");
  retryStream("PARTY1");
  assert.equal(retries(), 1);
});
