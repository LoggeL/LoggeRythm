import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

const src = new URL("../../src/", import.meta.url);

/**
 * Lets a test import real files from web/src: "@/…" and imports without an
 * extension lead to the .ts file or the folder's index.ts, as in the app.
 * Call `deregister()` on the result once the imports are done.
 */
export function resolveSourceImports() {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const alias = specifier.startsWith("@/");
      const relative = /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)
        && context.parentURL?.startsWith(src.href);
      if (!alias && !relative) return nextResolve(specifier, context);
      const base = alias ? new URL(specifier.slice(2), src) : new URL(specifier, context.parentURL);
      const target = [`${base.href}.ts`, `${base.href}/index.ts`].find((href) => existsSync(new URL(href)));
      if (target === undefined) {
        throw new Error(`No .ts source for ${specifier}, imported by ${context.parentURL}`);
      }
      return nextResolve(target, context);
    },
  });
}
