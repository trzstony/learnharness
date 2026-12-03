import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/**
 * The local manim runtime for the animator sub-agent: renders a scene file
 * with manim Community Edition in a Python interpreter on this machine and
 * samples frames from the result for the agent to look at.
 *
 * Interpreter: LH_MANIM_PYTHON (a venv's python, typically), else python3
 * (python on Windows). The interpreter must import manim; frames are read
 * with PyAV and Pillow, which manim already depends on.
 *
 * TRUST: the scene source is model-written Python and runs unsandboxed
 * with the server user's permissions — the same trust as any other local
 * program the app starts. Each run gets a fresh temp working directory, a
 * minimal environment (no API keys or other app secrets are inherited), and
 * a wall-clock limit; an abort kills the process.
 */

export interface ManimAvailability {
	ok: boolean;
	/** Why the runtime cannot be used (ok false). */
	reason?: string;
	version?: string;
	/** Whether a LaTeX install is on PATH (Tex/MathTex need it). */
	latex?: boolean;
}

export type RenderQuality = "preview" | "final";

export type RenderOutcome =
	| { ok: true; videoPath: string }
	| { ok: false; error: string };

export interface SampledFrames {
	durationSec: number;
	frames: { atSec: number; data: string; mimeType: "image/png" }[];
}

export interface ManimRuntime {
	availability(): Promise<ManimAvailability>;
	/** The last known availability without waiting (null before the first
	 *  probe finishes); starts a fresh probe in the background when stale. */
	knownAvailability(): ManimAvailability | null;
	render(source: string, opts: { workDir: string; quality: RenderQuality; signal?: AbortSignal }): Promise<RenderOutcome>;
	sampleFrames(videoPath: string, opts: { workDir: string; count: number; signal?: AbortSignal }): Promise<SampledFrames>;
}

/** The scene class every animation must define. */
export const SCENE_CLASS = "LessonScene";

const QUALITY_FLAG: Record<RenderQuality, string> = { preview: "l", final: "m" };
const RENDER_TIMEOUT_MS: Record<RenderQuality, number> = { preview: 180_000, final: 420_000 };
const PROBE_TIMEOUT_MS = 30_000;
const FRAMES_TIMEOUT_MS = 60_000;
const AVAILABILITY_TTL_MS = 60_000;

function pythonExecutable(): string {
	const configured = process.env.LH_MANIM_PYTHON?.trim();
	if (configured) return configured;
	return process.platform === "win32" ? "python" : "python3";
}

/** Common install locations a GUI-launched app's PATH often lacks (Homebrew,
 *  MacTeX, TeX Live). Appended, never prepended. */
const EXTRA_PATH_DIRS =
	process.platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin", "/Library/TeX/texbin", "/usr/texbin"];

/** The child's environment: enough to find Python, LaTeX and fonts; nothing else. */
export function manimEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const keep = ["HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP", "SystemRoot", "WINDIR", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "VIRTUAL_ENV", "CONDA_PREFIX", "FONTCONFIG_PATH"];
	const env: Record<string, string | undefined> = {};
	for (const key of keep) if (base[key] !== undefined) env[key] = base[key];
	const sep = process.platform === "win32" ? ";" : ":";
	const parts = (base.PATH ?? base.Path ?? "").split(sep).filter(Boolean);
	for (const dir of EXTRA_PATH_DIRS) if (!parts.includes(dir)) parts.push(dir);
	env.PATH = parts.join(sep);
	env.PYTHONUNBUFFERED = "1";
	env.PYTHONDONTWRITEBYTECODE = "1";
	return env as NodeJS.ProcessEnv;
}

interface RunResult {
	code: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

/** Spawn and collect, with a timeout and abort; output is capped. */
function run(args: string[], opts: { cwd?: string; timeoutMs: number; signal?: AbortSignal }): Promise<RunResult> {
	return new Promise((resolve, reject) => {
		if (opts.signal?.aborted) {
			reject(opts.signal.reason ?? new Error("aborted"));
			return;
		}
		const child = spawn(pythonExecutable(), args, { cwd: opts.cwd, env: manimEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		const cap = 200_000;
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		child.stdout.on("data", (chunk: Buffer) => {
			if (stdout.length < cap) stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
			if (stderr.length > cap) stderr = stderr.slice(-cap);
		});
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, opts.timeoutMs);
		const onAbort = () => child.kill("SIGKILL");
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		child.on("error", (err) => {
			clearTimeout(timer);
			opts.signal?.removeEventListener("abort", onAbort);
			reject(err);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			opts.signal?.removeEventListener("abort", onAbort);
			if (opts.signal?.aborted) {
				reject(opts.signal.reason ?? new Error("aborted"));
				return;
			}
			resolve({ code, stdout, stderr, timedOut });
		});
	});
}

/** The useful tail of a failed render: the traceback when there is one. */
export function renderErrorTail(stderr: string, stdout = ""): string {
	const text = `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
	const traceback = text.lastIndexOf("Traceback (most recent call last)");
	const tail = traceback >= 0 ? text.slice(traceback) : text;
	const lines = tail.trim().split("\n");
	return lines.slice(-60).join("\n").slice(-6000) || "(no output)";
}

const PROBE_SCRIPT = `
import json, shutil
import manim, av, PIL
print(json.dumps({"version": manim.__version__, "latex": shutil.which("latex") is not None}))
`;

const FRAMES_SCRIPT = `
import sys, json, av
path, count, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
container = av.open(path)
stream = container.streams.video[0]
duration = 0.0
if stream.duration is not None and stream.time_base is not None:
    duration = float(stream.duration * stream.time_base)
elif container.duration is not None:
    duration = container.duration / 1_000_000
targets = [duration * (i + 0.5) / count for i in range(count)] if duration > 0 else [0.0]
saved = []
last = None
index = 0
for frame in container.decode(stream):
    last = frame
    t = float(frame.time or 0.0)
    while index < len(targets) and t >= targets[index]:
        name = f"{out}/frame_{index:02d}.png"
        frame.to_image().save(name)
        saved.append({"atSec": round(t, 2), "file": name})
        index += 1
    if index >= len(targets):
        break
if last is not None and index < len(targets):
    name = f"{out}/frame_{index:02d}.png"
    last.to_image().save(name)
    saved.append({"atSec": round(float(last.time or 0.0), 2), "file": name})
print(json.dumps({"duration": duration, "frames": saved}))
`;

async function findVideo(dir: string, name: string): Promise<string | null> {
	let entries: import("node:fs").Dirent[];
	try {
		entries = await fs.readdir(dir, { withFileTypes: true });
	} catch {
		return null;
	}
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isFile() && entry.name === name) return full;
		if (entry.isDirectory() && entry.name !== "partial_movie_files") {
			const found = await findVideo(full, name);
			if (found) return found;
		}
	}
	return null;
}

export function createManimRuntime(): ManimRuntime {
	let cached: { at: number; value: ManimAvailability } | null = null;

	let probing: Promise<ManimAvailability> | null = null;
	function availability(): Promise<ManimAvailability> {
		if (cached && Date.now() - cached.at < AVAILABILITY_TTL_MS) return Promise.resolve(cached.value);
		probing ??= probe().finally(() => {
			probing = null;
		});
		return probing;
	}

	async function probe(): Promise<ManimAvailability> {
		let value: ManimAvailability;
		try {
			const result = await run(["-c", PROBE_SCRIPT], { timeoutMs: PROBE_TIMEOUT_MS });
			if (result.code === 0) {
				const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as { version?: string; latex?: boolean };
				value = { ok: true, version: parsed.version, latex: parsed.latex === true };
			} else {
				value = {
					ok: false,
					reason: `manim is not importable by ${pythonExecutable()} (install manim Community Edition, or point LH_MANIM_PYTHON at a Python that has it): ${renderErrorTail(result.stderr).split("\n").at(-1)}`,
				};
			}
		} catch (err) {
			value = { ok: false, reason: `could not start ${pythonExecutable()}: ${err instanceof Error ? err.message : String(err)}` };
		}
		cached = { at: Date.now(), value };
		return value;
	}

	function knownAvailability(): ManimAvailability | null {
		if (!cached || Date.now() - cached.at >= AVAILABILITY_TTL_MS) void availability().catch(() => undefined);
		return cached?.value ?? null;
	}

	async function render(source: string, opts: { workDir: string; quality: RenderQuality; signal?: AbortSignal }): Promise<RenderOutcome> {
		const runDir = path.join(opts.workDir, `${opts.quality}-${Date.now()}`);
		await fs.mkdir(runDir, { recursive: true });
		await fs.writeFile(path.join(runDir, "scene.py"), source, "utf8");
		const result = await run(
			[
				"-m", "manim", "render",
				"-q", QUALITY_FLAG[opts.quality],
				"--disable_caching",
				"--progress_bar", "none",
				"--media_dir", "media",
				"-o", "lesson",
				"scene.py", SCENE_CLASS,
			],
			{ cwd: runDir, timeoutMs: RENDER_TIMEOUT_MS[opts.quality], signal: opts.signal },
		);
		if (result.timedOut) return { ok: false, error: `Render timed out after ${RENDER_TIMEOUT_MS[opts.quality] / 1000}s — shorten the animation or simplify it.` };
		if (result.code !== 0) return { ok: false, error: renderErrorTail(result.stderr, result.stdout) };
		const videoPath = await findVideo(path.join(runDir, "media"), "lesson.mp4");
		if (!videoPath) return { ok: false, error: `manim exited cleanly but produced no lesson.mp4. Output:\n${renderErrorTail(result.stderr, result.stdout)}` };
		return { ok: true, videoPath };
	}

	async function sampleFrames(videoPath: string, opts: { workDir: string; count: number; signal?: AbortSignal }): Promise<SampledFrames> {
		const outDir = await fs.mkdtemp(path.join(opts.workDir, "frames-"));
		const result = await run(["-c", FRAMES_SCRIPT, videoPath, String(opts.count), outDir], { timeoutMs: FRAMES_TIMEOUT_MS, signal: opts.signal });
		if (result.code !== 0) throw new Error(`frame sampling failed: ${renderErrorTail(result.stderr)}`);
		const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as { duration?: number; frames?: { atSec: number; file: string }[] };
		const frames: SampledFrames["frames"] = [];
		for (const frame of parsed.frames ?? []) {
			const bytes = await fs.readFile(frame.file);
			frames.push({ atSec: frame.atSec, data: bytes.toString("base64"), mimeType: "image/png" });
		}
		return { durationSec: typeof parsed.duration === "number" ? parsed.duration : 0, frames };
	}

	return { availability, knownAvailability, render, sampleFrames };
}

let shared: ManimRuntime | null = null;
/** The process-wide runtime (availability is cached across jobs). */
export function getManimRuntime(): ManimRuntime {
	shared ??= createManimRuntime();
	return shared;
}
