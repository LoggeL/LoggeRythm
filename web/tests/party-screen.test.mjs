import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileSource, moduleUrl } from "./support/compile.mjs";

const fixture = { player: null, detached: false };
globalThis.__partyScreenFixture = fixture;
// The screen is portaled to the body; the server renderer has neither.
globalThis.document = { body: null };

const reactUrl = import.meta.resolve("react");
const element = (source) => moduleUrl(`import { createElement as h } from ${JSON.stringify(reactUrl)}; ${source}`);
const nothing = moduleUrl("export default function Nothing() { return null; }");

test("a detached Jam poster never requests an invisible transcription or samples the local song", async () => {
  const stage = await import(await compileSource("src/components/now-playing/PosterStage.tsx", {
    "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
    "@/store/player": moduleUrl("export const usePlayerStore = (select) => select({});"),
    "@/components/LyricsRetry": moduleUrl("export const useLyricsWait = () => null; export default () => null;"),
    "@/hooks/useLyrics": moduleUrl(`
      export function useLyrics(artist, title, id) {
        globalThis.__partyScreenFixture.requests.push(id);
        return { lines: [], active: -1, progress: "Gesang wird erkannt" };
      }
    `),
    "@/hooks/useLivePlaybackTime": moduleUrl("export const useLivePlaybackTime = () => ++globalThis.__partyScreenFixture.clocks;"),
    "@/lib/poster": moduleUrl("export const countInDots = () => null, lineStartsAt = (line) => line.t, posterWords = () => [], sungUntil = () => null;"),
    "@/lib/trackArtists": moduleUrl("export const trackArtistLabel = (t) => t.artist;"),
    "./InkedWord": nothing,
    "./PosterType": element("export default ({ words }) => h('p', null, words.join(' '));"),
    "./fullscreen.module.css": moduleUrl("export default {};"),
  }));
  fixture.clocks = 0;
  fixture.requests = [];
  const track = { id: "41", title: "Laut und leise", artist: "Band" };
  const poster = (unsynced) => renderToStaticMarkup(createElement(stage.default, { track, canSeek: false, unsynced }));
  const detached = poster("Andere Wiedergabe");
  assert.match(detached, /Laut und leise/);
  assert.match(detached, /Andere Wiedergabe/);
  assert.doesNotMatch(detached, /Gesang wird erkannt/);
  assert.deepEqual(fixture.requests, []);
  assert.equal(fixture.clocks, 0);
  assert.match(poster(undefined), /Gesang wird erkannt/);
  assert.deepEqual(fixture.requests, ["41"]);
  assert.equal(fixture.clocks, 1);
});

const kiosk = await import(
  await compileSource(
    "src/components/party/PartyScreenKiosk.tsx",
    {
      react: reactUrl,
      "react-dom": moduleUrl("export const createPortal = (node) => node;"),
      "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
      "qrcode.react": element("export function QRCodeSVG({ value }) { return h('svg', { 'data-qr': value }); }"),
      "@/store/player": moduleUrl(
        "export const usePlayerStore = (select) => select(globalThis.__partyScreenFixture.player); export const currentTrack = (s) => s.queue[s.index] ?? null;",
      ),
      "@/store/party": moduleUrl("export const usePartyStore = (select) => select({ detached: globalThis.__partyScreenFixture.detached });"),
      "@/store/toast": moduleUrl("export const toast = { error() {} };"),
      "@/hooks/useDialogFocus": moduleUrl("export const useDialogFocus = () => {};"),
      "@/lib/cover": moduleUrl("export const hiResCover = (u) => u;"),
      "@/lib/trackArtists": moduleUrl("export const trackArtistLabel = (t) => t.artist;"),
      "@/components/Avatar": nothing,
      "@/components/icons": moduleUrl("export const CloseIcon = () => null; export const NextIcon = CloseIcon; export const PauseIcon = CloseIcon; export const PlayIcon = CloseIcon;"),
      "@/components/player/WaveformScrubber": element("export default function Skyline() { return h('div', { 'data-skyline': true }); }"),
      "@/components/player/useTrackTransition": moduleUrl("export const useTrackTransition = () => ({ phase: 'idle' }); export const useLiveTransitionProgress = () => {};"),
      "@/components/now-playing/RasterSleeve": nothing,
      "@/components/now-playing/PosterStage": element(
        "export default function PosterStage({ track, unsynced }) { return h('div', { 'data-stage': track.title, 'data-unsynced': unsynced ?? '' }); }",
      ),
      "@/components/now-playing/PosterType": element("export default function PosterType({ words }) { return h('p', null, words.join(' ')); }"),
      "@/components/now-playing/PastedPoster": nothing,
      "@/components/now-playing/partyScreen": element(
        "export const Clock = () => null; export const Reactions = () => null; export const useIdleChrome = () => false; export const useScreenAwake = () => null; export const JamSticker = ({ code, url }) => h('aside', { 'data-sticker': code, 'data-url': url });",
      ),
      "@/components/now-playing/posterPrint": moduleUrl(
        "export const NightToggle = () => null; export const PosterScene = () => null; export const usePosterPrint = () => ({ style: {}, night: false, scene: null, preferences: { enabled: true } });",
      ),
      "@/components/now-playing/fullscreen.module.css": moduleUrl("export default new Proxy({}, { get: (_, key) => key });"),
    },
    "PartyScreenKiosk",
  )
);

const entry = (id, title, addedBy) => ({ id, deezer_id: `d${id}`, title, artist: `${title}-Band`, album: "Album", cover: "", duration_sec: 200, added_by: addedBy });
const tracks = [entry(1, "Eins", "Mia"), entry(2, "Zwei", "Ben"), entry(3, "Drei", "Ada"), entry(4, "Vier", "Kim"), entry(5, "Fünf", "Lou"), entry(6, "Sechs", "Eli")];
const party = (overrides = {}) => ({ code: "ABC123", name: "WG", members: [{}, {}], tracks, current_index: 0, is_playing: true, ...overrides });

/** The local player on the Jam queue, playing the entry at `index`. */
const onJamQueue = (index) => ({
  queue: tracks.map((t) => ({ id: t.deezer_id })),
  partyQueueItemIds: tracks.map((t) => t.id),
  index,
  isPlaying: true,
  error: null,
});

function render({ player = onJamQueue(0), detached = false, canControl = true, state = party() } = {}) {
  fixture.player = player;
  fixture.detached = detached;
  return renderToStaticMarkup(
    createElement(kiosk.default, {
      party: state,
      shareUrl: "https://example.test/party/ABC123",
      canControl,
      onTogglePlayback() {},
      onNext() {},
      onReact() {},
      onClose() {},
    }),
  );
}

test("the party screen follows what this device actually plays, with its wisher, line-up, QR and skyline", () => {
  // The local handover (crossfade) is ahead of the Jam's current_index.
  const html = render({ player: onJamQueue(1) });
  assert.match(html, /data-stage="Zwei" data-unsynced=""/);
  assert.match(html, /gewünscht von <strong>Ben<\/strong>/);
  assert.match(html, /data-sticker="ABC123" data-url="https:\/\/example\.test\/party\/ABC123"/);
  assert.match(html, /data-skyline/);
  const lineUp = html.slice(html.indexOf("Danach"), html.indexOf("</ol>"));
  assert.deepEqual([...lineUp.matchAll(/<b>([^<]+)<\/b>/g)].map((m) => m[1]), ["Drei", "Vier", "Fünf"]);
});

test("a device playing something else shows the Jam's song without its own clock", () => {
  const elsewhere = { queue: [{ id: "x" }], partyQueueItemIds: [], index: 0, isPlaying: true, error: null };
  const detached = render({ player: elsewhere, detached: true });
  assert.match(detached, /data-stage="Eins" data-unsynced="Dieses Gerät spielt andere Musik/);
  assert.doesNotMatch(detached, /data-skyline/);
  assert.match(detached, /Wieder verbinden/);

  const notFollowing = render({ player: elsewhere });
  assert.match(notFollowing, /data-unsynced="Dieses Gerät folgt der Jam gerade nicht/);
  assert.doesNotMatch(notFollowing, /data-skyline|Wieder verbinden/);
});

test("an empty Jam is an invitation with the QR code", () => {
  const silent = { queue: [], partyQueueItemIds: [], index: -1, isPlaying: false, error: null };
  const html = render({ player: silent, state: party({ tracks: [], current_index: -1 }) });
  assert.match(html, /Wünsch dir was/);
  assert.match(html, /data-qr="https:\/\/example\.test\/party\/ABC123"/);
  assert.doesNotMatch(html, /data-stage|Danach/);

  const queued = render({ player: silent, state: party({ current_index: -1 }) });
  assert.match(queued, /Gleich geht’s los/);
  assert.match(queued, /Danach/);
});

test("guests without control can react but not steer playback", () => {
  const html = render({ canControl: false });
  assert.doesNotMatch(html, /aria-label="(Pause|Abspielen|Nächster Titel)"/);
  for (const emoji of kiosk.PARTY_REACTION_EMOJIS) assert.ok(html.includes(`aria-label="Reaktion ${emoji} senden"`));
});
