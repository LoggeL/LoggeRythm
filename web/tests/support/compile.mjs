import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const webRoot = new URL("../../", import.meta.url);

export const moduleUrl = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

/** Pure one-function modules used all over the interface: real everywhere, never worth a stub. */
const REAL_MODULES = { "@/lib/userMessage": "src/lib/userMessage.ts" };

/**
 * Compiles a real source file (path relative to web/) into an importable
 * module. Every import must be listed in `stubs`, so a test names exactly
 * which collaborators are real and which are replaced.
 */
export async function compileSource(path, givenStubs, label = "route") {
  const stubs = { ...givenStubs };
  if (path === "src/components/ui/QueryError.tsx") {
    stubs.react = import.meta.resolve("react");
    stubs["@/lib/rateLimit"] = new URL("src/lib/rateLimit.ts", webRoot).href;
  }
  for (const [name, file] of Object.entries(REAL_MODULES)) if (file !== path) stubs[name] ??= await compileSource(file, {}, label);
  const source = await readFile(new URL(path, webRoot), "utf8");
  const compiled = ts
    .transpileModule(source, {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    .outputText.replace(/from (["'])([^"']+)\1/g, (_match, _quote, name) => {
      assert.ok(stubs[name], `Unmocked ${label} import: ${name} (in ${path})`);
      return `from ${JSON.stringify(stubs[name])}`;
    });
  return moduleUrl(compiled);
}

/** Compiles several real files in order and registers each under its import name. */
export async function compileInto(stubs, entries, label = "route") {
  for (const [name, path] of entries) stubs[name] = await compileSource(path, stubs, label);
}
