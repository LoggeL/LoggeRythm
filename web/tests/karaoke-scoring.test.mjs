import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();

await import("../src/lib/karaoke/__tests__/scoring.test.ts");
resolver.deregister();
