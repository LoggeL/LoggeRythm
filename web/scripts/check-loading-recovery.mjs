/**
 * Run against a built web app. Every API response is local to this isolated
 * browser context. Never use an existing account or contact a music provider.
 */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const url = new URL(process.env.LR_QA_URL || "http://localhost:3107/search");
const browser = await chromium.launch({ executablePath: process.env.LR_CHROMIUM, headless: true, args: ["--mute-audio"] });
const track = {
  id: "6001", title: "Nur wegen dir", artist: "Nachtfalter", album: "Neonregen",
  cover: "", duration_sec: 180, artist_id: "100", album_id: "5000",
};
const saved = { ...track, id: "6002", title: "Sternenstaub" };
const fixture = {
  "/api/auth/me": { id: 1, email: "qa@example.test", display_name: "QA", is_approved: true, is_admin: false },
  "/api/me/settings": {
    preferred_quality: "high", crossfade_enabled: false, crossfade_duration_sec: 0,
    share_listening_activity: false, auto_radio_enabled: false,
    privacy: { share_listening_activity: false, diagnostics_transitions: false, diagnostics_audio_performance: false, diagnostics_include_tracks: false },
  },
  "/api/party/active": null,
  "/api/karaoke/ready": { track_ids: [] },
  "/api/cached-tracks": { ids: [] },
  "/api/track-plays": {},
  "/api/resolve/jobs": [],
  "/api/genres": [],
  "/api/me/likes": [],
  "/api/me/download-templates": {
    templates: [], builtin_track_pattern: "{artist} - {title}",
    builtin_playlist_pattern: "{index} - {artist} - {title}", placeholders: [],
  },
  "/api/me/following/artists": [],
  "/api/playlists": [],
  "/api/playlists/invitations": [],
  "/api/playlist-folders": [],
  "/api/home/release-radar": [],
};
const diagnostic = "Deezer error: Public Deezer API request failed: HTTPSConnectionPool(host='api.deezer.com', port=443): Read timed out. (read timeout=8.0)";
const errors = [];
try {
  const context = await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce" });
  await context.addInitScript((song) => {
    delete Navigator.prototype.serviceWorker;
    localStorage.setItem("sf_downloads", JSON.stringify({ local: { name: "Reise", total: 1, tracks: [song] } }));
  }, saved);
  await context.routeWebSocket("**/*", () => {});
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  page.on("pageerror", (error) => errors.push(error.message));
  let sessionFails = true;
  let mode = "outage";
  const requests = [];
  const count = (term, kind) => requests.filter(([q, type]) => q === term && (!kind || type === kind)).length;
  await context.route("**/*", async (route) => {
    const { origin, pathname, searchParams } = new URL(route.request().url());
    if (origin !== url.origin) return route.abort();
    if (!pathname.startsWith("/api/")) return route.continue();
    if (pathname === "/api/auth/me" && sessionFails) return route.fulfill({ status: 503, json: { detail: "Sitzung nicht erreichbar" } });
    if (pathname.startsWith("/api/search") || pathname === "/api/users") {
      const term = searchParams.get("q");
      const kind = searchParams.get("type") ?? pathname.split("/").at(-1);
      requests.push([term, kind]);
      if (kind === "users") return route.fulfill({ json: [] });
      if (mode === "partial" && kind === "track") return route.fulfill({ json: [track] });
      if (mode === "outage" || mode === "partial") return route.fulfill({ status: 500, json: { detail: diagnostic } });
      if (mode === "quota") return route.fulfill({ status: 429, headers: { "Retry-After": "2" }, json: { detail: "Limit" } });
      if (mode === "artist" && kind === "artist") return route.fulfill({ json: [{ id: "123", name: "Test Artist", picture: "" }] });
      return route.fulfill({ json: [] });
    }
    if (Object.hasOwn(fixture, pathname)) return route.fulfill({ json: fixture[pathname] });
    errors.push("Missing QA fixture " + pathname);
    return route.fulfill({ status: 501, json: { detail: "Missing QA fixture " + pathname } });
  });
  const input = page.locator("[data-global-search-input]");
  const notice = page.locator("[data-search-notice]");
  const retry = notice.getByRole("button", { name: /Erneut versuchen/ });
  const noHits = page.getByText("Keine Ergebnisse für", { exact: false });
  const assertFits = async () => {
    assert.ok(await notice.evaluate((node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Sitzung konnte nicht geladen werden" }).waitFor();
  sessionFails = false;
  await page.getByRole("button", { name: "Erneut versuchen" }).click();
  await input.fill("nur wegen");
  await notice.getByText("Titel, Künstler, Alben und Playlists konnten nicht geladen werden.").waitFor();
  assert.equal(await notice.count(), 1);
  assert.equal(await retry.count(), 1);
  assert.equal(await noHits.count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /HTTPSConnectionPool|api.deezer.com|Read timed out/);
  assert.equal(count("nur wegen"), 5);
  await page.getByRole("button", { name: "Schnellsuche öffnen" }).click();
  await page.getByRole("dialog").getByText("Deezer antwortet zu langsam").waitFor();
  assert.equal(count("nur wegen"), 5, "opening the palette must not repeat the failed search");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });

  mode = "partial";
  await retry.click();
  await page.getByRole("button", { name: "Nur wegen dir von Nachtfalter abspielen" }).waitFor();
  await notice.getByText("Künstler, Alben und Playlists konnten nicht geladen werden.").waitFor();
  assert.equal(count("nur wegen"), 9);
  assert.equal(count("nur wegen", "users"), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertFits();
  assert.ok((await notice.boundingBox()).height < 120, "keep partial results within reach on phones");
  mode = "success";
  await input.press("Enter");
  await notice.waitFor({ state: "hidden" });
  await page.getByText("Top-Treffer", { exact: true }).waitFor();
  assert.equal(count("nur wegen", "track"), 2, "a good result must survive retry");
  assert.equal(count("nur wegen"), 12);
  await page.getByText(/Ergebnis geladen/).waitFor({ state: "attached" });
  console.log("PASS session, four timeouts, shared quick search, mobile layout, partial retry and Enter");

  mode = "quota";
  await input.fill("Wartezeit");
  await notice.getByText("Zu viele Suchanfragen auf einmal").waitFor();
  assert.equal(await retry.isDisabled(), true);
  await input.press("Enter");
  assert.equal(count("Wartezeit"), 5);
  mode = "success";
  await retry.click();
  await noHits.waitFor();
  assert.equal(count("Wartezeit"), 9);
  assert.equal(await notice.count(), 0);

  mode = "artist";
  await input.fill("tab regression");
  await page.getByText("Test Artist", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Titel", exact: true }).click();
  await page.getByText("Keine Ergebnisse für „tab regression“.", { exact: true }).waitFor();
  console.log("PASS rate limit, countdown, real empty response and active tab");

  await context.setOffline(true);
  await input.fill("Sternenstaub");
  await notice.getByText("Du bist offline").waitFor();
  await page.getByText("Sternenstaub", { exact: true }).first().waitFor();
  assert.equal(count("Sternenstaub"), 0);
  assert.equal(await noHits.count(), 0);
  await context.setOffline(false);
  await notice.waitFor({ state: "hidden" });
  await page.getByText(/1 Ergebnis geladen/).waitFor({ state: "attached" });
  assert.equal(count("Sternenstaub"), 1);
  assert.equal(await noHits.count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS on-device match, offline pause, automatic reconnect and no uncaught browser errors");
  await page.close();
  await checkPlayback(context);
  await checkSignInOptions();
  assert.deepEqual(errors, []);
} catch (error) {
  console.error("Browser diagnostics", errors);
  throw error;
} finally {
  await browser.close();
}

async function checkSignInOptions() {
  for (const path of ["/login", "/register"]) {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 320, height: 680 } });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on("pageerror", (e) => errors.push(e.message));
    let attempts = 0;
    let writes = 0;
    await page.route("**/*", (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== url.origin) return route.abort();
      if (!pathname.startsWith("/api/")) return route.continue();
      if (route.request().method() !== "GET") writes++;
      if (pathname !== "/api/auth/providers") return route.fulfill({ status: 401, json: {} });
      if (++attempts === 1) {
        return path === "/login"
          ? route.fulfill({ status: 502, json: { detail: diagnostic } })
          : route.fulfill({ json: { google: "false", passkey: false } });
      }
      return route.fulfill({ json: { google: true, passkey: false } });
    });
    await page.goto(new URL(path, url).href, { waitUntil: "domcontentloaded" });
    const email = page.locator('input[type="email"]').first();
    await email.fill("test@example.invalid");
    const google = page.getByRole("link", { name: /Mit Google/ });
    const retry = page.getByRole("button", { name: "Erneut versuchen", exact: true });
    await retry.waitFor();
    assert.equal(await google.count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /HTTPSConnectionPool|Read timed out|\/auth\/providers/);
    await retry.click();
    await google.waitFor();
    assert.equal(await email.inputValue(), "test@example.invalid");
    assert.equal(attempts, 2);
    assert.equal(writes, 0);
    await context.close();
  }
  console.log("PASS sign-in and registration recover provider options without submitting or clearing the form");
}

// An actual media element plays silence in a muted browser. The next track's
// preparatory POST fails twice, then its stream works when explicitly chosen.
async function checkPlayback(context) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1728, height: 950 });
  page.setDefaultTimeout(9000);
  page.on("pageerror", (error) => errors.push(error.message));
  const next = { ...track, id: "6003", title: "Nachtfahrt" };
  // Keep the queue above the separate auto-radio top-up threshold.
  const queue = [track, next, next, ...Array.from({ length: 5 }, (_, i) => ({ ...track, id: String(6100 + i) }))];
  await page.addInitScript((queue) => {
    const origins = queue.map(() => "context");
    localStorage.setItem("sf_player", JSON.stringify({ version: 0, state: { muted: true, volume: 0, queueOpen: true } }));
    localStorage.setItem("sf_player_session:1", JSON.stringify({
      version: 1, userId: "1", queue, origins, originalQueue: queue, originalOrigins: origins,
      originalIndexes: queue.map((_, i) => i), queueContext: "Test", index: 0, currentTime: 0, shuffle: false, radioActive: false,
    }));
  }, queue);
  const silence = silentWave(30);
  const attempts = [];
  let outage = true;
  const failedStreams = [];
  await page.route("**/api/me/plays", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/tracks/**", (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith("/audio-meta")) {
      return route.fulfill({ json: {
        deezer_id: pathname.split("/").at(-2), peaks: Array(96).fill(0),
        loudness_lufs: null, loudness_gain_db: null, loudness_peak: 0,
        bpm: null, duration_sec: 30, intro_end_sec: null, outro_start_sec: null, analyzed_at: null,
      } });
    }
    if (pathname.endsWith("/preload")) {
      attempts.push([pathname, searchParams.get("quality")]);
      return route.abort("failed");
    }
    if (pathname.endsWith("/stream")) {
      if (outage) {
        failedStreams.push(pathname);
        return route.fulfill({ status: 503, json: { detail: diagnostic } });
      }
      const start = route.request().headers().range?.match(/^bytes=(\d+)-/);
      const offset = start ? Number(start[1]) : 0;
      return route.fulfill({
        status: start ? 206 : 200,
        contentType: "audio/wav", body: silence.subarray(offset),
        headers: {
          "Accept-Ranges": "bytes",
          ...(start ? { "Content-Range": `bytes ${offset}-${silence.length - 1}/${silence.length}` } : {}),
        },
      });
    }
    const song = queue.find(({ id }) => pathname === "/api/tracks/" + id);
    if (song) return route.fulfill({ json: song });
    return route.fallback();
  });
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  const player = page.locator('footer[aria-label="Musikplayer"]');
  const hint = page.locator('[data-queue-index="1"] [data-preload-hint]');
  await page.locator('[data-queue-index="1"]').waitFor();
  assert.equal(attempts.length, 0);
  const first = page.locator('audio[data-track-id="6001"]');
  await page.waitForFunction(() => document.querySelector('audio[data-track-id="6001"]')?.error);
  await page.waitForTimeout(1750); // Cross the first automatic retry deadline.
  assert.deepEqual(failedStreams, ["/api/tracks/6001/stream"]);
  const play = player.getByRole("button", { name: "Abspielen", exact: true });
  await play.click();
  await page.waitForFunction(() => document.querySelector('audio[data-track-id="6001"]')?.error);
  await player.getByRole("button", { name: "Pause", exact: true }).click();
  await page.waitForTimeout(1750);
  assert.deepEqual(failedStreams, Array(2).fill("/api/tracks/6001/stream"));
  assert.equal(await play.locator(".animate-spin").count(), 0);
  assert.equal(await page.locator("[data-player-error]").count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /HTTPSConnectionPool/);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Shift+/");
  const dialog = page.getByRole("dialog", { name: "Tastenkürzel" });
  await dialog.focus();
  await page.keyboard.press("Shift+Tab");
  assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
  await dialog.focus();
  await page.keyboard.press("/");
  assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  console.log("PASS paused stream failure, cancelled retry and modal keyboard isolation");
  outage = false;
  await player.getByRole("button", { name: "Abspielen", exact: true }).click();
  await hint.waitFor();
  assert.deepEqual(attempts, Array(2).fill(["/api/tracks/6003/preload", "high"]));
  assert.ok(await first.evaluate((el) => !el.paused && el.currentTime > 2));
  assert.equal(await page.locator("[data-preload-hint]").count(), 1, "duplicate queue rows must not show the issue twice");
  assert.equal(await page.locator("[data-player-error]").count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /Failed to fetch|konnte nicht vorgeladen/);
  // Near the end, the second deck can buffer a working stream even though
  // its POST failed. Seeking on the first deck must not revive that failure.
  await first.evaluate((el) => { el.currentTime = el.duration - 9; });
  await hint.waitFor({ state: "hidden" });
  await first.evaluate((el) => new Promise((resolve) => {
    el.addEventListener("canplay", () => requestAnimationFrame(() => requestAnimationFrame(resolve)), { once: true });
    el.currentTime = el.duration - 6;
  }));
  assert.equal(await hint.count(), 0);
  await player.getByRole("button", { name: "Nächster Titel", exact: true }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll("audio")).some(
    (el) => el.dataset.trackId === "6003" && !el.paused && el.currentTime > 0,
  ));
  await hint.waitFor({ state: "hidden" });
  assert.equal(await page.locator("[data-player-error]").count(), 0);
  console.log("PASS failed preload, uninterrupted playback, one queue hint and successful skip");
  await player.getByRole("button", { name: "Pause", exact: true }).click();
  await checkPlayerTitle(page, next);
  await checkVocalUpgrade(context, page, player);
  await checkPageRecovery(page);
  await checkCatalogCooldown(page);
  await checkLyricScroll(page);
  await checkInstrumentalLabel(page, player);
  await checkRadioPreview(page, player, queue);
}

// The menu can open a station for the very same song that is already
// playing. Until the user picks a row, preserve the current media and queue.
async function checkRadioPreview(page, player, queue) {
  const snapshot = () => page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    const session = JSON.parse(localStorage.getItem("sf_player_session:1"));
    const media = document.querySelector("audio[data-track-id]");
    return {
      index: session.index, context: session.queueContext, station: session.radioStation,
      ids: session.queue.map((track) => track.id), radio: session.radioActive,
      time: media.currentTime, paused: media.paused,
    };
  });
  const result = page.locator("main");
  const links = result.getByRole("button", { name: /^Weitere Optionen für / });
  const extra = queue.slice(3);
  await page.route("**/api/search**", (route) => {
    const u = new URL(route.request().url());
    const kind = u.searchParams.get("type") ?? u.pathname.split("/").at(-1);
    return route.fulfill({ json: kind === "track" ? [track] : [] });
  });
  await page.route("**/api/users**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/radio/6001", (route) => route.fulfill({ json: [track, ...extra, track, extra[0]] }));
  await page.goto(new URL("/search?q=Vorschau", url).href, { waitUntil: "domcontentloaded" });
  await links.first().waitFor();
  await player.getByRole("button", { name: "Abspielen", exact: true }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll("audio")).some(
    (el) => el.dataset.trackId === "6001" && !el.paused && el.currentTime > 0,
  ));
  const before = await snapshot();
  assert.equal(before.context, "Test");
  await links.first().click();
  await page.getByText("Zum Song-Radio", { exact: true }).click();
  await page.waitForURL("**/radio/song/6001");
  await result.getByRole("button", { name: "Radio starten", exact: true }).waitFor();
  const after = await snapshot();
  assert.ok(after.time >= before.time);
  assert.equal(after.paused, false);
  assert.deepEqual({ ...after, time: before.time }, before);
  const rows = result.getByRole("button", { name: /^Abspielen:/ });
  assert.equal(await rows.count(), extra.length + 1);
  await rows.nth(1).click();
  await result.getByRole("button", { name: "Pausieren", exact: true }).click();
  const picked = await snapshot();
  assert.equal(picked.index, 1);
  assert.equal(picked.station, "/radio/song/6001");
  assert.equal(picked.radio, true);
  assert.deepEqual(picked.ids, [track, ...extra].map((t) => t.id));
  await page.goBack();
  await links.first().waitFor();
  await page.goForward();
  await result.getByRole("button", { name: "Fortsetzen", exact: true }).waitFor();
  assert.equal((await snapshot()).index, 1);
  await page.goBack();
  await links.first().waitFor();
  await player.getByRole("button", { name: /Jetzt läuft öffnen/ }).first().click();
  const fullscreen = page.getByRole("dialog", { name: "Vollbildplayer" });
  const source = fullscreen.getByRole("link", { name: /^Zum Radio:/ });
  assert.equal(await source.getAttribute("href"), picked.station);
  await source.click();
  await fullscreen.waitFor({ state: "hidden" });
  await result.getByRole("button", { name: "Fortsetzen", exact: true }).waitFor();
  const returned = await snapshot();
  assert.equal(returned.paused, true);
  assert.deepEqual({ ...returned, time: picked.time }, picked);
  console.log("PASS song radio opens without interrupting playback and starts only on the chosen row");
}

async function checkPlayerTitle(page, song) {
  const expected = `${song.title} • ${song.artist}`;
  assert.equal(await page.title(), expected);
  const titles = await page.evaluateHandle(() => {
    const changes = [];
    const observer = new MutationObserver(() => changes.push(document.title));
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return { changes, observer };
  });
  await page.locator('a[href="/library"]').first().click();
  await page.getByRole("heading", { name: "Bibliothek", level: 1 }).waitFor();
  await page.goBack();
  await page.waitForURL(url.href);
  const seen = await titles.evaluate(({ changes, observer }) => {
    observer.disconnect();
    return [...new Set([...changes, document.title])];
  });
  assert.deepEqual(seen, [expected]);
  assert.equal(await page.locator("head > title").count(), 1);
  console.log("PASS current song stays in the tab title during navigation");
}

async function checkInstrumentalLabel(page, player) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = [];
  await page.route("**/api/lyrics?*", (route) => {
    const variant = new URL(route.request().url()).searchParams.get("variant") || "default";
    const action = route.request().headers()["x-lyrics-action"];
    calls.push([variant, action]);
    if (variant !== "ai") return route.fulfill({ json: {
      lines: [], synced: false, instrumental: true, source: "lrclib", ai_generated: false,
    } });
    return route.fulfill({ json: action === "retry" ? {
      synced: true, source: "karaoke-cohere2-q8-v1-vocal", ai_generated: true,
      lines: [{ t: 0, text: "Gesprochener Test" }],
    } : {
      synced: false, source: null, ai_generated: false, lines: null,
      transcription: { state: "failed", message: "Die Aufnahme fehlt." },
    } });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const dock = page.getByRole("region", { name: "Songtext" });
  await player.getByRole("button", { name: "Songtext", exact: true }).click();
  await dock.getByText(/instrumental/i).first().waitFor();
  assert.deepEqual(calls, [["default", undefined]]);
  const ai = dock.getByRole("button", { name: "KI", exact: true });
  assert.equal(await ai.count(), 1, "A provider flag must allow manual recognition");
  await ai.click();
  await dock.getByText(/Die Aufnahme fehlt/).waitFor();
  await dock.getByRole("button", { name: /Erneut versuchen/ }).click();
  await dock.getByText("Gesprochener Test", { exact: true }).waitFor();
  await dock.getByRole("button", { name: "Original", exact: true }).click();
  await dock.getByText(/instrumental/i).first().waitFor();
  await ai.click();
  await dock.getByText("Gesprochener Test", { exact: true }).waitFor();
  assert.deepEqual(calls, [["default", undefined], ["ai", undefined], ["ai", "retry"]]);
  console.log("PASS manual vocal lookup on an instrumental label, retry, original label and cached return");

  // A short stage must keep both the source switch and the text within reach.
  const queueDock = page.getByRole("complementary", { name: "Warteschlange" });
  await queueDock.waitFor();
  await page.setViewportSize({ width: 568, height: 320 });
  await queueDock.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog", { name: "Warteschlange" }).count(), 0);
  await page.getByRole("button", { name: /Jetzt läuft öffnen/ }).first().click();
  await page.getByRole("tab", { name: "Text", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "Text" });
  await panel.getByRole("button", { name: "Original", exact: true }).click();
  await panel.getByText("Als instrumental markiert", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "KI", exact: true }).click();
  await panel.getByText("Gesprochener Test", { exact: true }).waitFor();
  assert.equal(calls.length, 3);
  console.log("PASS landscape source controls remain reachable above the instrumental notice");

  const variants = [];
  await page.route("**/api/lyrics/translation?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    variants.push(params.get("variant"));
    if (variants.length === 1) return route.fulfill({
      status: 500, json: { detail: "Die Übersetzung ist gerade nicht möglich." },
    });
    return route.fulfill({ json: {
      deezer_id: params.get("deezer_id"), variant: "ai", language: "de",
      source_language: "en", already_in_target: false, cached: false, model: "fixture",
      lines: [{ t: 0, text: "Gesprochener Test", translation: "Übersetzter Test" }],
    } });
  });
  await page.setViewportSize({ width: 320, height: 620 });
  await panel.getByRole("button", { name: "Übersetzen", exact: true }).click();
  const retry = panel.getByRole("button", { name: /Erneut versuchen/ });
  await retry.waitFor();
  // A wrapped toolbar once painted under the invisible top of the lyric scroller.
  assert.ok(await retry.evaluate((button) => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }), "The lyric scroller covers the translation retry");
  await retry.click();
  const translated = panel.getByText("Übersetzter Test", { exact: true });
  await translated.waitFor();
  await panel.getByRole("button", { name: "Original", exact: true }).click();
  await translated.waitFor({ state: "hidden" });
  await panel.getByRole("button", { name: "KI", exact: true }).click();
  await translated.waitFor();
  assert.deepEqual(variants, ["ai", "ai"]);
  assert.equal(calls.length, 3);
  console.log("PASS translation retry stays clickable on narrow screens and uses the selected AI text");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  await queueDock.waitFor();
  console.log("PASS a dock never turns into a blocking sheet and reappears when the window widens");
}

async function checkLyricScroll(page) {
  let ready = false;
  await page.route("**/api/lyrics?*", (route) => route.fulfill({ json: {
    ai_generated: true, synced: true, source: ready ? "karaoke-cohere2-q8-v1-vocal" : "groq-word-v4",
    transcription: ready ? undefined : { state: "processing", stage: "transcribing" },
    lines: Array.from({ length: ready ? 54 : 48 }, (_, index) => ({
      t: index * 0.5, text: (ready ? "Neue Zeile " : "Alte Zeile ") + (index + 1),
      words: ready && index === 27 ? [
        { t: 13.2, end: 13.42, text: "Neue" },
        { t: 13.5, end: 13.63, text: "Zeile" },
        { t: 13.7, end: 13.9, text: "28" },
      ] : undefined,
    })),
  } }));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Jetzt läuft öffnen" }).first().click();
  await page.getByRole("tab", { name: "Text", exact: true }).click();
  const verses = page.getByRole("region", { name: "Songtextzeilen" });
  const active = verses.locator('[aria-current="true"]');
  const resume = page.getByRole("button", { name: "Synchronisieren", exact: true });
  const offset = () => active.evaluate((line) => {
    const box = line.getBoundingClientRect();
    const pane = line.parentElement.getBoundingClientRect();
    return Math.abs(box.top + box.height / 2 - pane.top - pane.height / 2);
  });
  await verses.getByText("Alte Zeile 18", { exact: true }).click();
  await active.filter({ hasText: /Alte Zeile 1[78]/ }).waitFor();
  await verses.hover();
  await page.mouse.wheel(0, 620);
  await resume.waitFor();
  ready = true;
  await verses.getByText("Neue Zeile 1", { exact: true }).waitFor({ state: "attached" });
  assert.ok(await offset() > 100, "receiving a new transcript must not interrupt manual reading");
  await resume.waitFor({ state: "hidden" });
  assert.ok(await offset() < 4, "return to the current verse after five seconds");
  await page.setViewportSize({ width: 820, height: 680 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await offset() < 4, "keep a paused verse centered across layout changes");
  console.log("PASS manual reading survives lyric replacement, timeout and resize");
  await verses.getByText("Neue Zeile 28", { exact: true }).click();
  await active.filter({ hasText: /Neue\s*Zeile\s*28/ }).waitFor();
  const positions = await page.locator("audio[data-track-id]").evaluateAll((els) => els.map((el) => el.currentTime));
  assert.ok(positions.some((t) => Math.abs(t - 13.2) < 0.025), `Expected first word at 13.2 s, got ${positions}`);
  console.log("PASS jump to a lyric before its first word has finished");
}

async function checkVocalUpgrade(context, page, player) {
  const calls = [];
  let phase = "pending";
  await page.evaluate(async () => {
    const downloads = JSON.parse(localStorage.getItem("sf_downloads"));
    downloads.other = { name: "Zugfahrt", total: 1, trackIds: ["6003"] };
    localStorage.setItem("sf_downloads", JSON.stringify(downloads));
    const audio = await caches.open("sf-audio");
    await audio.put("/api/tracks/6003/stream", new Response("cached"));
    const lyrics = await caches.open("sf-lyrics");
    await lyrics.put("/offline-lyrics/6003", Response.json({
      synced: true, source: "groq-word-v4", ai_generated: true,
      lines: [{ t: 0, text: "Bisherige Fassung" }],
    }));
  });
  const cachedText = () => page.evaluate(async () =>
    (await (await caches.match("/offline-lyrics/6003", { cacheName: "sf-lyrics" })).json()).lines[0].text
  );
  await page.route("**/api/lyrics?*", (route) => {
    const headers = route.request().headers();
    calls.push([headers.prefer, headers["x-lyrics-action"]]);
    const transcription = phase === "pending"
      ? { state: "processing", stage: "separating", stage_percent: 47 }
      : phase === "error" ? { state: "failed", message: "Die Aufnahme fehlt." } : undefined;
    return route.fulfill({ json: {
      synced: true, source: transcription ? "groq-word-v4" : "karaoke-cohere2-q8-v1-vocal",
      ai_generated: true, lines: [{ t: 0, text: transcription ? "Bisherige Fassung" : "Neue Fassung" }], transcription,
    } });
  });
  const button = player.getByRole("button", { name: "Songtext", exact: true });
  const dock = page.getByRole("region", { name: "Songtext" });
  await button.click();
  const old = dock.getByText("Bisherige Fassung", { exact: true });
  await old.waitFor();
  await dock.getByText(/Gesang wird isoliert · 47 %/).waitFor();
  await context.setOffline(true);
  await dock.getByText(/Gesang wird isoliert · 47 %/).waitFor({ state: "hidden" });
  assert.ok(await old.isVisible());
  assert.deepEqual(calls, [["respond-async", undefined]]);
  phase = "error";
  await context.setOffline(false);
  const retry = dock.getByRole("button", { name: /Text erneut prüfen/ });
  await retry.waitFor();
  assert.ok(await old.isVisible());
  assert.equal(await cachedText(), "Bisherige Fassung");
  assert.deepEqual(calls.at(-1), ["respond-async", "poll"]);
  const beforePoster = calls.length;
  await page.getByRole("button", { name: "Jetzt läuft öffnen" }).first().click();
  const poster = page.getByRole("dialog", { name: "Vollbildplayer" });
  const posterRetry = poster.getByRole("button", { name: "Text erneut prüfen", exact: true });
  await posterRetry.waitFor();
  assert.equal(calls.length, beforePoster, "the poster must share the failed job");
  await posterRetry.click({ trial: true });
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 568, height: 320 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const printed = await poster.locator('p[aria-label="Bisherige Fassung"]').boundingBox();
  assert.ok(printed && printed.height > 24, "a sideways phone must have space for the actual verse");
  const tabs = poster.getByRole("tablist", { name: "Playeransicht" });
  assert.ok(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "all four tabs must fit");
  await posterRetry.click({ trial: true });
  await page.setViewportSize(originalViewport);
  phase = "ready";
  await posterRetry.click();
  await posterRetry.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await poster.waitFor({ state: "hidden" });
  await dock.getByText("Neue Fassung", { exact: true }).waitFor();
  assert.equal(await old.count(), 0);
  assert.deepEqual(calls.at(-1), ["respond-async", "retry"]);
  await button.click();
  await button.click();
  await dock.getByText("Neue Fassung", { exact: true }).waitFor();
  assert.equal(calls.filter(([, action]) => action === "retry").length, 1);
  await page.evaluate(() => navigator.locks.request("sf-downloads", () => null));
  assert.equal(await cachedText(), "Neue Fassung");
  console.log("PASS downloaded lyrics only change once the new transcript is complete");
  console.log("PASS readable old lyrics, offline interruption, polling and one shared retry from the poster");
}

async function checkPageRecovery(page) {
  // Seed the same cache format an older client can leave on disk. A route
  // retry must forget the malformed document without resetting the player.
  await page.addInitScript(() => {
    const queryKey = ["genre", "1", "chart"];
    const timestamp = Date.now();
    const cache = {
      timestamp, buster: "loggerhythm-ui-v3", clientState: {
        mutations: [], queries: [{
          queryKey, queryHash: JSON.stringify(queryKey),
          state: { data: { tracks: { invalid: true } }, dataUpdatedAt: timestamp, dataUpdateCount: 1,
            status: "success", fetchStatus: "idle", error: null, isInvalidated: false },
        }],
      },
    };
    if (!sessionStorage.getItem("recovery-seeded")) {
      sessionStorage.setItem("recovery-seeded", "1");
      localStorage.setItem("loggerhythm:query-cache", JSON.stringify(cache));
    }
  });
  let calls = 0;
  await page.route("**/api/genres/1/profile", (r) => r.fulfill({ json: { id: "1", name: "Testgenre", picture: "" } }));
  await page.route("**/api/genres/1/chart", (r) => {
    calls++;
    return r.fulfill({ json: { tracks: [track], albums: [], artists: [] } });
  });
  await page.goto(new URL("/genre/1", url).href, { waitUntil: "domcontentloaded" });
  await page.getByText("Diese Seite konnte nicht angezeigt werden").waitFor();
  await page.locator('[data-queue-index="1"]').waitFor();
  assert.equal(calls, 0);
  await page.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
  await page.locator("main").getByText(track.title, { exact: true }).first().waitFor();
  assert.equal(calls, 1);
  assert.ok(await page.locator('[data-queue-index="1"]').isVisible());
  await page.evaluate(() => localStorage.setItem("loggerhythm:query-cache", "{broken"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Seite neu laden" }).click();
  await page.locator("main").getByText(track.title, { exact: true }).first().waitFor();
  assert.ok(await page.locator('[data-queue-index="1"]').isVisible());
  console.log("PASS page retry replaces a bad chart, root cache recovery preserves the queue");
}

async function checkCatalogCooldown(page) {
  const calls = [];
  let ready = false;
  await page.route("**/api/genres/2/*", (route) => {
    const section = new URL(route.request().url()).pathname.split("/").at(-1);
    calls.push(section);
    if (!ready) {
      return route.fulfill({ status: 429, headers: { "Retry-After": "3" }, json: { detail: diagnostic } });
    }
    return route.fulfill({ json: section === "profile"
      ? { id: "2", name: "Livemusik", picture: "" }
      : { tracks: [track], albums: [], artists: [] } });
  });
  await page.goto(new URL("/genre/2", url).href, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Genre gerade nicht verfügbar", level: 1 }).waitFor();
  const retry = page.locator("main").getByRole("button", { name: /Erneut versuchen/ });
  await retry.filter({ hasText: /\d+ s/ }).waitFor();
  assert.ok(await retry.isDisabled());
  assert.doesNotMatch(await page.locator("main").innerText(), /HTTPSConnectionPool|Read timed out/);
  assert.deepEqual([...calls].sort(), ["chart", "profile"]);
  ready = true;
  // Wait for the server deadline even if the request handler is ready earlier.
  await retry.filter({ hasText: /^Erneut versuchen$/ }).waitFor();
  await retry.click();
  await page.getByRole("heading", { name: "Livemusik", level: 1 }).waitFor();
  await page.locator("main").getByText(track.title, { exact: true }).first().waitFor();
  assert.deepEqual(calls.sort(), ["chart", "chart", "profile", "profile"]);
  console.log("PASS catalog failure has one heading and a shared retry countdown");
}

function silentWave(seconds) {
  const rate = 8000;
  const bytes = 2 * rate * seconds;
  const buffer = Buffer.alloc(44 + bytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + bytes, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(bytes, 40);
  return buffer;
}
