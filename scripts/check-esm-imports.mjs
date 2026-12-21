/**
 * Loads the compiled app module graph under Node's ESM loader, as `nest start`
 * does, without bootstrapping the app (no database or network).
 *
 * SWC keeps a value import for an interface used as the type of a decorated
 * constructor parameter (decorator metadata). Under ESM that import fails at
 * link time with "does not provide an export named X", which neither tsc nor
 * the unit tests report. Fix it with `import type`.
 *
 * Usage: node scripts/check-esm-imports.mjs [distDir]  (default: dist)
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const distDir = process.argv[2] ?? "dist";
const entry = resolve(distDir, "app", "app.module.js");

try {
  await import(pathToFileURL(entry).href);
  console.log(`ESM import check passed: ${entry}`);
} catch (error) {
  console.error(`ESM import check failed for ${entry}`);
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
