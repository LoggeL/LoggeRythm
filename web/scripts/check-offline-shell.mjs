// Runs after `next build`. The service worker finds the files that load on
// demand by reading the scripts, which depends on how the bundler writes them.
// If that ever changes, the build must stop here instead of shipping an
// offline mode without player and dialogs.
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const web = new URL("../", import.meta.url);
const files = new Map();
const sandbox = {
  URL, Response, Request, console, AggregateError,
  self: { location: { origin: "http://localhost" }, addEventListener() {} },
  caches: {
    async open(name) {
      const key = (request) => `${name} ${request.url ?? request}`;
      return {
        match: async (request) => files.get(key(request))?.clone(),
        put: async (request, response) => void files.set(key(request), response.clone()),
        keys: async () => [...files.keys()].filter((entry) => entry.startsWith(`${name} `)).map((entry) => ({ url: entry.slice(name.length + 1) })),
      };
    },
  },
  async fetch({ url }) {
    const { pathname } = new URL(url);
    const file = {
      "/": ".next/server/app/index.html",
      "/Logo.svg": "public/Logo.svg",
      "/icon.png": "src/app/icon.png",
      "/favicon.ico": "src/app/favicon.ico",
    }[pathname] ?? pathname.replace("/_next/", ".next/");
    const type = { html: "text/html", svg: "image/svg+xml", ico: "image/x-icon", png: "image/png", js: "text/javascript", css: "text/css", woff2: "font/woff2" }[file.split(".").pop()];
    return new Response(await readFile(new URL(file, web)), { headers: { "content-type": type } });
  },
};
vm.runInNewContext(await readFile(new URL("public/sw.js", web), "utf8"), sandbox, { filename: "public/sw.js" });
await sandbox.prepareOfflineShell();

const html = await readFile(new URL(".next/server/app/index.html", web), "utf8");
const stored = [...files.keys()].map((entry) => entry.split("/").pop()).filter((name) => name.endsWith(".js"));
const lazy = stored.filter((name) => !html.includes(name));
// Read from the source, so a new part is expected here without further ado.
const parts = (await readFile(new URL("src/components/shell/parts.ts", web), "utf8")).match(/\bimport\("/g)?.length ?? 0;
if (parts === 0 || lazy.length < parts) {
  throw new Error(`Offline start: public/sw.js finds ${lazy.length} on-demand scripts, src/components/shell/parts.ts declares ${parts}. Has the bundler changed how it names chunks?`);
}
console.log(`Offline start: ${stored.length} scripts, ${lazy.length} of them on demand.`);
