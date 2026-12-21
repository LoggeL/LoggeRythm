import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test, { beforeEach } from "node:test";
import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();

const localMap = new Map();
const sessionMap = new Map();
globalThis.localStorage = {
  getItem: (k) => localMap.get(k) ?? null,
  setItem: (k, v) => localMap.set(k, String(v)),
  removeItem: (k) => localMap.delete(k),
};
globalThis.sessionStorage = {
  getItem: (k) => sessionMap.get(k) ?? null,
  setItem: (k, v) => sessionMap.set(k, String(v)),
  removeItem: (k) => sessionMap.delete(k),
};
globalThis.window = {
  localStorage: globalThis.localStorage,
  sessionStorage: globalThis.sessionStorage,
  location: { origin: "http://127.0.0.1:3000" },
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  setInterval: globalThis.setInterval.bind(globalThis),
  clearInterval: globalThis.clearInterval.bind(globalThis),
  dispatchEvent: () => true,
};

const {
  connectWsUrl,
  detectBrowserDeviceName,
  interpolatedPositionSec,
  normalizeConnectTrack,
  parseConnectServerMessage,
} = await import("../src/lib/connectProtocol.ts");
const { ConnectSocket } = await import("../src/lib/connectSocket.ts");
const {
  buildConnectPlaybackSnapshot,
  executeLocalConnectCommand,
} = await import("../src/lib/connectCommands.ts");
const {
  activeRemoteDevice,
  canControlActiveVolume,
  isControllingRemoteDevice,
  shouldShowPlayerBarDeviceSelector,
  useConnectStore,
} = await import("../src/store/connect.ts");
const { usePartyStore } = await import("../src/store/party.ts");
const { usePlayerStore } = await import("../src/store/player.ts");
const { capturePlayerSession } = await import("../src/store/playerSession.ts");
const {
  createCustomServer,
  isApiPath,
  isProxiedHttpPath,
  parseServerArgs,
  proxyApiHttp,
  proxyApiUpgrade,
  resolveApiOrigin,
} = await import("../server.mjs");
resolver.deregister();

const makeTrack = (id) => ({
  id: String(id),
  title: `Track ${id}`,
  artist: "Artist",
  artist_id: "10",
  artists: [{ id: "10", name: "Artist" }],
  album: "Album",
  album_id: "20",
  cover: "/cover.jpg",
  duration_sec: 180,
});

const makeDevice = (id, overrides = {}) => ({
  device_id: id,
  name: `Device ${id}`,
  device_type: "web",
  capabilities: { can_play_audio: true, can_control_volume: true },
  volume: 0.8,
  muted: false,
  is_active: false,
  party_code: null,
  connected_at: "2026-11-24T00:00:00Z",
  last_seen_at: "2026-11-24T00:00:00Z",
  ...overrides,
});

const emptyPlayback = () => ({
  queue: [makeTrack(1)],
  origins: ["context"],
  queue_context: "Mix",
  current_index: 0,
  is_playing: true,
  position_sec: 25,
  duration_sec: 180,
  shuffle: false,
  repeat: "off",
  volume: 0.7,
  muted: false,
  updated_at: "2026-11-24T00:00:00.000Z",
});

beforeEach(() => {
  localMap.clear();
  sessionMap.clear();
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  useConnectStore.setState(useConnectStore.getInitialState(), true);
  usePartyStore.setState(usePartyStore.getInitialState(), true);
});

test("connect protocol parser strictly decodes valid frames and throws loudly on corrupt data", () => {
  const welcome = parseConnectServerMessage(
    JSON.stringify({
      type: "welcome",
      self_device_id: "web-1",
      heartbeat_interval_sec: 20,
      state: {
        revision: 1,
        active_device_id: "web-1",
        devices: [makeDevice("web-1", { is_active: true })],
        playback: emptyPlayback(),
        server_time: "2026-11-24T00:00:05.000Z",
      },
    }),
  );
  assert.equal(welcome.type, "welcome");
  assert.equal(welcome.self_device_id, "web-1");
  assert.equal(welcome.state.devices.length, 1);

  assert.throws(() => parseConnectServerMessage("{"), /ungültiges JSON/);
  assert.throws(() => parseConnectServerMessage(JSON.stringify({ type: "mystery" })), /Unbekannter Nachrichtentyp/);
  assert.throws(
    () =>
      parseConnectServerMessage(
        JSON.stringify({
          type: "command",
          command_id: "c1",
          from_device_id: "m1",
          action: "nuke_everything",
          payload: {},
        }),
      ),
    /Unbekannter Connect-Befehl/,
  );
  assert.throws(
    () =>
      parseConnectServerMessage(
        JSON.stringify({
          type: "state",
          state: {
            revision: 1,
            active_device_id: null,
            devices: [makeDevice("x", { device_type: "fridge" })],
            playback: emptyPlayback(),
          },
        }),
      ),
    /device_type/,
  );
});

test("connect helpers normalize tracks, interpolate playhead, detect browser name, and build WS URL", () => {
  const normalized = normalizeConnectTrack({
    id: "42",
    title: "Song",
    artist: "Band",
    album: "LP",
    cover: "",
    duration_sec: 123.4,
  });
  assert.equal(normalized.duration_sec, 123);
  assert.deepEqual(normalized.artists, []);
  assert.equal(normalized.preview_url, "");

  const pb = emptyPlayback();
  const baseMs = Date.parse(pb.updated_at);
  assert.equal(interpolatedPositionSec(pb, baseMs + 10_000, 0), 35);
  assert.equal(interpolatedPositionSec(pb, baseMs + 500_000, 0), 180);
  assert.equal(interpolatedPositionSec({ ...pb, is_playing: false }, baseMs + 10_000, 0), 25);

  assert.equal(
    detectBrowserDeviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/131.0 Safari/537.36"),
    "Chrome auf macOS",
  );
  assert.equal(connectWsUrl("https://music.example.com"), "wss://music.example.com/api/connect/ws");
  assert.equal(
    connectWsUrl("http://127.0.0.1:3000", "tok123"),
    "ws://127.0.0.1:3000/api/connect/ws?ticket=tok123",
  );
});

test("device selector visibility strictly follows the locked multi-device / remote / Jam rule", () => {
  const oneDevice = {
    enabled: true,
    status: "connected",
    deviceId: "web-1",
    activeDeviceId: "web-1",
    devices: [makeDevice("web-1", { is_active: true })],
  };
  assert.equal(shouldShowPlayerBarDeviceSelector(oneDevice, false), false);
  assert.equal(shouldShowPlayerBarDeviceSelector(oneDevice, true), true);

  const twoDevices = {
    ...oneDevice,
    devices: [makeDevice("web-1", { is_active: true }), makeDevice("mob-1", { device_type: "mobile" })],
  };
  assert.equal(shouldShowPlayerBarDeviceSelector(twoDevices, false), true);
  assert.equal(isControllingRemoteDevice(twoDevices), false);

  const controllingMobile = {
    ...twoDevices,
    activeDeviceId: "mob-1",
    devices: [
      makeDevice("web-1", { is_active: false }),
      makeDevice("mob-1", {
        device_type: "mobile",
        is_active: true,
        capabilities: { can_play_audio: true, can_control_volume: false },
      }),
    ],
  };
  assert.equal(isControllingRemoteDevice(controllingMobile), true);
  assert.equal(activeRemoteDevice(controllingMobile)?.device_id, "mob-1");
  assert.equal(canControlActiveVolume(controllingMobile), false);
  assert.equal(canControlActiveVolume(twoDevices), true);
});

test("executeLocalConnectCommand runs every action strictly and fails loud on invalid payloads", () => {
  const store = () => usePlayerStore.getState();
  executeLocalConnectCommand(
    "play_tracks",
    { tracks: [makeTrack(1), makeTrack(2)], start_index: 0, queue_context: "Album" },
    store(),
  );
  assert.equal(store().queue.length, 2);
  assert.equal(store().index, 0);
  assert.equal(store().isPlaying, true);

  executeLocalConnectCommand("pause", {}, store());
  assert.equal(store().isPlaying, false);

  executeLocalConnectCommand("seek", { position_sec: 42 }, store());
  assert.equal(store().currentTime, 42);

  executeLocalConnectCommand("set_volume", { volume: 0.45 }, store());
  assert.equal(store().volume, 0.45);

  executeLocalConnectCommand("queue_add", { track: makeTrack(3) }, store());
  assert.deepEqual(store().queue.map((t) => t.id), ["1", "3", "2"]);

  executeLocalConnectCommand("queue_play_next", { track: makeTrack(4) }, store());
  assert.deepEqual(store().queue.map((t) => t.id), ["1", "4", "3", "2"]);

  executeLocalConnectCommand("select_index", { index: 2 }, store());
  assert.equal(store().index, 2);

  executeLocalConnectCommand("clear_queue", {}, store());
  assert.deepEqual(store().queue.map((t) => t.id), ["1", "4", "3"]);

  const snap = buildConnectPlaybackSnapshot(store());
  assert.equal(snap.queue.length, 3);
  assert.equal(snap.origins.length, 3);

  assert.throws(() => executeLocalConnectCommand("seek", { position_sec: -5 }, store()), /position_sec/);
  assert.throws(() => executeLocalConnectCommand("set_volume", { volume: 2 }, store()), /volume/);
  assert.throws(() => executeLocalConnectCommand("play_tracks", { tracks: [], start_index: 0 }, store()), /tracks/);
  assert.throws(() => executeLocalConnectCommand("select_index", { index: 99 }, store()), /außerhalb/);
});

test("player store remoteBridge routes commands, yields to partyBridge, and skips session persistence", () => {
  const calls = [];
  const remoteBridge = {
    playTrack: (t) => calls.push(["playTrack", t.id]),
    playQueue: (ts, idx) => calls.push(["playQueue", ts.length, idx]),
    addToQueue: (t) => calls.push(["addToQueue", t.id]),
    playNext: (t) => calls.push(["playNext", t.id]),
    removeFromQueue: (i) => calls.push(["removeFromQueue", i]),
    clearQueue: () => calls.push(["clearQueue"]),
    reorderQueue: (a, b) => calls.push(["reorderQueue", a, b]),
    jumpTo: (i) => calls.push(["jumpTo", i]),
    toggle: () => calls.push(["toggle"]),
    play: () => calls.push(["play"]),
    pause: () => calls.push(["pause"]),
    next: () => calls.push(["next"]),
    prev: () => calls.push(["prev"]),
    seek: (t) => calls.push(["seek", t]),
    setVolume: (v) => calls.push(["setVolume", v]),
    toggleMute: () => calls.push(["toggleMute"]),
    toggleShuffle: () => calls.push(["toggleShuffle"]),
    cycleRepeat: () => calls.push(["cycleRepeat"]),
  };

  usePlayerStore.getState().setRemoteBridge(remoteBridge);
  usePlayerStore.getState().setSuppressLocalAudio(true);
  usePlayerStore.getState().applyRemotePlaybackState(emptyPlayback(), 30);

  assert.equal(usePlayerStore.getState().index, 0);
  assert.equal(usePlayerStore.getState().currentTime, 30);
  assert.equal(usePlayerStore.getState().seekTo, null);
  assert.equal(capturePlayerSession(usePlayerStore.getState(), "1"), null);

  usePlayerStore.getState().toggle();
  usePlayerStore.getState().seek(55);
  usePlayerStore.getState().next();
  assert.deepEqual(calls, [["toggle"], ["seek", 55], ["next"]]);

  // Activating playback locally restores normal ownership and requests seek to transfer playhead.
  usePlayerStore.getState().activateConnectPlayback(emptyPlayback());
  assert.equal(usePlayerStore.getState().remoteBridge, null);
  assert.equal(usePlayerStore.getState().suppressLocalAudio, false);
  assert.equal(usePlayerStore.getState().seekTo, 25);
});

test("server.mjs CLI parsing, origin resolution, and live HTTP + WS upgrade proxy preserve cookies", async () => {
  assert.deepEqual(
    parseServerArgs(["--hostname", "0.0.0.0", "--port", "3456", "--dev"], {}),
    { hostname: "0.0.0.0", port: 3456, dev: true },
  );
  assert.throws(() => parseServerArgs(["--bogus"], {}), /Unknown server option/);
  assert.throws(() => parseServerArgs(["--port", "0"], {}), /Invalid server port/);

  assert.equal(resolveApiOrigin({ LR_API_PROXY: "http://127.0.0.1:9000/api/:path*" }).origin, "http://127.0.0.1:9000");
  assert.equal(resolveApiOrigin({ API_PORT: "8123" }).origin, "http://127.0.0.1:8123");
  assert.equal(isApiPath("/api/connect/ws"), true);
  assert.equal(isApiPath("/_next/webpack-hmr"), false);
  assert.equal(isProxiedHttpPath("/.well-known/assetlinks.json"), true);
  assert.equal(isProxiedHttpPath("/api/auth/me"), true);
  assert.equal(isProxiedHttpPath("/.well-known/other.json"), false);
  assert.equal(isApiPath("/.well-known/assetlinks.json"), false);

  // Spin up an upstream mock server that echoes HTTP + upgrades WS with Cookie verification.
  const upgradedSockets = new Set();
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify({ path: req.url, cookie: req.headers.cookie ?? null }));
  });
  upstream.on("upgrade", (req, socket) => {
    upgradedSockets.add(socket);
    socket.on("close", () => upgradedSockets.delete(socket));
    const cookie = req.headers.cookie ?? "";
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Echo-Cookie: ${cookie}\r\n\r\n`,
    );
    socket.on("data", (chunk) => socket.write(chunk));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamOrigin = new URL(`http://127.0.0.1:${upstream.address().port}`);

  const proxy = http.createServer((req, res) => proxyApiHttp(req, res, upstreamOrigin));
  proxy.on("upgrade", (req, socket, head) => {
    upgradedSockets.add(socket);
    socket.on("close", () => upgradedSockets.delete(socket));
    proxyApiUpgrade(req, socket, head, upstreamOrigin);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxy.address().port;

  try {
    // 1. HTTP proxy check
    const httpRes = await fetch(`http://127.0.0.1:${proxyPort}/api/connect/state`, {
      headers: { Cookie: "sf_session=abc123", Connection: "close" },
    });
    assert.equal(httpRes.status, 200);
    assert.deepEqual(await httpRes.json(), { path: "/api/connect/state", cookie: "sf_session=abc123" });

    // 2. WebSocket upgrade tunnel + cookie preservation + bidirectional pipe check
    const rawReply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.destroy();
        reject(new Error("Timed out waiting for proxied WS upgrade echo"));
      }, 3000);
      let sent = false;
      const client = net.connect({ host: "127.0.0.1", port: proxyPort }, () => {
        client.write(
          "GET /api/connect/ws HTTP/1.1\r\n" +
            `Host: 127.0.0.1:${proxyPort}\r\n` +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Cookie: sf_session=ws-cookie-ok\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      let data = "";
      client.on("data", (chunk) => {
        data += chunk.toString("utf8");
        if (data.includes("\r\n\r\n") && !sent) {
          sent = true;
          client.write("PING-ECHO");
        }
        if (data.includes("PING-ECHO")) {
          clearTimeout(timer);
          client.destroy();
          resolve(data);
        }
      });
      client.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.match(rawReply, /^HTTP\/1\.1 101 Switching Protocols/);
    assert.match(rawReply, /X-Echo-Cookie: sf_session=ws-cookie-ok/);
    assert.match(rawReply, /PING-ECHO/);
  } finally {
    for (const sock of upgradedSockets) sock.destroy();
    proxy.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => proxy.close(resolve)),
      new Promise((resolve) => upstream.close(resolve)),
    ]);
  }
});

test("ConnectSocket.sendTransfer resolves only when active_device_id matches target and rejects on error", async () => {
  const sent = [];
  const sockets = [];
  const origWs = globalThis.WebSocket;
  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 1;
    constructor() {
      sockets.push(this);
    }
    send(raw) {
      sent.push(JSON.parse(raw));
    }
    close() {
      this.readyState = 3;
    }
  }
  globalThis.WebSocket = FakeWebSocket;
  try {
    const sock = new ConnectSocket({
      buildRegister: () => ({
        type: "register",
        device_id: "web-1",
        name: "Web",
        device_type: "web",
        capabilities: { can_play_audio: true, can_control_volume: true },
        volume: 0.8,
        muted: false,
        party_code: null,
        take_active: false,
      }),
      onMessage() {},
      onStatusChange() {},
    });
    sock.start();
    const fakeWs = sockets[0];
    fakeWs.onopen();

    // 1. Routine state frame for another active device must NOT falsely resolve a transfer to "mob-1".
    let resolved = false;
    const p1 = sock.sendTransfer("mob-1").then(() => {
      resolved = true;
    });
    fakeWs.onmessage({
      data: JSON.stringify({
        type: "state",
        state: {
          revision: 2,
          active_device_id: "web-1",
          devices: [makeDevice("web-1", { is_active: true }), makeDevice("mob-1")],
          playback: emptyPlayback(),
        },
      }),
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(resolved, false);

    // Matching active_device_id resolves it cleanly.
    fakeWs.onmessage({
      data: JSON.stringify({
        type: "state",
        state: {
          revision: 3,
          active_device_id: "mob-1",
          devices: [makeDevice("web-1"), makeDevice("mob-1", { is_active: true })],
          playback: emptyPlayback(),
        },
      }),
    });
    await p1;
    assert.equal(resolved, true);

    // 2. Server error with matching request_id rejects loudly.
    const p2 = sock.sendTransfer("tv-1");
    const transferMsg = sent.at(-1);
    fakeWs.onmessage({
      data: JSON.stringify({
        type: "error",
        code: "device_unreachable",
        detail: "Zielgerät nicht erreichbar",
        request_id: transferMsg.request_id,
      }),
    });
    await assert.rejects(p2, /device_unreachable/);

    sock.dispose();
  } finally {
    globalThis.WebSocket = origWs;
  }
});

// Run the actual engine subscription, socket, protocol and stores. Only
// React's mount cycle, the account and the network are simulated.
async function mountConnectController(t) {
  const { compileSource, moduleUrl } = await import("./support/compile.mjs");
  const source = (name) => new URL(`../src/${name}.ts`, import.meta.url).href;
  const hooks = moduleUrl(`
    import { useConnectStore as connect, activeRemoteDevice, canControlActiveVolume, isControllingRemoteDevice } from "${source("store/connect")}";
    import { usePartyStore as party } from "${source("store/party")}";
    export { activeRemoteDevice, canControlActiveVolume, isControllingRemoteDevice };
    const snapshot = (store) => Object.assign(selector => selector(store.getState()), store);
    export const useConnectStore = snapshot(connect), usePartyStore = snapshot(party);
    export const useMe = () => ({ data: { id: 1, is_approved: true } });
    export const useRef = current => ({current});
    export const cleanups = [], errors = [];
    export const toast = { info() {}, error: (msg) => errors.push(msg) };
    export function useEffect(cb) { const dispose = cb(); if (dispose) cleanups.push(dispose); }
  `);
  const { cleanups, errors } = await import(hooks);
  errors.length = 0;
  const engineUrl = await compileSource("src/components/player/ConnectEngine.tsx", {
    react: hooks,
    "@/hooks/useAuth": hooks,
    "@/store/connect": hooks,
    "@/store/party": hooks,
    "@/store/toast": hooks,
    "@/store/player": source("store/player"),
    "@/lib/connectSocket": source("lib/connectSocket"),
    "@/lib/connectProtocol": source("lib/connectProtocol"),
    "@/lib/connectCommands": source("lib/connectCommands"),
  }, "connect-controller");
  const { default: ConnectEngine } = await import(engineUrl);
  const sockets = [], sent = [], localStarts = [];
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    constructor() { sockets.push(this); }
    send(data) { sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
  };
  const unsub = usePlayerStore.subscribe((player) => {
    if (player.isPlaying && !player.suppressLocalAudio) localStarts.push(player.currentTime);
  });
  t.after(() => {
    unsub();
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    globalThis.WebSocket = original;
  });
  ConnectEngine();
  const receive = (msg) => sockets.at(-1).onmessage({ data: JSON.stringify(msg) });
  const welcome = (target) => receive({
    type: "welcome",
    self_device_id: "web-1",
    heartbeat_interval_sec: 20,
    state: {
      revision: 1,
      active_device_id: target,
      devices: [makeDevice("web-1"), ...(target ? [makeDevice(target, { is_active: true })] : [])],
      playback: { ...emptyPlayback(), updated_at: null, is_playing: target !== null },
    },
  });
  sockets[0].onopen();
  welcome("speaker");
  function reconnect() {
    sockets.at(-1).close();
    sockets.at(-1).onclose({ code: 1011, reason: "transport interrupted" });
    assert.equal(useConnectStore.getState().status, "reconnecting");
    useConnectStore.getState().actions.reconnect();
    sockets.at(-1).onopen();
  }
  return { receive, welcome, reconnect, sent, localStarts, errors };
}

test("controller reconnect never plays, registers a mirrored queue or claims the speaker before activation", async (t) => {
  const { receive, welcome, reconnect, sent, localStarts } = await mountConnectController(t);
  assert.equal(usePlayerStore.getState().isPlaying, true);
  reconnect();
  assert.equal(usePlayerStore.getState().suppressLocalAudio, true);
  assert.deepEqual(sent.map((m) => [m.type, m.take_active, "playback" in m]), [
    ["register", false, false], ["register", false, false],
  ]);
  welcome("speaker");
  assert.deepEqual(localStarts, []);
  receive({ type: "activate", from_device_id: "speaker", playback: { ...emptyPlayback(), position_sec: 43 } });
  assert.deepEqual(localStarts, [43]);
  assert.equal(usePlayerStore.getState().seekTo, 43);
  assert.equal(usePlayerStore.getState().remoteBridge, null);
});

test("losing the target while disconnected unlocks local controls with the mirrored song paused", async (t) => {
  const { welcome, reconnect, localStarts } = await mountConnectController(t);
  reconnect();
  welcome(null);
  assert.deepEqual(localStarts, []);
  assert.equal(usePlayerStore.getState().isPlaying, false);
  assert.equal(usePlayerStore.getState().suppressLocalAudio, false);
  assert.equal(usePlayerStore.getState().remoteBridge, null);
  assert.equal(usePlayerStore.getState().seekTo, 25);
});

test("remote shuffle waits for play acknowledgement and stops if the listener changes target", async (t) => {
  const { receive, welcome, sent, errors } = await mountConnectController(t);
  const shuffle = () => usePlayerStore.getState().remoteBridge.playShuffledQueue([makeTrack(3), makeTrack(1)], "List");
  const commands = () => sent.filter((msg) => msg.type === "command");
  const ack = async (ok = true) => {
    receive({
      type: "command_result", command_id: "cmd", request_id: sent.at(-1).request_id, ok,
      ...(ok ? {} : { error: "rejected" }),
    });
    await new Promise((resolve) => setImmediate(resolve));
  };
  shuffle();
  assert.deepEqual(commands().map((cmd) => cmd.action), ["play_tracks"]);
  await ack();
  assert.deepEqual(commands().map((cmd) => [cmd.action, cmd.target_device_id]), [
    ["play_tracks", "speaker"], ["set_shuffle", "speaker"],
  ]);
  assert.deepEqual(sent.at(-1).payload, { shuffle: true });
  await ack();
  shuffle();
  await ack(false);
  assert.equal(commands().length, 3);
  assert.deepEqual(errors, ["rejected"]);
  shuffle();
  welcome("other-speaker");
  await ack();
  assert.equal(commands().length, 4);
  assert.match(errors.at(-1), /Zielgerät geändert/);
});

test("ended Jam state is scoped to its endedCode and never blocks joining a subsequent Jam", () => {
  usePartyStore.getState().setActiveCode("AAA111");
  usePartyStore.getState().markEnded("Die Jam wurde vom Host beendet.", "AAA111");
  assert.equal(usePartyStore.getState().ended, true);
  assert.equal(usePartyStore.getState().endedCode, "AAA111");

  // Switching to a brand-new Jam clears the prior Jam's ended marker.
  usePartyStore.getState().setActiveCode("BBB222");
  assert.equal(usePartyStore.getState().ended, false);
  assert.equal(usePartyStore.getState().endedCode, null);
  assert.equal(usePartyStore.getState().code, "BBB222");
});

test("remote volume capability blocks remoteBridge setVolume/toggleMute on mobile devices", async () => {
  // Compile createConnectRemoteBridge directly to verify keyboard shortcut volume guard.
  const { compileSource, moduleUrl } = await import("./support/compile.mjs");
  const connectEngineUrl = await compileSource(
    "src/components/player/ConnectEngine.tsx",
    {
      react: moduleUrl("export function useEffect() {} export function useRef(v) { return { current: v }; }"),
      "@/hooks/useAuth": moduleUrl("export function useMe() { return { data: null }; }"),
      "@/lib/connectSocket": moduleUrl("export class ConnectSocket {}"),
      "@/lib/connectProtocol": new URL("../src/lib/connectProtocol.ts", import.meta.url).href,
      "@/lib/connectCommands": new URL("../src/lib/connectCommands.ts", import.meta.url).href,
      "@/store/connect": new URL("../src/store/connect.ts", import.meta.url).href,
      "@/store/party": new URL("../src/store/party.ts", import.meta.url).href,
      "@/store/player": new URL("../src/store/player.ts", import.meta.url).href,
      "@/store/toast": moduleUrl("export const toast = { info() {}, error() {}, success() {} };"),
    },
    "connect-engine",
  );
  const { createConnectRemoteBridge, isNonHostJamFollower } = await import(connectEngineUrl);

  assert.equal(isNonHostJamFollower({ active: true, isHost: false }), true);
  assert.equal(isNonHostJamFollower({ active: true, isHost: true }), false);
  assert.equal(isNonHostJamFollower({ active: false, isHost: false }), false);

  useConnectStore.setState({
    enabled: true,
    status: "connected",
    deviceId: "web-1",
    activeDeviceId: "mob-1",
    devices: [
      makeDevice("web-1"),
      makeDevice("mob-1", {
        name: "Pixel",
        device_type: "mobile",
        is_active: true,
        capabilities: { can_play_audio: true, can_control_volume: false },
      }),
    ],
  });
  usePlayerStore.setState({ volume: 0.75, muted: false });

  const sent = [];
  const notices = [];
  const bridge = createConnectRemoteBridge(
    (action, payload) => sent.push([action, payload]),
    (name) => notices.push(name),
  );
  usePlayerStore.getState().setRemoteBridge(bridge);

  // Simulates ArrowUp / M keyboard shortcuts hitting usePlayerStore directly.
  usePlayerStore.getState().setVolume(0.2);
  usePlayerStore.getState().toggleMute();
  assert.deepEqual(sent, []);
  assert.deepEqual(notices, ["Pixel", "Pixel"]);
  assert.equal(usePlayerStore.getState().volume, 0.75);
  assert.equal(usePlayerStore.getState().muted, false);
});

/** Requests a WebSocket upgrade and returns everything received until the server closes. */
function rawUpgrade(port, path) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => client.destroy(new Error(`Upgrade ${path} was never answered`)), 3000);
    const client = net.connect({ host: "127.0.0.1", port }, () => {
      client.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    });
    let received = "";
    client.on("data", (chunk) => { received += chunk; });
    client.on("error", reject);
    client.on("close", () => { clearTimeout(timer); resolve(received); });
  });
}

/** An API that starts an answer and then behaves as `finish(res)` says, behind the real proxy. */
async function brokenApi(t, finish) {
  const api = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write('[{"id":1},', () => finish(res, req));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const origin = new URL(`http://127.0.0.1:${api.address().port}`);
  const proxy = http.createServer((req, res) => proxyApiHttp(req, res, origin));
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    for (const server of [proxy, api]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
  return `http://127.0.0.1:${proxy.address().port}/api/me/likes`;
}

test("an API answer that breaks off reaches the browser as a failure, not as a complete or endless one", { timeout: 5000 }, async (t) => {
  const logged = Promise.withResolvers();
  const log = t.mock.method(console, "error", () => logged.resolve());
  const url = await brokenApi(t, (res) => res.destroy());
  const response = await fetch(url);
  assert.equal(response.status, 200);
  await assert.rejects(response.text(), TypeError);
  await logged.promise; // the client can see the reset before the server reports it
  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /API answer broke off \(GET \/api\/me\/likes\): /);
});

test("a browser that leaves ends the API request without an error report", { timeout: 5000 }, async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const ended = Promise.withResolvers();
  const url = await brokenApi(t, (res) => res.on("close", ended.resolve));
  const abort = new AbortController();
  const response = await fetch(url, { signal: abort.signal });
  await response.body.getReader().read();
  abort.abort();
  await ended.promise;
  await new Promise(setImmediate);
  assert.equal(log.mock.callCount(), 0);
});

test("Next answers its own upgrades and never sees /api/connect/ws, before and after its first page request", async (t) => {
  const { createHash } = await import("node:crypto");
  const { EventEmitter } = await import("node:events");
  const { default: next } = await import("next");
  const sockets = new Set();

  // Upstream API on a non-8000 ephemeral port performing a real RFC 6455 WS handshake + welcome JSON frame.
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify({ ok: true }));
  });
  upstream.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const accept = createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const welcome = Buffer.from(
      JSON.stringify({ type: "welcome", self_device_id: "web-1", cookie: req.headers.cookie ?? "" }),
      "utf8",
    );
    const frame = Buffer.concat([Buffer.from([0x81, welcome.length]), welcome]);
    socket.write(frame);
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  assert.notEqual(upstreamPort, 8000);
  const upstreamOrigin = resolveApiOrigin({ LR_API_PROXY: `http://127.0.0.1:${upstreamPort}/api/:path*` });

  // Next's real custom-server wrapper, with its prepared handlers replaced: the
  // registration under test is Next's own and may change with an update.
  const nextUpgrades = new EventEmitter();
  const app = next({ dev: false, httpServer: nextUpgrades });
  const nextUpgradeUrls = [];
  app.init = {
    requestHandler: async (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html", Connection: "close" });
      res.end("<html>ok</html>");
    },
    upgradeHandler: async (req, socket) => {
      nextUpgradeUrls.push(req.url);
      socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    },
  };
  const server = createCustomServer({ upstream: upstreamOrigin, handleRequest: app.getRequestHandler(), nextUpgrades });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const serverPort = server.address().port;

  try {
    // Before any page request Next has no listener: answered, not left hanging.
    const log = t.mock.method(console, "error", () => {});
    assert.match(await rawUpgrade(serverPort, "/_next/hmr?id=0"), /^HTTP\/1\.1 503 /);
    assert.match(log.mock.calls[0].arguments[0], /No upgrade listener yet for \/_next\/hmr\?id=0/);

    // 1. The first page request makes Next register its upgrade listener.
    const pageRes = await fetch(`http://127.0.0.1:${serverPort}/playlist/1`, {
      headers: { Connection: "close" },
    });
    assert.equal(pageRes.status, 200);
    assert.equal(server.listenerCount("upgrade"), 1);
    assert.equal(nextUpgrades.listenerCount("upgrade"), 1);

    // 2. Subsequent WS /api/connect/ws receives a single clean 101 + welcome JSON frame with Cookie preserved.
    const wsBytes = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.destroy();
        reject(new Error("Timed out waiting for welcome frame over proxied WS"));
      }, 3000);
      const client = net.connect({ host: "127.0.0.1", port: serverPort }, () => {
        client.write(
          "GET /api/connect/ws HTTP/1.1\r\n" +
            `Host: 127.0.0.1:${serverPort}\r\n` +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Cookie: sf_session=real-cookie\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      const chunks = [];
      client.on("data", (chunk) => {
        chunks.push(chunk);
        const merged = Buffer.concat(chunks);
        const sep = merged.indexOf("\r\n\r\n");
        if (sep !== -1 && merged.length > sep + 6) {
          const payloadLen = merged[sep + 5] & 0x7f;
          if (merged.length >= sep + 6 + payloadLen) {
            clearTimeout(timer);
            client.destroy();
            resolve(merged);
          }
        }
      });
      client.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const sep = wsBytes.indexOf("\r\n\r\n");
    const headersText = wsBytes.subarray(0, sep).toString("utf8");
    assert.match(headersText, /^HTTP\/1\.1 101 Switching Protocols/);
    assert.equal(headersText.split("101 Switching Protocols").length - 1, 1);
    const payloadLen = wsBytes[sep + 5] & 0x7f;
    const payload = JSON.parse(wsBytes.subarray(sep + 6, sep + 6 + payloadLen).toString("utf8"));
    assert.deepEqual(payload, { type: "welcome", self_device_id: "web-1", cookie: "sf_session=real-cookie" });
    assert.deepEqual(nextUpgradeUrls, []);

    // 3. A hot-reload connection reaches the listener Next registered, once.
    assert.match(await rawUpgrade(serverPort, "/_next/hmr?id=1"), /^HTTP\/1\.1 101 /);
    assert.deepEqual(nextUpgradeUrls, ["/_next/hmr?id=1"]);
  } finally {
    for (const sock of sockets) sock.destroy();
    server.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => upstream.close(resolve)),
    ]);
  }
});

test("the output banner keeps the disconnected target visible, protects transfer and times out private sessions", async (t) => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { compileSource, moduleUrl } = await import("./support/compile.mjs");
  const now = Date.parse("2026-12-11T12:00:00Z");
  t.mock.method(Date, "now", () => now);
  const stubs = moduleUrl(`
    import { useConnectStore as connect } from "${new URL("../src/store/connect.ts", import.meta.url).href}";
    export const useConnectStore = selector => selector(connect.getState());
    export const usePartyStore = selector => selector({active:false});
    export const useUiModalsStore = {}, toast = {}, api = {};
    export const usePathname = () => "/", useRouter = () => ({}), useQueryClient = () => ({});
    export const settings = { private_session_until: null };
    export const useQuery = ({select}) => ({data:select(settings)});
    export default function Null() { return null; }
    export const LockIcon = Null, UsersIcon = Null, DeviceTypeIcon = Null, exitPartySession = Null, partyFailureMessage = Null;
  `);
  const { settings } = await import(stubs);
  const url = await compileSource("src/components/player/ActiveOutputBanner.tsx", {
    react: import.meta.resolve("react"),
    "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    "next/link": stubs, "next/navigation": stubs, "@tanstack/react-query": stubs,
    "@/lib/api": stubs, "@/lib/partyExit": stubs, "@/app/party/requests": stubs,
    "@/lib/privateSession": new URL("../src/lib/privateSession.ts", import.meta.url).href,
    "@/store/connect": stubs, "@/store/party": stubs, "@/store/uiModals": stubs, "@/store/toast": stubs,
    "@/components/icons": stubs, "@/components/player/DeviceSelector": stubs,
  }, "output-banner");
  const { default: Banner } = await import(url);
  const render = () => renderToStaticMarkup(createElement(Banner));
  assert.equal(render(), "");
  settings.private_session_until = new Date(now + 42 * 60_000).toISOString();
  assert.match(render(), /Privat · endet in 42 Min./);
  useConnectStore.setState({
    enabled: true, deviceId: "web-1", activeDeviceId: "speaker", status: "reconnecting",
    devices: [makeDevice("speaker", {name: "Wohnzimmer"})],
  });
  const disconnected = render();
  assert.match(disconnected, /Verbinde erneut mit/);
  assert.match(disconnected, /Wohnzimmer/);
  assert.match(disconnected, /disabled=""[^>]*>Hier abspielen/);
  assert.match(disconnected, /Private Sitzung verwalten/);
  settings.private_session_until = new Date(now).toISOString();
  useConnectStore.getState().setStatus("connected");
  const connected = render();
  assert.match(connected, /Wiedergabe auf/);
  assert.doesNotMatch(connected, /Private Sitzung|disabled=""/);
});

test("multiple DeviceSelectorTrigger instances never duplicate dialogs — only single DeviceSelectorHost renders popover", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { compileInto, compileSource, moduleUrl } = await import("./support/compile.mjs");

  const iconsStub = moduleUrl(`
    export function DevicesIcon() { return null; }
    export const CheckIcon = DevicesIcon;
    export const CloseIcon = DevicesIcon;
    export const EditIcon = DevicesIcon;
    export const LaptopIcon = DevicesIcon;
    export const PhoneIcon = DevicesIcon;
    export const RefreshIcon = DevicesIcon;
    export const SpeakerIcon = DevicesIcon;
    export const SpinnerIcon = DevicesIcon;
    export const TabletIcon = DevicesIcon;
    export const TvIcon = DevicesIcon;
    export const UsersIcon = DevicesIcon;
  `);
  const nullStub = moduleUrl("export default function Null() { return null; }");
  const prevDoc = globalThis.document;
  globalThis.document = { body: {} };
  const connectState = {
    enabled: true,
    status: "connected",
    error: null,
    deviceId: "web-1",
    deviceName: "Chrome auf macOS",
    activeDeviceId: "web-1",
    devices: [
      makeDevice("web-1", { name: "Chrome auf macOS", is_active: true }),
      makeDevice("mob-1", { name: "Pixel 9", device_type: "mobile" }),
    ],
    transferringToId: null,
    selectorOpen: true,
    selectorAnchor: null,
    actions: null,
    setSelectorOpen(open) {
      connectState.selectorOpen = open;
    },
    setEnabled() {},
    setDeviceNameLocal() {},
  };
  globalThis.__deviceSelectorTestConnect = connectState;

  try {
    const connectStub = moduleUrl(`
      export function useConnectStore(selector) { return selector(globalThis.__deviceSelectorTestConnect); }
      useConnectStore.getState = () => globalThis.__deviceSelectorTestConnect;
      export function isControllingRemoteDevice(s) { return s.activeDeviceId !== null && s.activeDeviceId !== s.deviceId; }
      export function activeRemoteDevice(s) { return isControllingRemoteDevice(s) ? s.devices.find((d) => d.device_id === s.activeDeviceId) ?? null : null; }
      export function shouldShowPlayerBarDeviceSelector(s, partyActive) { return partyActive || s.devices.length > 1 || isControllingRemoteDevice(s); }
    `);
    const stubs = {
      react: import.meta.resolve("react"),
      "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
      "react-dom": moduleUrl("export function createPortal(children) { return children; }"),
      "next/navigation": moduleUrl("export function useRouter() { return { push() {} }; }"),
      "@tanstack/react-query": moduleUrl("export function useQueryClient() { return {}; }"),
      "@/lib/api": moduleUrl("export const api = {};"),
      "@/lib/partyExit": moduleUrl("export async function exitPartySession() {}"),
      "@/hooks/useDialogFocus": moduleUrl("export function useDialogFocus() {}"),
      "@/components/ConfirmDialog": nullStub,
      "@/components/EqualizerBars": nullStub,
      "@/components/icons": iconsStub,
      "@/store/connect": connectStub,
      "@/store/party": moduleUrl("export const usePartyStore = (s) => s({ active: false, code: null, name: '', isHost: false, members: [] });"),
      "@/store/player": moduleUrl("export const usePlayerStore = (s) => s({ isPlaying: true });"),
      "@/store/toast": moduleUrl("export const toast = { info() {}, error() {}, success() {} };"),
    };
    await compileInto(stubs, [["@/components/ui/Switch", "src/components/ui/Switch.tsx"], ["@/components/player/DeviceSelector", "src/components/player/DeviceSelector.tsx"]], "device-selector");
    const { DeviceSelectorTrigger } = await import(stubs["@/components/player/DeviceSelector"]);
    const { DeviceSelectorHost } = await import(await compileSource("src/components/player/DeviceSelectorPopover.tsx", stubs, "device-selector"));

    // Simulate DesktopBar + MiniPlayer + NowPlaying all mounting triggers alongside ONE DeviceSelectorHost.
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(DeviceSelectorTrigger, { key: "desktop" }),
        createElement(DeviceSelectorTrigger, { key: "mobile", compact: true }),
        createElement(DeviceSelectorTrigger, { key: "nowplaying", forceVisible: true }),
        createElement(DeviceSelectorHost, { key: "host" }),
      ),
    );

    const triggerMatches = html.match(/data-testid="device-selector-trigger"/g) ?? [];
    const popoverMatches = html.match(/data-testid="device-selector-popover"/g) ?? [];
    assert.equal(triggerMatches.length, 3);
    assert.equal(popoverMatches.length, 1);

    // Closed state renders zero popovers.
    connectState.selectorOpen = false;
    const closedHtml = renderToStaticMarkup(
      createElement("div", null, createElement(DeviceSelectorTrigger), createElement(DeviceSelectorHost)),
    );
    assert.equal((closedHtml.match(/data-testid="device-selector-popover"/g) ?? []).length, 0);
  } finally {
    delete globalThis.__deviceSelectorTestConnect;
    globalThis.document = prevDoc;
  }
});
