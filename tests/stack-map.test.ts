import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import { buildStackMap } from "../src/agent/subagents/stack-build.ts";
import { createStackTools } from "../src/agent/tools/stack.ts";
import { type ChatRecord } from "../src/core/contracts/chat.ts";
import { awardStackProgress, gradeStackAnswer, type StackPresentation } from "../src/core/stack-session.ts";
import type { StackMap, StackPassage, StackSnapshot } from "../src/core/stacks.ts";
import { newAnswerResult, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { phaseAt3Lh } from "../src/core/phases.ts";
import { teachSlides } from "../src/core/teach-slides.ts";
import { projectView } from "../src/core/view.ts";
import { createStackStore } from "../src/store/stacks.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const clientAnswer = (value: string) => ({
	kind: "quiz" as const, questionText: "?", dontKnow: false, correct: true,
	answers: [{ value, label: value, index: 1 }], answeredAt: new Date().toISOString(),
});

function nativeTool(name: string, id: string, input: ToolCall["arguments"]): LhMessage {
	return {
		...fauxAssistantMessage([fauxToolCall(name, input, { id })], { stopReason: "toolUse" }),
		id: `msg_${id}`,
	};
}

function toolOutput(name: string, id: string, details: unknown): LhMessage {
	return {
		id: `out_${id}`, role: "toolResult", toolName: name, toolCallId: id,
		details: details as never, content: [{ type: "text", text: "ok" }], isError: false, timestamp: Date.now(),
	};
}

function scripted(name: string, submit: (input: any) => ToolCall["arguments"]): FauxResponseStep {
	return context => {
		const content = context.messages.at(-1)?.content;
		const input = typeof content === "string" ? content : content?.find(part => part.type === "text")?.text;
		return fauxAssistantMessage([fauxToolCall(name, submit(JSON.parse(input!)))], { stopReason: "toolUse" });
	};
}

test("material stack builds from Markdown and PDF with isolated links and an audited layer", async context => {
	const directory = mkdtempSync(join(tmpdir(), "lh-stack-"));
	context.after(() => rmSync(directory, { recursive: true, force: true }));
	const store = createStackStore(directory);
	const chatId = "chat_fixture";
	const stack = store.create(chatId, [
		{ source: { id: "notes", title: "circuits.md", kind: "markdown" },
			bytes: readFileSync(new URL("./fixtures/stack-material.md", import.meta.url)) },
		{ source: { id: "pdf", title: "extra.pdf", kind: "pdf" },
			bytes: new Uint8Array(tinyPdf([{ runs: [{ text: "More laboratory notes.", x: 72, y: 700 }] }])) },
	]);
	const cheap = createFauxCore({});
	cheap.setResponses([scripted("submit_section_outline", ({ passages }: { passages: StackPassage[] }) => ({
		sections: [{ title: "Circuits", summary: "Voltage and current", passages: passages.map(passage => passage.id) }],
	}))]);
	const strong = createFauxCore({});
	strong.setResponses([
		scripted("submit_stack_outline", ({ sections }): ToolCall["arguments"] => {
			const [voltage, current, notes] = sections[0].passages;
			return {
				layers: [{ name: "Topics", story: "Three topics." }, { name: "Details", story: "One detail." }],
				nodes: [
					{ id: "voltage", title: "Voltage", layer: 0, parent: null, summary: "Potential difference.", passages: [voltage] },
					{ id: "current", title: "Current", layer: 0, parent: null, summary: "Charge flow.", passages: [current] },
					{ id: "labs", title: "Labs", layer: 0, parent: null, summary: "Laboratory work.", passages: [notes] },
					{ id: "terminal", title: "Terminals", layer: 1, parent: "voltage", parentConnection: "Voltage measures the potential difference between the terminals.", summary: "A pair of terminals.", passages: [voltage] },
				],
			};
		}),
		scripted("submit_layer_links", (nodes: { id: string; title: string }[]) => {
			assert.deepEqual(nodes.map(node => node.title), ["Voltage", "Current", "Labs"]);
			assert.deepEqual(Object.keys(nodes[0]!).sort(), ["id", "summary", "title"]);
			return { links: [{ from: nodes[0]!.id, to: nodes[1]!.id, label: "related to" }] };
		}),
		scripted("submit_layer_audit", input => {
			assert.deepEqual(input.otherVocabulary, ["Terminals"]);
			return { flags: ["Rewrite the story."] };
		}),
		scripted("submit_layer_revision", input => ({ story: "Voltage and current describe circuits.", summaries: input.nodes, labels: ["related to"] })),
		scripted("submit_layer_audit", () => ({ flags: [] })),
		scripted("submit_layer_links", (nodes: { title: string }[]) => {
			assert.deepEqual(nodes.map(node => node.title), ["Terminals"]);
			return { links: [] };
		}),
		scripted("submit_layer_audit", () => ({ flags: [] })),
	]);
	const { map, passages } = await buildStackMap({ stack, chatId, store,
		cheapEngine: { model: cheap.getModel(), streamFn: cheap.streamSimple },
		engine: { model: strong.getModel(), streamFn: strong.streamSimple },
		signal: new AbortController().signal, onActivity: () => {}, onStep: () => {},
	});
	assert.deepEqual(passages[0]?.locator, { headings: ["Batteries", "Voltage"], url: undefined });
	assert.deepEqual(passages.at(-1)?.locator, { pages: [1, 1], url: undefined });
	const [start, end] = passages[0]!.anchor!.offsets!;
	assert.equal(new TextDecoder().decode(store.readSource(chatId, "notes")).slice(start, end), passages[0]!.text);
	assert.deepEqual(passages.at(-1)!.anchor, { paragraph: 1 });
	assert.equal(map.nodes[3]?.parent, map.nodes[0]?.id);
	assert.deepEqual(map.orphanPassages, [passages[3]!.id]);
	assert.equal(map.links[0]?.layer, 0);
	assert.equal(map.layers[0]?.story, "Voltage and current describe circuits.");
	assert.equal(store.publish(chatId, map, passages), true);
	assert.equal(store.snapshot(chatId)?.map.nodes[3]?.parentConnection, "Voltage measures the potential difference between the terminals.");
	assert.equal(store.get(chatId)?.build.status, "ready");
	assert.equal(store.snapshot(chatId)?.passages.length, 4);
	store.delete(chatId);
	assert.equal(store.get(chatId), null);
});

const quizBase = {
	type: "predict", question: "Which answer follows?",
	options: [{ value: "x", label: "Charge flows" }, { value: "y", label: "Charge disappears" }],
	correctAnswer: "x", explanation: "The circuit is closed.",
};

function sessionFixture(context: { after: (fn: () => void) => void }, passageText = "The current is the flow of charge.") {
	const directory = mkdtempSync(join(tmpdir(), "lh-stack-session-"));
	context.after(() => rmSync(directory, { recursive: true, force: true }));
	const store = createStackStore(directory);
	const chatId = "chat_fixture";
	store.create(chatId, [{ source: { id: "notes", title: "notes.txt", kind: "text" }, bytes: Buffer.from("Circuits") }]);
	const passage: StackPassage = {
		id: "p1", sourceId: "notes", text: passageText, locator: { headings: ["Circuits"] },
	};
	const map: StackMap = {
		version: 1,
		layers: [{ index: 0, name: "Topics", story: "Circuits." }, { index: 1, name: "Details", story: "More about circuits." }],
		nodes: [
			{ id: "top", layer: 0, parent: null, title: "Circuits", summary: "Charge flows in circuits.", topic: "top", passages: ["p1"] },
			{ id: "detail", layer: 1, parent: "top", title: "Current", summary: "Flow of charge.", topic: "top", passages: ["p1"] },
		],
		links: [], auditFlags: [], orphanPassages: [],
	};
	assert.equal(store.publish(chatId, map, [passage]), true);
	const record: ChatRecord = { id: "chat_fixture", title: "Circuits", createdAt: "", updatedAt: "",
		stack: true, messages: [newUserMessage("Circuits")] };
	const progress = () => store.progress(chatId);
	const tools = () => createStackTools({
		snapshot: store.snapshot(chatId) as StackSnapshot, messages: record.messages, currentProgress: progress,
		reviewSupport: async ({ excerpts }) => excerpts.length ? { basis: "direct", passageIds: excerpts.map(item => item.passageId) } : { basis: "unrelated" },
	});
	function pose(id: string, input: ToolCall["arguments"], name = "quiz") {
		record.messages.push(nativeTool(name, id, input));
	}
	function answer(id: string, value: string, name = "quiz") {
		const graded = gradeStackAnswer(record, id, clientAnswer(value));
		record.messages.push(newAnswerResult(id, name, graded));
		awardStackProgress(store, record);
		return graded;
	}
	return { record, progress, tools, pose, answer };
}

test("a new slide in a legacy lesson records the exact support within its long passage", async context => {
	const text = "Electric charge is conserved.\n\nThe circuit needs a closed\nconducting path.";
	const { record, tools } = sessionFixture(context, text);
	const intro = await tools().present_node!.execute("intro", { nodeId: "top" });
	record.messages.push(nativeTool("present_node", "intro", { nodeId: "top" }), toolOutput("present_node", "intro", intro.details), newUserMessage("Why?"));
	const registry = tools();
	await registry.stack_passages!.execute("find", { nodeIds: ["top"] });
	const input = { question: "Why?", claim: "The circuit needs a closed conducting path.", passageIds: ["p1"] };
	assert.equal((await registry.material_answer!.execute("broad", input)).isError, true);
	assert.equal((await registry.material_answer!.execute("invented", { ...input, quotes: [{ passageId: "p1", quote: "Made up." }] })).isError, true);
	const result = await registry.material_answer!.execute("grounded", { ...input, quotes: [{ passageId: "p1", quote: "closed conducting path" }] });
	assert.ok(!result.isError);
	const { passages } = result.details as { passages: { text?: string; excerpt: [number, number] }[] };
	assert.equal(passages[0]!.text, undefined);
	assert.equal(text.slice(...passages[0]!.excerpt), "closed\nconducting path");
});

test("teaching starts with the stack and waits for a question and lights each tested node across layers", async context => {
	const { record, progress, tools, pose, answer } = sessionFixture(context);
	assert.equal(phaseAt3Lh(record.messages, undefined, true), "plan");
	let registry = tools();
	assert.equal(registry.probe_done, undefined);
	assert.equal((await registry.present_node!.execute("early", { nodeId: "detail" })).isError, true);
	const presentation = await registry.present_node!.execute("intro", { nodeId: "top" });
	assert.equal(presentation.terminate, undefined, "the teacher can finish the last introduction before pausing");
	assert.equal((await registry.material_answer!.execute("early", { fromMaterial: false, passageIds: [], question: "Why?" })).isError, true);
	record.messages.push(nativeTool("present_node", "intro", { nodeId: "top" }), toolOutput("present_node", "intro", presentation.details), newUserMessage("Why does charge move?"));

	assert.equal(phaseAt3Lh(record.messages, undefined, true), "teach");
	registry = tools();
	const retrieved = await registry.stack_passages!.execute("find", { query: "charge" });
	record.messages.push(nativeTool("stack_passages", "find", { query: "charge" }), toolOutput("stack_passages", "find", retrieved.details));
	const cardInput = { question: "Why does charge move?", claim: "Current describes the flow of charge.", passageIds: ["p1"] };
	const card = await registry.material_answer!.execute("card", cardInput);
	record.messages.push(nativeTool("material_answer", "card", cardInput), toolOutput("material_answer", "card", card.details));
	const prediction = { ...quizBase, nodeIds: ["top", "detail"], testGroup: "answer", testGroupSize: 2, passageIds: ["p1"] };
	assert.equal((await registry.quiz!.execute("partial", { ...prediction, nodeIds: ["top"] })).isError, true);
	assert.equal((await registry.quiz!.execute("predict", prediction)).terminate, true);
	pose("predict", prediction);
	answer("predict", "x");
	assert.deepEqual(progress().lit, {}, "one correct answer does not light a two-question group");
	assert.equal((await registry.quiz!.execute("follow_up", prediction)).terminate, true);
	pose("follow_up", prediction);
	answer("follow_up", "x");
	assert.deepEqual(Object.keys(progress().lit).sort(), ["detail", "top"]);
	assert.equal(teachSlides(projectView(record.messages), true).count, 2);

	record.messages.push(newUserMessage("What is the capital of Spain?"));
	registry = tools();
	await registry.stack_passages!.execute("find-outside", { query: "Spain" });
	const outside = await registry.material_answer!.execute("outside", { question: "What is the capital of Spain?", claim: "Madrid.", passageIds: [] });
	assert.equal(outside.isError, undefined);
	assert.equal((await registry.quiz!.execute("outside-test", { ...prediction, testGroup: "unavailable" })).isError, true);
});
