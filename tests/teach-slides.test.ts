/**
 * teachSlides — the black teaching stage's view-only segmentation: one slide
 * per teaching step, closed by the question that checks it.
 */
import assert from "node:assert";
import test from "node:test";
import type { LhViewMessage } from "../src/core/view.ts";
import { teachSlides } from "../src/core/teach-slides.ts";

const PROBE_DONE = { type: "tool-probe_done", state: "output-available", output: { ok: true } };

function user(text: string): LhViewMessage {
	return { id: `u_${text}`, role: "user", parts: [{ type: "text", text }] };
}
function assistant(id: string, parts: LhViewMessage["parts"]): LhViewMessage {
	return { id, role: "assistant", parts };
}
const text = (t: string) => ({ type: "text", text: t });
const quiz = (id: string, nodeId = "n1") => ({ type: "tool-quiz", toolCallId: id, state: "output-available", input: { nodeId } });
const steer = (id: string, toolCallId: string): LhViewMessage => ({
	id, role: "user", parts: [{ type: "data-subagent-artifact", data: {} }], metadata: { subagentResult: { jobId: "j", kind: "visual", toolCallId } },
});

/** probe → plan prefix shared by the cases. */
const PREFIX: LhViewMessage[] = [
	user("teach me limits"),
	assistant("a_probe", [PROBE_DONE]),
	assistant("a_plan", [{ type: "step-start" }, text("Here is the plan.")]),
	user("looks good"),
];

test("no slides before teaching begins", () => {
	const slides = teachSlides(PREFIX);
	assert.equal(slides.count, 0);
	assert.ok(slides.parts.flat().every((s) => s === -1));
	assert.ok(slides.messages.every((s) => s === -1));
});

test("each step's prose and its check form one slide; the next prose opens the next", () => {
	const messages = [
		...PREFIX,
		assistant("a1", [{ type: "step-start" }, text("Step one."), quiz("q1")]),
		assistant("a2", [{ type: "step-start" }, text("Step two."), quiz("q2")]),
	];
	const slides = teachSlides(messages);
	assert.equal(slides.count, 2);
	assert.deepEqual(slides.parts[4], [0, 0, 0]);
	assert.deepEqual(slides.parts[5], [1, 1, 1]);
	assert.ok(slides.parts.slice(0, 4).flat().every((s) => s === -1), "probe/plan stay off stage");
});

test("a check at the tail leaves no empty trailing slide; sibling checks share a slide", () => {
	const slides = teachSlides([...PREFIX, assistant("a1", [text("Step."), quiz("q1"), quiz("q2"), { type: "step-start" }])]);
	assert.equal(slides.count, 1);
	assert.deepEqual(slides.parts[4], [0, 0, 0, 0]);
});

test("the plan presentation sharing the seam message stays off stage (step-level seam)", () => {
	const messages = [
		user("go"),
		assistant("a_probe", [PROBE_DONE]),
		assistant("a_mixed", [{ type: "step-start" }, text("Plan."), { type: "step-start" }, text("Teach."), quiz("q1")]),
	];
	const slides = teachSlides(messages);
	assert.equal(slides.count, 1);
	assert.deepEqual(slides.parts[2], [-1, -1, 0, 0, 0]);
});

test("a background result lands on the slide of the call that dispatched it", () => {
	const messages = [
		...PREFIX,
		assistant("a1", [text("Step one."), { type: "tool-animate", toolCallId: "anim1", state: "output-available" }, quiz("q1")]),
		assistant("a2", [text("Step two."), quiz("q2")]),
		steer("s1", "anim1"),
		assistant("a3", [text("Step three.")]),
	];
	const slides = teachSlides(messages);
	assert.equal(slides.messages[6], 0, "the animation belongs to step one");
	assert.deepEqual(slides.parts[7], [2]);
	assert.equal(slides.count, 3);
});

test("learner text after a closed slide opens the next slide", () => {
	const messages = [...PREFIX, assistant("a1", [text("Step."), quiz("q1")]), user("wait, why?"), assistant("a2", [text("Because.")])];
	const slides = teachSlides(messages);
	assert.equal(slides.messages[5], 1);
	assert.deepEqual(slides.parts[6], [1]);
	assert.equal(slides.count, 2);
});
