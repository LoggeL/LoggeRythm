// Visual smoke test of „Dein Hörjahr“ (/wrapped) against the production build.
//
//   npm run build && node scripts/hoerjahr-smoke.mjs <out-dir>
//
// Starts `server.mjs` on a free local port, opens headless Chromium (muted — the
// exhibition never plays audio, and neither does this script), answers every
// `/api/**` request from the committed fixture (`tests/fixtures/wrapped-exhibition.json`)
// and generated cover PNGs, then:
//   - screenshots the overview, every story station with `?freeze=1`, the live
//     (animated) Vernissage, the Rundgang + a zoomed poster and the Druckstudio;
//   - exports one poster per format and checks the PNG pixel size;
//   - fails on any console error, page error or unmocked API request.
//
// Fail-loud policy (repo CLAUDE.md): every step throws with a specific message.

import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.argv[2];
if (!OUT) throw new Error("Usage: node scripts/hoerjahr-smoke.mjs <out-dir>");

const FIXTURE = JSON.parse(await readFile(join(WEB, "tests/fixtures/wrapped-exhibition.json"), "utf8"));
const FORMAT_SIZE = { story: [1080, 1920], quadrat: [1080, 1080], hochformat: [1080, 1350], a4: [2480, 3508] };
const USER = { id: 7, email: "smoke@example.test", display_name: FIXTURE.user.display_name, is_admin: false, is_approved: true, avatar_url: null };

// ------------------------------------------------------------------ PNGs --

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** A 96×96 two-tone cover whose colours are derived from the URL. */
function coverPng(url) {
  let h = 2166136261;
  for (const ch of url) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const hue = (h % 360) / 360;
  const hsl = (hh, s, l) => {
    const f = (n) => {
      const k = (n + hh * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
  };
  const c1 = hsl(hue, 0.65, 0.45);
  const c2 = hsl((hue + 0.12) % 1, 0.55, 0.7);
  const size = 96;
  const raw = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 3)] = 0;
    for (let x = 0; x < size; x++) {
      const c = x + y < size * 1.1 ? c1 : c2;
      const o = y * (1 + size * 3) + 1 + x * 3;
      raw[o] = c[0];
      raw[o + 1] = c[1];
      raw[o + 2] = c[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngSize(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("Export ist kein PNG.");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

// ---------------------------------------------------------------- server --

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(port) {
  const child = spawn(process.execPath, ["server.mjs", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: WEB,
    env: { ...process.env, NODE_ENV: "production", API_PORT: "9" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server.mjs beendet (${child.exitCode}):\n${log}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/wrapped`);
      if (res.ok) return child;
    } catch {
      // not listening yet — keep polling until the deadline
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  child.kill();
  throw new Error(`server.mjs antwortet nicht auf Port ${port}:\n${log}`);
}

// ---------------------------------------------------------------- browser --

/** Empty-account answers for the app shell around /wrapped. */
const SHELL = {
  "/api/playlists": [],
  "/api/playlist-folders": [],
  "/api/resolve/jobs": [],
  "/api/party/active": null,
  "/api/cached-tracks": { ids: [] },
  "/api/inbox/unread-count": { unread_count: 0 },
  "/api/me/settings": {
    crossfade_enabled: false,
    crossfade_duration_sec: 0,
    share_listening_activity: false,
    privacy: { share_listening_activity: false, diagnostics_transitions: false, diagnostics_audio_performance: false, diagnostics_include_tracks: false },
    private_session_until: null,
  },
};

const problems = [];
const unmocked = new Set();

async function mockApi(context) {
  // Connect (remote control) socket: accept and stay silent.
  await context.routeWebSocket("**/api/connect/ws", () => {});
  await context.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/me") return json(USER);
    if (path === "/api/me/stats/wrapped/years") return json({ years: [2026, 2025], current_year: 2026 });
    if (path === "/api/me/stats/wrapped/exhibition") {
      if (url.searchParams.get("year") !== "2026") return json({ detail: `Für ${url.searchParams.get("year")} gibt es noch keine Plays.` }, 409);
      if (!url.searchParams.get("tz")) throw new Error("Ausstellung ohne tz angefragt.");
      return json(FIXTURE);
    }
    if (path === "/api/me/stats/wrapped/artwork") {
      const target = url.searchParams.get("url");
      if (!target) throw new Error("Artwork ohne url angefragt.");
      return route.fulfill({ status: 200, contentType: "image/png", body: coverPng(target) });
    }
    // The app shell around the page (sidebar, player, notifications): empty account.
    if (route.request().method() === "GET" && path in SHELL) return json(SHELL[path]);
    unmocked.add(`${route.request().method()} ${path}`);
    return json({ detail: "smoke: nicht gemockt" }, 404);
  });
}

/** The one browser resource error the smoke provokes on purpose (the empty year's 409). */
let expected409 = 0;

function watch(page, label) {
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (expected409 > 0 && text.includes("status of 409") && msg.location().url.includes("/api/me/stats/wrapped/exhibition?year=2025")) {
      expected409 -= 1;
      return;
    }
    problems.push(`[${label}] console.error: ${text}`);
  });
  page.on("pageerror", (err) => problems.push(`[${label}] pageerror: ${err.message}`));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await mkdir(OUT, { recursive: true });
  const port = await freePort();
  const server = await startServer(port);
  const base = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({
    headless: true,
    // HOERJAHR_CHROMIUM: a Chromium binary to use instead of Playwright's bundled
    // revision (when the installed headless shell is a different build).
    executablePath: process.env.HOERJAHR_CHROMIUM || undefined,
    args: ["--mute-audio", "--autoplay-policy=user-gesture-required", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const shots = [];
  const shot = async (target, name) => {
    const file = join(OUT, `${name}.png`);
    await target.screenshot({ path: file });
    shots.push(file);
  };

  try {
    // ------------------------------------------------ desktop: overview --
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: "dark", acceptDownloads: true, timezoneId: "Europe/Berlin" });
    await mockApi(context);
    const page = await context.newPage();
    watch(page, "desktop");
    page.setDefaultTimeout(30_000);

    await page.goto(`${base}/wrapped`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Dein Hörjahr 2026" }).waitFor();
    await page.locator('img[alt="Dein Hörjahr 2026 auf einen Blick."]').waitFor();
    await wait(400);
    await shot(page, "00-uebersicht");

    // ------------------------------------------- story, frozen (p = 1) --
    await page.goto(`${base}/wrapped?mode=story&freeze=1`, { waitUntil: "networkidle" });
    const stage = page.getByRole("dialog", { name: /Ausstellung/ });
    await stage.waitFor();
    const live = stage.locator("[aria-live=polite]");
    let station = 0;
    const seen = [];
    for (;;) {
      await wait(450);
      const alt = (await live.textContent())?.trim() ?? "";
      if (!alt) throw new Error(`Station ${station}: kein Alt-Text im aria-live-Bereich.`);
      seen.push(alt);
      const slug = alt.split(":")[0].replace(/[^A-Za-zÄÖÜäöüß0-9]+/g, "-").replace(/-+$/, "");
      await shot(page, `story-${String(station).padStart(2, "0")}-${slug}`);
      if (alt.startsWith("Bild 14")) break;
      if (station > 40) throw new Error("Rundgang endet nicht bei der Finissage.");
      const guess = page.getByRole("group", { name: "Was war dein meistgehörter Song?" });
      if (await guess.count()) {
        // The guess opens Die Fünf, before any rank is revealed.
        const fuenfBefore = seen.slice(0, -1).filter((a) => a.startsWith("Bild 11"));
        if (fuenfBefore.length) throw new Error(`Die Fünf zeigt Ränge vor dem Tipp: ${fuenfBefore.join(" | ")}`);
        // Guess the first candidate; the countdown #n…#2 starts after 600 ms.
        await guess.getByRole("button", { name: /^Kandidat A/ }).click();
        await wait(900);
      } else {
        await page.keyboard.press("ArrowRight");
      }
      station += 1;
    }
    if (!seen.some((a) => a.startsWith("Bild 12"))) throw new Error("Ohrwurm wurde nicht gezeigt.");
    // Die Fünf: the guess first, then the countdown down to #2; #1 is the Ohrwurm's reveal.
    const fuenf = seen.filter((a) => a.startsWith("Bild 11"));
    if (!fuenf.length || !fuenf[0].includes("Was war dein meistgehörter Song?")) {
      throw new Error(`Die Fünf beginnt nicht mit dem Tipp: ${fuenf[0] ?? "(keine Station)"}`);
    }
    const ranks = fuenf.slice(1).map((a) => {
      const m = a.match(/: PLATZ (\d) /);
      if (!m) throw new Error(`Die-Fünf-Station ohne Rang: ${a}`);
      return Number(m[1]);
    });
    const expected = Array.from({ length: ranks.length }, (_, i) => ranks.length + 1 - i);
    if (ranks.join() !== expected.join() || ranks.at(-1) !== 2) {
      throw new Error(`Die-Fünf-Countdown ${ranks.join(",")} statt ${expected.join(",")} (bis #2).`);
    }
    // 14 pictures, no hall interstitials, never a retired picture.
    const numbers = [...new Set(seen.map((a) => Number(/^Bild (\d+),/.exec(a)?.[1] ?? NaN)))];
    if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > 14)) throw new Error(`Station ohne Bildnummer 01–14: ${seen.join(" | ")}`);
    if (seen.some((a) => /Sternbild|Tempo-Relief|^Saal/.test(a))) throw new Error(`Rundgang zeigt Säle oder ausgemusterte Bilder: ${seen.join(" | ")}`);
    for (const label of ["Druckstudio öffnen", "Übersicht teilen", "Noch einmal ansehen", "Alle Bilder"]) {
      await stage.getByRole("button", { name: label, exact: true }).waitFor();
    }
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });

    // ------------------------------------- story, live (animated) frames --
    await page.goto(`${base}/wrapped?mode=story`, { waitUntil: "networkidle" });
    await page.getByRole("dialog", { name: /Ausstellung/ }).waitFor();
    await wait(4200);
    await shot(page, "live-01-vernissage-zeichnet");
    await wait(2600);
    await shot(page, "live-01-vernissage-fertig");
    const particleNote = await page.getByText("Partikelfeld nicht verfügbar").count();
    if (particleNote) problems.push("Partikelfeld meldet: WebGL2 nicht verfügbar (headless).");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await wait(900);
    await shot(page, "live-03-uebergang-pigment");
    await wait(4200);
    await shot(page, "live-03-pigment");
    // Interaction: click a pigment field (top-left part of the art box).
    const box = await page.locator(".touch-none").first().boundingBox();
    if (!box) throw new Error("Bühne nicht gefunden.");
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.3);
    await wait(300);
    await shot(page, "live-03-pigment-feld");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // ------------------------------------------------------- Rundgang --
    await page.goto(`${base}/wrapped?mode=rundgang`, { waitUntil: "networkidle" });
    await page.getByRole("list", { name: "Bilder" }).waitFor();
    await page.locator('[role=listitem] img').nth(10).waitFor();
    await wait(600);
    await shot(page, "rundgang");
    await page.getByRole("button", { name: /Bild 05, Jahresuhr/ }).click();
    await page.getByRole("button", { name: "Hier einsteigen" }).waitFor();
    await wait(1100);
    await shot(page, "rundgang-zoom");
    await page.keyboard.press("Escape");
    await wait(700);

    // ---------------------------------------------- Druckstudio + export --
    await page.goto(`${base}/wrapped?mode=studio`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "PNG herunterladen" }).waitFor();
    await wait(800);
    await shot(page, "studio-finissage");
    const exportsChecked = [];
    for (const [format, label] of [["story", "Story"], ["quadrat", "Quadrat"], ["hochformat", "Hochformat"], ["a4", "Druck A4"]]) {
      await page.getByRole("radio", { name: label, exact: true }).click();
      await wait(300);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "PNG herunterladen" }).click(),
      ]);
      const file = join(OUT, `export-${download.suggestedFilename()}`);
      await download.saveAs(file);
      const [w, h] = pngSize(await readFile(file));
      const [ew, eh] = FORMAT_SIZE[format];
      if (w !== ew || h !== eh) throw new Error(`Export ${format}: ${w}×${h} statt ${ew}×${eh}.`);
      if (!download.suggestedFilename().startsWith(`loggerythm-2026-14-finissage-${format}`)) {
        throw new Error(`Export ${format}: unerwarteter Dateiname ${download.suggestedFilename()}.`);
      }
      exportsChecked.push(`${download.suggestedFilename()} ${w}×${h}`);
      shots.push(file);
    }
    // Another exhibit, the Tag wall, abstract.
    await page.getByRole("radio", { name: /Ohrwurm/ }).click();
    await page.getByRole("radio", { name: "Tag" }).click();
    await page.getByRole("switch", { name: /Abstrakt/ }).click();
    await page.getByRole("radio", { name: "Hochformat", exact: true }).click();
    await wait(700);
    await shot(page, "studio-ohrwurm-tag-abstrakt");

    // ------------------------------------------------------ year 2025: 409 --
    expected409 = 1;
    await page.goto(`${base}/wrapped?year=2025`, { waitUntil: "networkidle" });
    await page.getByText("Für 2025 gibt es noch keine Plays.").waitFor();
    await shot(page, "jahr-2025-leer");
    if (expected409 !== 0) problems.push("Jahr 2025: die erwartete 409-Antwort kam nicht im Browser an.");
    await context.close();

    // ------------------------------------------------------------ phone --
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark", timezoneId: "Europe/Berlin" });
    await mockApi(phone);
    const mobile = await phone.newPage();
    watch(mobile, "phone");
    await mobile.goto(`${base}/wrapped?mode=story&freeze=1&exponat=jahresuhr`, { waitUntil: "networkidle" });
    await mobile.getByRole("dialog", { name: /Ausstellung/ }).waitFor();
    await wait(600);
    await shot(mobile, "phone-story-jahresuhr");
    await mobile.goto(`${base}/wrapped?mode=rundgang`, { waitUntil: "networkidle" });
    await mobile.locator('[role=listitem] img').first().waitFor();
    await wait(500);
    await shot(mobile, "phone-rundgang");
    await phone.close();

    await writeFile(join(OUT, "report.json"), JSON.stringify({ shots, exportsChecked, stations: seen, unmocked: [...unmocked], problems }, null, 2));
    console.log(JSON.stringify({ shots: shots.length, exportsChecked, stations: seen.length, unmocked: [...unmocked], problems }, null, 2));
    if (problems.length) throw new Error(`Hörjahr-Smoke: ${problems.length} Problem(e):\n${problems.join("\n")}`);
  } finally {
    if (unmocked.size) console.error(`Nicht gemockte API-Aufrufe: ${[...unmocked].join(", ")}`);
    if (problems.length) console.error(problems.join("\n"));
    await browser.close();
    server.kill();
  }
}

await main();
