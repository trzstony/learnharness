import assert from "node:assert/strict";
import { test } from "node:test";
import { isSubagentSteer, newestLearnerTurnFrom, withReadyArtifacts } from "../components/transcript-rows.ts";
import { buildSubagentSteer, type JobRecord } from "../src/core/contracts/jobs.ts";
import { newGraphContextMessage, newUserMessage, type LhMarkerMessage } from "../src/core/native-messages.ts";
import { teachSlides } from "../src/core/teach-slides.ts";
import { projectView, type LhViewMessage } from "../src/core/view.ts";

const learner = newUserMessage("Explain this step.");
const answer: LhViewMessage = { id: "answer", role: "assistant", parts: [{ type: "text", text: "Here is the next step." }] };
const context = newGraphContextMessage([], []);

for (const customType of ["subagent-steer", "subagent-abort"] as const) {
	test(`projected ${customType} does not end the newest learner turn`, () => {
		const marker: LhMarkerMessage = {
			id: customType, role: "custom", customType, display: true, content: "Background update for the teacher.",
			details: { kind: "research", ...(customType === "subagent-abort" ? { aborted: true } : {}) }, timestamp: 0,
		};
		const [projected] = projectView([marker]);
		assert.ok(projected);
		assert.equal(projected.role, "user");
		assert.ok(projected.parts.some((part) => part.type === "text"));
		assert.ok(isSubagentSteer(projected));
		const historical = projectView([newUserMessage("Earlier question."), learner]);
		assert.equal(historical[1]?.id, learner.id);
		assert.equal(newestLearnerTurnFrom([...historical, answer, projected]), 1);
		assert.equal(newestLearnerTurnFrom([projected]), -1);
	});
}

test("learner text and image-only rows start turns; projected data-only rows do not", () => {
	const photo = newUserMessage("", [{ type: "image", mimeType: "image/png", data: "AA==" }]);
	const rows = projectView([learner, photo, context]);
	assert.equal(rows[0]?.id, learner.id);
	assert.equal(rows[1]?.id, photo.id);
	assert.deepEqual(rows[1]?.parts.map((part) => part.type), ["image"]);
	assert.deepEqual(rows[2]?.parts.map((part) => part.type), ["data-graph-context"]);
	assert.equal(newestLearnerTurnFrom(rows.slice(0, 1)), 0);
	assert.equal(newestLearnerTurnFrom(rows), 1);
	assert.equal(newestLearnerTurnFrom([answer, ...projectView([context])]), -1);
});

for (const [kind, result, failedResult] of [
	["visual", { svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>' }, { svg: "" }],
	["demo", { title: "Information theory: the course map", html: "<button>Explore</button>", tested: true }, { title: "Course map", html: "", tested: true }],
] as const) test(`a finished ${kind} joins its slide during a prediction and keeps its card ID at delivery`, () => {
	const job: JobRecord = {
		id: `job_${kind}`, kind, chatId: "chat_1", toolCallId: "draw", status: "done",
		result, activity: "finished", createdAt: "", updatedAt: "", delivery: { kind: "result", status: "pending" },
	};
	const dispatch = { type: `tool-${kind}`, toolCallId: "draw", state: "output-available" };
	const presentation = { type: "tool-present_node", state: "output-available" };
	const prediction = { type: "tool-quiz", toolCallId: "predict", state: "input-available", input: { type: "predict" } };
	const original: LhViewMessage[] = [
		{ id: "step", role: "assistant", parts: [presentation, dispatch, prediction] },
	];
	assert.equal(withReadyArtifacts(original, [{ ...job, status: "running" }, { ...job, result: failedResult }]), original);
	assert.equal(withReadyArtifacts(original, [{ ...job, toolCallId: "other-call" }]), original);
	const displayed = withReadyArtifacts(original, [job]);
	assert.equal(displayed[0], original[0]);
	assert.deepEqual(displayed[0]!.parts.at(-1), prediction);
	const artifact = displayed[1]!;
	assert.ok(isSubagentSteer(artifact));
	assert.equal(artifact.id, `steer_${job.id}`);
	assert.deepEqual(artifact.parts.find(part => part.type === "data-subagent-artifact")?.data, { kind, result, ui: undefined });
	assert.deepEqual(teachSlides(displayed, true).messages, [0, 0]);
	const movedOn: LhViewMessage[] = [...original, { id: "next", role: "assistant", parts: [presentation] }];
	assert.deepEqual(teachSlides(withReadyArtifacts(movedOn, [job]), true).messages, [0, 1, 0]);
	const delivered = [...original, ...projectView([buildSubagentSteer(job, result)])];
	assert.equal(withReadyArtifacts(delivered, [job]), delivered);
	assert.equal(delivered[1]?.id, artifact.id);
});
