/**
 * The animate job (teaching stage, 2026-11-30): the animator's verify-by-
 * looking loop over a fake manim runtime, the steer contract, the range
 * parser's neighbours, and the stage/animation renderers.
 */
import React from "react";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import { renderToStaticMarkup } from "react-dom/server";
import type { PiEngine } from "../src/agent/models.ts";
import { runAnimator, sceneProblem } from "../src/agent/subagents/animator.ts";
import { manimEnv, renderErrorTail, type ManimRuntime } from "../src/agent/subagents/manim-runtime.ts";
import { jobTools } from "../src/agent/tools/jobs.ts";
import { buildSubagentSteer, isAnimationFileName, isSubagentFailure } from "../src/core/contracts.ts";
import { AnimationOutputCard } from "../components/artifacts/animation-card.tsx";
import { ChatActionsContext } from "../components/chat.tsx";
import { TeachStageBar, type TeachStageState } from "../components/teach-stage.tsx";

function scriptedModel(turns: Array<{ toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>; text?: string }>): PiEngine {
	const steps: FauxResponseStep[] = turns.map((step) =>
		step.toolCalls
			? fauxAssistantMessage(
					step.toolCalls.map((c) => fauxToolCall(c.toolName, c.input as ToolCall["arguments"], { id: c.toolCallId })),
					{ stopReason: "toolUse" },
				)
			: fauxAssistantMessage(step.text ?? ""),
	);
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

const SCENE = "from manim import *\nclass LessonScene(Scene):\n    def construct(self):\n        self.play(Create(Circle()))\n";
const BROKEN = "from manim import *\nclass LessonScene(Scene):\n    def construct(self):\n        self.play(Nope())\n";

function fakeRuntime(opts: { available?: boolean } = {}): ManimRuntime & { renders: { code: string; quality: string }[] } {
	const renders: { code: string; quality: string }[] = [];
	return {
		renders,
		async availability() {
			return opts.available === false ? { ok: false, reason: "manim missing" } : { ok: true, version: "0.19.0", latex: false };
		},
		knownAvailability() {
			return { ok: opts.available !== false };
		},
		async render(code, { workDir, quality }) {
			renders.push({ code, quality });
			if (code.includes("Nope()")) return { ok: false, error: "NameError: name 'Nope' is not defined" };
			const file = path.join(workDir, `${quality}-${renders.length}.mp4`);
			fs.writeFileSync(file, `video:${quality}`);
			return { ok: true, videoPath: file };
		},
		async sampleFrames() {
			return { durationSec: 4, frames: [{ atSec: 1, data: "iVBORw0KGgo=", mimeType: "image/png" }] };
		},
	};
}

function tmp(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "lh-animate-test-"));
}

describe("animator (fake model + fake manim)", () => {
	it("writes, fails a render, fixes, looks, then renders the delivery video", async () => {
		const runtime = fakeRuntime();
		const dir = tmp();
		const out = path.join(dir, "job_1.mp4");
		const engine = scriptedModel([
			{ toolCalls: [{ toolCallId: "c1", toolName: "write_scene", input: { code: BROKEN } }] },
			{ toolCalls: [{ toolCallId: "c2", toolName: "render_scene", input: {} }] },
			{ toolCalls: [{ toolCallId: "c3", toolName: "write_scene", input: { code: SCENE } }] },
			{ toolCalls: [{ toolCallId: "c4", toolName: "render_scene", input: {} }] },
			{ text: "A circle is drawn over 1s." },
		]);
		const result = await runAnimator({ title: "Circle", brief: "draw a circle" }, { engine, runtime, workDir: dir, output: { path: out, file: "job_1.mp4" } });
		assert.equal(result.video, "job_1.mp4");
		assert.equal(result.durationSec, 4);
		assert.equal(result.code, SCENE);
		assert.equal(result.notes, "A circle is drawn over 1s.");
		assert.equal(fs.readFileSync(out, "utf8"), "video:final");
		assert.deepEqual(runtime.renders.map((r) => r.quality), ["preview", "preview", "final"]);
	});

	it("re-verifies code the model changed after its last look", async () => {
		const runtime = fakeRuntime();
		const dir = tmp();
		const engine = scriptedModel([
			{ toolCalls: [{ toolCallId: "c1", toolName: "write_scene", input: { code: SCENE } }] },
			{ toolCalls: [{ toolCallId: "c2", toolName: "render_scene", input: {} }] },
			{ toolCalls: [{ toolCallId: "c3", toolName: "edit_scene", input: { old_text: "Create(Circle())", new_text: "Nope()" } }] },
			{ text: "done" },
		]);
		const result = await runAnimator({ title: "T", brief: "b" }, { engine, runtime, workDir: dir, output: { path: path.join(dir, "x.mp4"), file: "x.mp4" } });
		assert.equal(result.video, "");
		assert.match(result.notes ?? "", /^FAILED: the final scene does not render/);
		assert.ok(isSubagentFailure("animate", result));
	});

	it("fails honestly without a manim runtime, before any model call", async () => {
		const dir = tmp();
		const result = await runAnimator({ title: "T", brief: "b" }, { engine: scriptedModel([]), runtime: fakeRuntime({ available: false }), workDir: dir, output: { path: path.join(dir, "x.mp4"), file: "x.mp4" } });
		assert.deepEqual(result, { title: "T", video: "", notes: "FAILED: manim missing" });
	});

	it("sceneProblem demands the LessonScene class and a manim import", () => {
		assert.equal(sceneProblem(SCENE), null);
		assert.match(sceneProblem("from manim import *\nclass Other(Scene): pass") ?? "", /LessonScene/);
		assert.match(sceneProblem("class LessonScene(Scene): pass") ?? "", /import manim/);
	});
});

describe("manim runtime helpers", () => {
	it("the child environment drops secrets and keeps PATH", () => {
		const env = manimEnv({ PATH: "/usr/bin", HOME: "/h", OPENAI_API_KEY: "sk-x", ANTHROPIC_API_KEY: "k" } as unknown as NodeJS.ProcessEnv);
		assert.equal(env.OPENAI_API_KEY, undefined);
		assert.equal(env.ANTHROPIC_API_KEY, undefined);
		assert.equal(env.HOME, "/h");
		assert.ok(env.PATH?.startsWith("/usr/bin"));
	});

	it("a failed render reports the traceback, not the progress noise", () => {
		const tail = renderErrorTail("Rendering...\nTraceback (most recent call last):\n  File x\nNameError: boom\n");
		assert.ok(tail.startsWith("Traceback"));
		assert.ok(tail.endsWith("NameError: boom"));
	});
});

describe("animate contract", () => {
	it("animation file names are plain mp4 names only", () => {
		assert.ok(isAnimationFileName("job_abc-1.mp4"));
		assert.ok(!isAnimationFileName("../x.mp4"));
		assert.ok(!isAnimationFileName("x.mov"));
	});

	it("the steer tells the teacher what arrived, or how to fall back", () => {
		const ok = buildSubagentSteer({ id: "j1", kind: "animate", toolCallId: "t1" }, { title: "Limits", video: "j1.mp4", durationSec: 12.4, notes: "n" });
		assert.match(String(ok.content), /animation "Limits" is rendered.*\(12s\)/);
		const failed = buildSubagentSteer({ id: "j2", kind: "animate", toolCallId: "t2" }, { title: "Limits", video: "", notes: "FAILED: x" });
		assert.match(String(failed.content), /could not be made: FAILED: x/);
	});

	it("the animate tool is offered only when a runtime is available", () => {
		const base = { chatId: "c", jobStore: {} as never, spawn: () => {} };
		assert.ok(!("animate" in jobTools({ ...base, animateAvailable: () => false })));
		assert.ok("animate" in jobTools({ ...base, animateAvailable: () => true }));
		assert.ok(!("animate" in jobTools(base)), "tests never probe the machine");
	});
});

describe("stage + animation renderers", () => {
	const actions = { chatId: "chat_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} };

	it("a delivered animation plays from the session-scoped route", () => {
		const html = renderToStaticMarkup(
			<ChatActionsContext.Provider value={actions}>
				<AnimationOutputCard output={{ title: "Limits", video: "job_1.mp4" }} />
			</ChatActionsContext.Provider>,
		);
		assert.ok(html.includes('src="/api/chats/chat_1/animations/job_1.mp4"'));
		assert.ok(html.includes('data-testid="animation-card"'));
	});

	it("a failed animation shows its note, no video", () => {
		const html = renderToStaticMarkup(
			<ChatActionsContext.Provider value={actions}>
				<AnimationOutputCard output={{ title: "Limits", video: "", notes: "FAILED: no manim" }} />
			</ChatActionsContext.Provider>,
		);
		assert.ok(html.includes("animation-card-failed"));
		assert.ok(html.includes("FAILED: no manim"));
		assert.ok(!html.includes("<video"));
	});

	it("the stage bar shows the step counter, back/next bounds and the Plan button", () => {
		const stage = { active: true, current: 0, following: true, slides: { count: 3, parts: [], messages: [] }, back() {}, next() {}, rowVisible: () => true, partVisible: () => true } satisfies TeachStageState;
		const html = renderToStaticMarkup(<TeachStageBar stage={stage} onOpenPlan={() => {}} />);
		assert.match(html, /data-testid="teach-stage-counter"[^>]*>1 \/ 3</);
		assert.match(html, /<button[^>]*data-testid="teach-stage-back"[^>]*disabled=""/);
		assert.ok(!/<button[^>]*data-testid="teach-stage-next"[^>]*disabled=""/.test(html));
		assert.ok(html.includes('data-testid="teach-stage-plan"'));
	});
});

describe("visual questions", async () => {
	const { quizInputProblems, figureProblem, questionDisplayOptions } = await import("../src/core/question-core.ts");
	const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" stroke="#e6e6e6"/></svg>';

	it("accepts inline figures on the question and the options", () => {
		assert.deepEqual(
			quizInputProblems({ figure: SVG, options: [{ label: "A", figure: SVG }, { label: "B", figure: SVG }], correctAnswer: "A" }),
			[],
		);
	});

	it("rejects unsafe or unscalable figures, naming the slot", () => {
		assert.match(figureProblem("<div/>", "figure") ?? "", /complete <svg>/);
		assert.match(figureProblem('<svg viewBox="0 0 1 1"><script>x()</script></svg>', "figure") ?? "", /no scripts/);
		assert.match(figureProblem('<svg viewBox="0 0 1 1"><image href="https://x/y.png"/></svg>', "figure") ?? "", /external/);
		assert.match(figureProblem("<svg><rect/></svg>", "figure") ?? "", /viewBox/);
		const problems = quizInputProblems({ options: [{ label: "A" }, { label: "B", figure: "<svg></svg>" }], correctAnswer: "A" });
		assert.ok(problems.some((p) => p.startsWith("options[1].figure")));
	});

	it("option figures survive normalization and the shuffle", () => {
		const { options } = questionDisplayOptions([{ label: "A", figure: SVG }, { label: "B" }], "quiz", false, "call_1");
		assert.equal(options.find((o) => o.label === "A")?.figure, SVG);
		assert.equal(options.find((o) => o.label === "B")?.figure, undefined);
	});
});

describe("animation display is decoupled from delivery", async () => {
	const { AnimateCard, AnimationSteerCard } = await import("../components/artifacts/animation-card.tsx");
	const { JobsContext } = await import("../components/jobs-context.ts");
	const actions = { chatId: "chat_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} };
	const part = { type: "tool-animate", toolCallId: "call_1", state: "output-available", output: "Dispatched" } as never;
	const job = (status: string, result?: unknown) =>
		({ id: "job_1", kind: "animate", chatId: "chat_1", toolCallId: "call_1", status, activity: "", createdAt: "", updatedAt: "", ...(result ? { result } : {}) }) as never;
	const render = (jobs: never[]) =>
		renderToStaticMarkup(
			<ChatActionsContext.Provider value={actions}>
				<JobsContext.Provider value={jobs}>
					<AnimateCard part={part} />
				</JobsContext.Provider>
			</ChatActionsContext.Provider>,
		);

	it("plays the video from the finished job, before any delivery", () => {
		const html = render([job("done", { title: "T", video: "job_1.mp4" })]);
		assert.ok(html.includes('src="/api/chats/chat_1/animations/job_1.mp4"'));
	});

	it("shows live status while running, and no video", () => {
		assert.ok(!render([job("running")]).includes("<video"));
	});

	it("the delivered steer adds no second copy, but keeps failure notes", () => {
		const ok = renderToStaticMarkup(<ChatActionsContext.Provider value={actions}><AnimationSteerCard output={{ title: "T", video: "job_1.mp4" }} /></ChatActionsContext.Provider>);
		assert.equal(ok, "");
		const failed = renderToStaticMarkup(<ChatActionsContext.Provider value={actions}><AnimationSteerCard output={{ title: "T", video: "", notes: "FAILED: x" }} /></ChatActionsContext.Provider>);
		assert.ok(failed.includes("FAILED: x"));
	});
});
