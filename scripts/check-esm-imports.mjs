/**
 * Loads every compiled file under Node's ESM loader, as `node dist/main.js`
 * does, without bootstrapping the app (no database or network). `main.js` is
 * the only file skipped, because importing it starts the server; the files it
 * imports outside the AppModule graph (filters, interceptors) are covered.
 *
 * Neither tsc nor the unit tests report these link-time failures:
 * - SWC keeps a value import for an interface used as the type of a decorated
 *   constructor parameter (decorator metadata), which fails with "does not
 *   provide an export named X". Fix it with `import type`.
 * - A deep import of a package without an `exports` map needs its extension.
 *
 * Usage: node scripts/check-esm-imports.mjs [distDir]  (default: dist)
 */
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const distDir = resolve(process.argv[2] ?? "dist");
const main = join(distDir, "main.js");

if (!existsSync(main)) {
  console.error(`ESM import check failed: ${main} not found, build first`);
  process.exit(1);
}

const files = readdirSync(distDir, { recursive: true })
  .map((file) => join(distDir, file))
  .filter((file) => file.endsWith(".js") && !file.endsWith(".spec.js") && file !== main);

let failures = 0;
for (const file of files) {
  try {
    await import(pathToFileURL(file).href);
  } catch (error) {
    failures += 1;
    console.error(`ESM import check failed for ${file}`);
    console.error(error instanceof Error ? error.message : error);
  }
}

if (failures > 0) process.exit(1);
console.log(`ESM import check passed: ${files.length} files`);
