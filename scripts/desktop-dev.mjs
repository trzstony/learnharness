import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import concurrently from "concurrently";
import electron from "electron";

async function main() {
	const bin = mkdtempSync(join(tmpdir(), "learnharness-node-"));
	try {
		// npm scripts and their children resolve "node" through PATH. Keep the
		// server and plugin builds on the same runtime as packaged LearnHarness.
		if (process.platform === "win32") {
			writeFileSync(join(bin, "node.cmd"), '@"%LH_DESKTOP_DEV_NODE%" %*\r\n');
		} else {
			symlinkSync(electron, join(bin, "node"));
		}
		const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === "path") ?? "PATH";
		const { result } = concurrently([
			{
				command: "npm run dev",
				env: {
					[pathKey]: [bin, process.env[pathKey]].filter(Boolean).join(delimiter),
					ELECTRON_RUN_AS_NODE: "1",
					LH_DESKTOP_DEV_NODE: electron,
				},
			},
			{ command: "electron .", env: { LH_DEV_URL: "http://localhost:3000", ELECTRON_RUN_AS_NODE: "" } },
		], { killOthersOn: ["success", "failure"] });
		await result.catch(() => { process.exitCode = 1; });
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
}

main().catch(error => { console.error(error); process.exitCode = 1; });
