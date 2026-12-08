import { registerHooks } from "node:module";

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (!/\.(?:[cm]?js|ts|tsx|json)$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

await import("../src/lib/karaoke/__tests__/scoring.test.ts");
resolver.deregister();
