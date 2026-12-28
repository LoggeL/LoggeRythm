// Start scripts/mock-api.mjs and the production build (npm start). Use an
// empty browser context with a real service worker. Never hit a real catalog.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const url = new URL(process.env.LR_QA_URL || "http://127.0.0.1:3000");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Use a local mock server");
const fixture = async (path) => {
  const response = await fetch(url.origin + path, { redirect: "error" });
  assert.equal(response.status, 200);
  return response.json();
};
assert.equal((await fixture("/api/auth/me")).email, "demo@loggerythm.test", "Use scripts/mock-api.mjs");
const playlist = await fixture("/api/playlists/2");
const ids = playlist.tracks.map((track) => String(track.id));
assert.equal(ids.length, 18);
const browser = await chromium.launch({ executablePath: process.env.LR_CHROMIUM, headless: true, args: ["--mute-audio"] });

async function playDownloaded(page) {
  await page.getByRole("button", { name: playlist.name + " offline abspielen", exact: true }).click();
  await page.waitForFunction((id) => [...document.querySelectorAll("audio")].some(
    (player) => player.dataset.trackId === id && !player.paused && player.currentTime > 0.25,
  ), ids[0]);
  const toggle = page.getByRole("button", { name: "Songtext", exact: true }).first();
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  const lyrics = page.getByRole("region", { name: "Songtext" });
  await lyrics.waitFor();
  return lyrics;
}

async function checkWidth(page, width) {
  await page.setViewportSize({ width, height: width === 320 ? 620 : 840 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const size = await page.evaluate(() => {
    const header = document.querySelector("header");
    return [document.documentElement.scrollWidth, header.scrollWidth - header.clientWidth];
  });
  assert.deepEqual(size, [width, 0], "Offline screen at " + width + "px");
}

async function checkVisibleImages(page) {
  await page.waitForFunction(() => {
    const visible = [...document.images].filter((image) => {
      const rect = image.getBoundingClientRect();
      return rect.width && rect.height && rect.top < innerHeight && rect.bottom > 0;
    });
    return visible.length > 0 && visible.every((image) => image.naturalWidth > 0);
  });
}

try {
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1380, height: 840 }, reducedMotion: "reduce", locale: "de-DE" });
  ctx.on("weberror", (error) => errors.push(error.error().message));
  await ctx.routeWebSocket("**/*", () => {});
  await ctx.route("**/*", (route) => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
  await ctx.addInitScript((origin) => {
    if (location.origin !== origin || window !== window.top) return;
    if (!localStorage.getItem("sf_player")) {
      localStorage.setItem("sf_player", JSON.stringify({ version: 0, state: { muted: true, volume: 0, queueOpen: false, lyricsOpen: false } }));
    }
  }, url.origin);
  const first = await ctx.newPage();
  await first.goto(url.origin + "/playlist/2", { waitUntil: "domcontentloaded" });
  await first.waitForFunction(() => navigator.serviceWorker.controller !== null);
  // Simulate the app's initial fetch failing before a response can enter
  // the service worker cache. Keep the actual retry and storage path intact.
  await first.setViewportSize({ width: 320, height: 620 });
  await first.evaluate(() => {
    const fetch = window.fetch;
    window.restoreStreamRequests = () => { window.fetch = fetch; };
    window.fetch = (input, options) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
      if (/^\/api\/tracks\/\d+\/stream$/.test(pathname)) {
        return Promise.resolve(new Response("HTTPSConnectionPool read timeout", { status: 503 }));
      }
      return fetch(input, options);
    };
  });
  await first.getByRole("button", { name: /^Offline verfügbar machen/ }).first().click();
  const alert = first.getByRole("alert").filter({ hasText: "Download unvollständig" });
  await alert.waitFor();
  const summary = await alert.innerText();
  assert.match(summary, /18 von 18 Titeln fehlen\./);
  assert.doesNotMatch(summary, /HTTP|503|timeout/);
  assert.ok(summary.length < 100);
  const bounds = await alert.boundingBox();
  assert.ok(bounds && bounds.height <= 155 && bounds.x >= 0 && bounds.x + bounds.width <= 320);
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 620);
  assert.equal(await first.evaluate(() => Boolean(JSON.parse(localStorage.getItem("sf_downloads"))?.["2"])), false);
  await first.evaluate(() => window.restoreStreamRequests());
  await alert.getByRole("button", { name: "Download erneut versuchen" }).click();
  await first.getByRole("button", { name: "Offline-Download entfernen", exact: true }).waitFor();
  assert.equal(await alert.count(), 0);
  await first.setViewportSize({ width: 1380, height: 840 });
  const saved = await first.evaluate(async () => ({
    ids: JSON.parse(localStorage.getItem("sf_downloads"))["2"].trackIds,
    audio: (await (await caches.open("sf-audio")).keys()).length,
  }));
  assert.deepEqual(saved, { ids, audio: ids.length });
  await first.goto(url.origin + "/library?tab=downloads", { waitUntil: "domcontentloaded" });
  await playDownloaded(first);
  const savedLyrics = await first.evaluate(async (id) => {
    const deadline = performance.now() + 10_000;
    while (performance.now() < deadline) {
      const hit = await caches.match("/offline-lyrics/" + id, { cacheName: "sf-lyrics" });
      const data = hit && await hit.json();
      if (data?.word_alignment?.aligned_lines > 0) return data;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Missing cached word times");
  }, ids[0]);
  assert.ok(savedLyrics.word_alignment.aligned_lines > 10);
  await first.close();

  // A new document must start from a deep link with the network disconnected.
  await ctx.setOffline(true);
  const page = await ctx.newPage();
  await page.goto(url.origin + "/playlist/2", { waitUntil: "domcontentloaded" });
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await page.getByRole("button", { name: "Offline-Downloads öffnen" }).click();
  await page.getByRole("button", { name: playlist.name + " offline abspielen", exact: true }).waitFor();
  for (const width of [320, 390, 768, 1024, 1380]) await checkWidth(page, width);
  const ranges = await page.evaluate((tracks) => Promise.all(tracks.map(async (id) => {
    const response = await fetch("/api/tracks/" + id + "/stream?quality=high", { headers: { Range: "bytes=0-63" } });
    return response.status === 206 && (await response.arrayBuffer()).byteLength === 64;
  })), ids);
  assert.deepEqual(ranges, ids.map(() => true));
  const panel = await playDownloaded(page);
  await page.evaluate((id) => { document.querySelector('audio[data-track-id="' + id + '"]').currentTime = 10; }, ids[0]);
  await page.waitForFunction(([region, lines]) => lines.some((line) => region.innerText.includes(line.text)),
    [await panel.elementHandle(), savedLyrics.lines]);
  await checkVisibleImages(page);
  const deadLinks = 'a[href^="/artist"], a[href^="/album"]';
  assert.equal(await page.locator(deadLinks).count(), 0);
  await page.getByRole("button", { name: "Jetzt läuft öffnen" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Vollbildplayer" });
  await dialog.waitFor();
  await checkVisibleImages(page);
  const tabs = dialog.getByRole("tab");
  assert.equal(await tabs.count(), 3);
  await tabs.first().press("End");
  await dialog.getByRole("tab", { selected: true, name: "Folgt" }).waitFor();
  assert.equal(await dialog.locator(deadLinks).count(), 0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  for (const width of [320, 390]) await checkWidth(page, width);
  assert.deepEqual(errors, []);
  console.log("PASS Offline restart, playback, lyrics, artwork, queue and byte ranges for all " + ids.length + " downloads");
} finally {
  await browser.close();
}
