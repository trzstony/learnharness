import * as fs from "node:fs/promises";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import type { AnimateResult } from "../../core/contracts.ts";
import { healToolRecord } from "../tools/heal.ts";
import { getManimRuntime, SCENE_CLASS, type ManimRuntime, type SampledFrames } from "./manim-runtime.ts";

/**
 * The animator sub-agent (teaching stage, 2026-11-30): given a brief it
 * writes ONE manim Community Edition scene, renders a quick preview,
 * LOOKS at frames sampled across it, and iterates until the animation is
 * correct and readable — the visual-maker's "verify by looking" doctrine,
 * carried over to motion. Only then is the delivery video rendered.
 *
 * Failure semantics mirror the demo builder: { title, video: "", notes:
 * "FAILED: …" } — the card shows the note and the teacher falls back.
 */

export interface AnimatorInput {
	title: string;
	brief: string;
}

export interface AnimatorOptions {
	/** Test seam: scripted engine; production uses the animator role. */
	engine?: PiEngine;
	runtime?: ManimRuntime;
	/** Scratch directory for renders (created by the caller, removed by it). */
	workDir: string;
	/** Where the delivery video is written, and its file name as recorded. */
	output: { path: string; file: string };
	maxSteps?: number;
	onActivity?: (line: string) => void;
	abortSignal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
	chatId?: string;
}

const PREVIEW_FRAMES = 6;

function instructions(latex: boolean): string {
	return `You are an animator — a specialist sub-agent inside a learning application. You receive a brief for ONE
short teaching animation and deliver it as a manim Community Edition scene. You never see the lesson; the
brief is everything you know. The animation plays full-width on a pure black stage, one teaching step at a
time, in the style of 3Blue1Brown: clean, sparse, every motion meaningful.

Scene contract:
- One Python module: \`from manim import *\` plus the standard library (math, numpy is available through manim).
- Exactly one scene class named ${SCENE_CLASS}, subclassing Scene (or MovingCameraScene / ThreeDScene when the
  brief truly needs it). Everything happens in its construct().
- No file reads or writes, no network, no subprocesses, no external assets: draw everything with manim objects.
- Visual first: the lesson's text explains; the animation only shows. Draw meaning with shapes, position, motion and color — not with words. No titles, headers, legends, captions or full sentences on screen. Text is limited to short labels attached to the object they name (a symbol, a value, a few words at most) and the formulas the brief asks for. If the brief asks for explanatory text, draw the idea instead and say so in your notes.
- Black background (manim's default). Light strokes; at most two accent colors, used for meaning.
- ${latex ? "LaTeX is installed: MathTex / Tex are available for formulas." : "LaTeX is NOT installed: do not use MathTex, Tex or anything that needs LaTeX (e.g. axis labels via MathTex). Use Text, including unicode math (x², √, π, ∑, →) for formulas."}
- Short: 5–30 seconds total. Pace it for a learner: let each idea settle (self.wait) before the next.
- Keep every object inside the frame (x within ±7, y within ±4); nothing overlapping unintentionally.

THE ONE RULE THAT MATTERS MOST: verify by looking. render_scene renders a quick low-resolution preview and
returns ${PREVIEW_FRAMES} frames sampled evenly across it. Rendering without errors only proves the code ran.
Look at every frame:
- Is the mathematics right — every value, label, direction, proportion, sign?
- Is the text readable, nothing clipped at the frame edge, nothing piled on top of something else?
- Does the sequence actually show what the brief asks, in the order it asks?
- Could any text on screen be removed and the drawing still say the same thing? Then remove it.

Your tools:
- write_scene({ code }) — the complete module (overwrites the previous version).
- edit_scene({ old_text, new_text }) — exact-match replacement in the current module (old_text must occur once).
- render_scene({}) — render the preview; returns errors, or the duration and the sampled frames.

Workflow: plan the frame layout and the timeline → write_scene → render_scene → LOOK critically → fix and
re-render until correct. Never finish without having looked at a render of your FINAL code.

Your FINAL message: 1–3 sentences of notes for the teacher (what the animation shows, in what order, how long)
— NEVER the code. If you genuinely cannot make a correct animation of the brief, say so and why.`;
}

interface AnimatorState {
	code: string | null;
	/** The code of the last successful preview render. */
	renderedCode: string | null;
	durationSec: number | null;
}

const writeSceneInput = Type.Object({
	code: Type.String({ description: `The complete Python module defining class ${SCENE_CLASS}.` }),
});
const editSceneInput = Type.Object({
	old_text: Type.String({ description: "Exact text in the current module; must occur exactly once." }),
	new_text: Type.String({ description: "The replacement text." }),
});
const renderSceneInput = Type.Object({});

/** A cheap structural check before spending a render. */
export function sceneProblem(code: string): string | null {
	if (!code.trim()) return "empty module — write the full scene.";
	if (!new RegExp(`class\\s+${SCENE_CLASS}\\s*\\(`).test(code)) return `the module must define class ${SCENE_CLASS}(Scene).`;
	if (!/from\s+manim\s+import|import\s+manim/.test(code)) return "the module must import manim (from manim import *).";
	return null;
}

function framesResult(text: string, sampled: SampledFrames): ImageFileResult {
	const times = sampled.frames.map((f) => `${f.atSec}s`).join(", ");
	return {
		text: `${text} Duration ${sampled.durationSec.toFixed(1)}s. Frames follow, sampled at ${times || "(none)"}. LOOK at each one before you decide it is done.`,
		images: sampled.frames.map((f) => ({ data: f.data, mimeType: f.mimeType })),
		details: { durationSec: sampled.durationSec, frames: sampled.frames.length },
	};
}

export function createAnimatorTools(
	state: AnimatorState,
	runtime: ManimRuntime,
	opts: { workDir: string; signal?: AbortSignal; onActivity?: (line: string) => void },
): Record<string, AgentTool<any>> {
	return healToolRecord({
		write_scene: {
			name: "write_scene",
			label: "write_scene",
			description: `Write the complete manim module (overwrites any previous version). It must define class ${SCENE_CLASS}. Follow with render_scene.`,
			parameters: writeSceneInput,
			execute: serverExecute("write_scene", writeSceneInput, ({ code }) => {
				const problem = sceneProblem(code);
				if (problem) return `ERROR: ${problem}`;
				state.code = code;
				opts.onActivity?.(`write_scene: ${code.split("\n").length} lines`);
				return "Saved. Now call render_scene and look at the frames — never deliver unseen.";
			}),
		},
		edit_scene: {
			name: "edit_scene",
			label: "edit_scene",
			description: "Replace one exact-match passage in the current module. For larger changes, write_scene the whole module.",
			parameters: editSceneInput,
			execute: serverExecute("edit_scene", editSceneInput, ({ old_text, new_text }) => {
				if (!state.code) return "ERROR: nothing to edit — call write_scene first.";
				const count = old_text ? state.code.split(old_text).length - 1 : 0;
				if (count !== 1) return `ERROR: old_text occurs ${count} times; it must occur exactly once.`;
				const next = state.code.replace(old_text, () => new_text);
				const problem = sceneProblem(next);
				if (problem) return `ERROR: the edit would break the module: ${problem}`;
				state.code = next;
				opts.onActivity?.("edit_scene");
				return "Edited. Re-render with render_scene.";
			}),
		},
		render_scene: {
			name: "render_scene",
			label: "render_scene",
			description: `Render a low-resolution preview of the current module and return ${PREVIEW_FRAMES} frames sampled across it (or the error).`,
			parameters: renderSceneInput,
			execute: serverExecute("render_scene", renderSceneInput, async () => {
				if (!state.code) return "ERROR: nothing to render — call write_scene first.";
				const code = state.code;
				opts.onActivity?.("rendering preview");
				const outcome = await runtime.render(code, { workDir: opts.workDir, quality: "preview", signal: opts.signal });
				if (!outcome.ok) {
					opts.onActivity?.("render failed");
					return `RENDER FAILED:\n${outcome.error}\n\nFix the module and re-render.`;
				}
				opts.onActivity?.("looking at frames");
				const sampled = await runtime.sampleFrames(outcome.videoPath, { workDir: opts.workDir, count: PREVIEW_FRAMES, signal: opts.signal });
				state.renderedCode = code;
				state.durationSec = sampled.durationSec;
				return framesResult("RENDERED.", sampled);
			}),
		},
	});
}

export async function runAnimator(input: AnimatorInput, opts: AnimatorOptions): Promise<AnimateResult> {
	const runtime = opts.runtime ?? getManimRuntime();
	const title = input.title.trim() || "Animation";
	const brief = input.brief.trim() || "(no brief)";
	const failed = (reason: string, code?: string | null): AnimateResult => ({ title, video: "", notes: `FAILED: ${reason}`, ...(code ? { code } : {}) });

	const available = await runtime.availability();
	if (!available.ok) return failed(available.reason ?? "manim is unavailable");

	const state: AnimatorState = { code: null, renderedCode: null, durationSec: null };
	const prompt = [
		`Card title (shown in the app next to the clip — NEVER render it on screen): ${title}`,
		"Brief (all you know about the lesson — this comes from the teacher, verbatim):",
		brief,
		"",
		"Write the scene, render it, look at the frames, iterate until correct, then finish with your notes.",
	].join("\n");

	let finalText = "";
	try {
		const result = await runSubagent(
			Object.values(createAnimatorTools(state, runtime, { workDir: opts.workDir, signal: opts.abortSignal, onActivity: opts.onActivity })),
			{
				role: "animator",
				engine: opts.engine,
				systemPrompt: instructions(available.latex === true),
				prompt,
				maxTurns: opts.maxSteps,
				abortSignal: opts.abortSignal,
				onUsage: (usage) => opts.onUsage?.(usage),
				onToolStart: (toolName) => opts.onActivity?.(toolName),
				chatId: opts.chatId,
			},
		);
		finalText = result.text;
	} catch (err) {
		if (opts.abortSignal?.aborted) throw err;
		return failed(`the animator crashed — ${err instanceof Error ? err.message : String(err)}`, state.code);
	}

	if (!state.code) return failed(`the animator never wrote a scene.${finalText ? ` (${finalText.slice(0, 300)})` : ""}`);

	// The verify gate: the delivered code must have rendered cleanly — even
	// when the model forgets the final render_scene.
	if (state.renderedCode !== state.code) {
		opts.onActivity?.("final verification");
		const check = await runtime.render(state.code, { workDir: opts.workDir, quality: "preview", signal: opts.abortSignal });
		if (!check.ok) return failed(`the final scene does not render: ${check.error.split("\n").slice(-3).join(" ")}`, state.code);
	}

	opts.onActivity?.("rendering final video");
	const final = await runtime.render(state.code, { workDir: opts.workDir, quality: "final", signal: opts.abortSignal });
	if (!final.ok) return failed(`the delivery render failed: ${final.error.split("\n").slice(-3).join(" ")}`, state.code);
	await fs.copyFile(final.videoPath, opts.output.path);

	return {
		title,
		video: opts.output.file,
		...(state.durationSec !== null ? { durationSec: state.durationSec } : {}),
		code: state.code,
		...(finalText.trim() ? { notes: finalText.trim() } : {}),
	};
}
