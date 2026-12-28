import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { transformFile } from "@swc/core";
import { describe, expect, it } from "vitest";

function collectTsFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...collectTsFiles(fullPath));
		} else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
			results.push(fullPath);
		}
	}
	return results;
}

describe("SWC ESM compiled output", () => {
	it(
		"loads the compiled AppModule graph in Node ESM without missing type-export errors",
		async () => {
			const repoRoot = process.cwd();
			const srcDir = path.join(repoRoot, "src");
			const swcrcPath = path.join(repoRoot, ".swcrc");
			const swcrc = JSON.parse(fs.readFileSync(swcrcPath, "utf8"));
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "plusfit-swc-esm-"));
			const outDir = path.join(tmpDir, "dist");
			const nodeModulesLink = path.join(tmpDir, "node_modules");

			try {
				fs.writeFileSync(
					path.join(tmpDir, "package.json"),
					JSON.stringify({ type: "module" }),
					"utf8",
				);
				fs.symlinkSync(
					path.join(repoRoot, "node_modules"),
					nodeModulesLink,
					"junction",
				);

				const resolvedBaseUrl = path.resolve(
					repoRoot,
					swcrc.jsc?.baseUrl ?? ".",
				);

				const tsFiles = collectTsFiles(srcDir);
				await Promise.all(
					tsFiles.map(async (filePath) => {
						const { code } = await transformFile(filePath, {
							...swcrc,
							jsc: {
								...swcrc.jsc,
								baseUrl: resolvedBaseUrl,
							},
							swcrc: false,
							cwd: repoRoot,
							sourceMaps: false,
						});
						const relative = path.relative(srcDir, filePath).replace(/\.ts$/, ".js");
						const targetPath = path.join(outDir, relative);
						fs.mkdirSync(path.dirname(targetPath), { recursive: true });
						fs.writeFileSync(targetPath, code, "utf8");
					}),
				);

				const entryUrl = pathToFileURL(
					path.join(outDir, "app", "app.module.js"),
				).href;

				const stdout = execFileSync(
					process.execPath,
					[
						"--input-type=module",
						"-e",
						"const mod = await import(process.env.SWC_ESM_ENTRY); if (!mod.AppModule) { throw new Error('AppModule missing'); } console.log('SWC_ESM_OK');",
					],
					{
						cwd: tmpDir,
						env: { ...process.env, SWC_ESM_ENTRY: entryUrl },
						encoding: "utf8",
						stdio: ["ignore", "pipe", "pipe"],
					},
				);

				expect(stdout.trim()).toBe("SWC_ESM_OK");
			} finally {
				try {
					if (fs.existsSync(nodeModulesLink)) {
						fs.unlinkSync(nodeModulesLink);
					}
				} catch {
					// Best-effort junction cleanup before removing temp directory
				}
				fs.rmSync(tmpDir, { recursive: true, force: true });
			}
		},
		30_000,
	);
});
