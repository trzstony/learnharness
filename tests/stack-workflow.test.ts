import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import { quoteFilePath } from "../src/core/file-paths.ts";
import { approvedSupplements, slideSupplementProposals, type StackAnswerCard, type StackSnapshot } from "../src/core/stacks.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const directory = mkdtempSync(join(tmpdir(), "lh-stack-workflow-"));
process.env.LH_DATA_DIR = directory;
after(() => rmSync(directory, { recursive: true, force: true }));

const { POST: createSession } = await import("../app/api/chats/route.ts");
const { POST: retryReference } = await import("../app/api/chats/[id]/stack/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { jobRunner } = await import("../src/server/chat-handler.ts");
const { activateTeachingStack, syncStackWork } = await import("../src/server/stacks.ts");
const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
const { createStackAgent } = await import("../src/agent/teacher-agent.ts");
const { safeFetchOverride } = await import("../src/agent/tools/safe-fetch.ts");
const { danglingQuestionOf, endsInDismissal, needsContinuation, newAnswerResult, newUserMessage, pendingQuestionOf } = await import("../src/core/native-messages.ts");
const { deleteChatSession, removeRetiredSessions } = await import("../src/server/chats.ts");

function response(name: string, input: ToolCall["arguments"]) {
	return fauxAssistantMessage([fauxToolCall(name, input)], { stopReason: "toolUse" });
}

test("an attachment starts a session-owned build before the opening turn", async t => {
	const path = join(directory, "lecture notes.md");
	const bytes = readFileSync(new URL("./fixtures/stack-material.md", import.meta.url));
	writeFileSync(path, bytes);
	const original = jobRunner.runJob;
	const started: string[] = [];
	jobRunner.runJob = async id => { started.push(id); };
	t.after(() => { jobRunner.runJob = original; });
	const created = await createSession(new Request("http://localhost/api/chats", {
		method: "POST", body: JSON.stringify({ title: `Teach me these notes ${quoteFilePath(path)}` }),
	}));
	assert.equal(created.status, 200);
	const { id, title } = await created.json();
	assert.equal(title, "Untitled session");
	const record = stores.chatStore.getChat(id)!;
	const stack = stores.stackStore.get(id)!;
	assert.equal(record.stack, true);
	assert.deepEqual(record.messages, []);
	assert.equal(stack.source, "material");
	assert.equal(stack.build.status, "building");
	assert.equal(stores.jobStore.getJob(started[0]!)?.chatId, id);
	assert.equal(stores.jobStore.getJob(started[0]!)?.kind, "stack-build");
	assert.deepEqual(stores.stackStore.readSource(id, stack.sources[0]!.id), bytes);
});

test("a folder attachment collects supported nested files once and validates PDFs", async t => {
	const folder = join(directory, "course notes");
	mkdirSync(join(folder, "chapter"), { recursive: true });
	mkdirSync(join(folder, ".drafts"));
	const pdf = join(folder, "chapter", "reference.pdf");
	const pdfBytes = readFileSync(new URL("./fixtures/sample-3page.pdf", import.meta.url));
	writeFileSync(pdf, pdfBytes);
	writeFileSync(join(folder, "README.md"), "# Coursework");
	writeFileSync(join(folder, "code.lean"), "example : True := trivial");
	writeFileSync(join(folder, ".drafts", "draft.txt"), "Private draft");
	const runJob = jobRunner.runJob;
	jobRunner.runJob = async () => {};
	t.after(() => { jobRunner.runJob = runJob; });
	const response = await createSession(new Request("http://localhost/api/chats", {
		method: "POST", body: JSON.stringify({ title: `${quoteFilePath(folder)} and ${quoteFilePath(pdf)}` }),
	}));
	assert.equal(response.status, 200);
	const { id } = await response.json();
	const sources = stores.stackStore.get(id)!.sources;
	assert.deepEqual(sources.map(({ title, kind }) => [title, kind]), [["README.md", "markdown"], ["reference.pdf", "pdf"]]);
	assert.deepEqual(stores.stackStore.readSource(id, sources[1]!.id), pdfBytes);
});

test("an unreadable attachment leaves the draft without a new saved session", async () => {
	const pdf = join(directory, "corrupt.pdf");
	writeFileSync(pdf, "%PDF-1.7\nInvalid PDF data.");
	const count = stores.chatStore.listChats().length;
	const response = await createSession(new Request("http://localhost/api/chats", {
		method: "POST", body: JSON.stringify({ title: quoteFilePath(pdf) }),
	}));
	assert.equal(response.status, 400);
	assert.match((await response.json()).error, /Could not open corrupt.pdf as a PDF/);
	assert.equal(stores.chatStore.listChats().length, count);
});

test("retrying reference preparation preserves the session and starts only one fresh job", async t => {
	const chat = stores.chatStore.createStackChat();
	const source = { id: "retry-source", title: "Reference.md", kind: "markdown" };
	const bytes = Buffer.from("# Reference");
	stores.stackStore.create(chat.id, [{ source, bytes }]);
	const first = stores.jobStore.createJob({ kind: "stack-build", chatId: chat.id, toolCallId: `stack-build_${chat.id}` });
	stores.jobStore.updateJob(first.id, { status: "error" });
	stores.stackStore.update(chat.id, stack => ({ ...stack, build: { status: "failed", error: "Previous attempt failed." } }));
	const runJob = jobRunner.runJob;
	const started: string[] = [];
	jobRunner.runJob = async id => { started.push(id); };
	t.after(() => { jobRunner.runJob = runJob; });
	const response = () => retryReference(new Request("http://localhost/stack", { method: "POST" }), { params: Promise.resolve({ id: chat.id }) });
	assert.deepEqual((await Promise.all([response(), response()])).map(result => result.status), [202, 202]);
	assert.equal(started.length, 1);
	assert.notEqual(started[0], first.id);
	assert.equal(stores.jobStore.getJob(first.id)?.status, "error");
	assert.deepEqual(stores.chatStore.getChat(chat.id), chat);
	assert.deepEqual(stores.stackStore.readSource(chat.id, source.id), bytes);
});

test("the framework verifies and selects one reference and builds without a source choice", async t => {
	const request = new Request("http://localhost/api/chats", {
		method: "POST", body: JSON.stringify({ title: "Why does charge move?" }),
	});
	const created = await createSession(request);
	assert.equal(created.status, 200);
	const { id, title } = await created.json();
	assert.equal(title, "Untitled session");
	assert.equal(stores.chatStore.getChat(id)?.stack, true);
	assert.equal(stores.stackStore.get(id)?.build.status, "waiting");

	const fetched: string[] = [];
	safeFetchOverride.current = async url => {
		fetched.push(url);
		return new Response("# Circuits\n\nCharge flows through closed conducting paths.", { headers: { "content-type": "text/markdown" } });
	};
	t.after(() => { safeFetchOverride.current = undefined; });
	const overview = { title: "Circuits", url: "https://example.org/circuits", kind: "chapter", why: "Introduces charge flow." };
	const selected = { title: "Closed circuits", url: "https://example.org/closed", kind: "article", why: "Answers the narrower question." };
	const researcher = createFauxCore({});
	researcher.setResponses([
		context => {
			const content = context.messages.at(-1)?.content;
			const request = typeof content === "string" ? content : content?.find(part => part.type === "text")?.text ?? "";
			assert.match(request, /Recognize a closed circuit/);
			return response("verify_source", { url: overview.url });
		},
		response("submit_stack_source", selected),
		response("verify_source", { url: selected.url }),
		response("submit_stack_source", selected),
	]);
	const cheap = createFauxCore({});
	cheap.setResponses([context => {
		const content = context.messages.at(-1)?.content;
		const { passages } = JSON.parse(typeof content === "string" ? content : content?.find(part => part.type === "text")?.text ?? "");
		return response("submit_section_outline", { sections: [{ title: "Circuits", summary: "Conductive paths", passages: passages.map((p: { id: string }) => p.id) }] });
	}]);
	const strong = createFauxCore({});
	strong.setResponses([
		context => {
			const content = context.messages.at(-1)?.content;
			const { sections, intention } = JSON.parse(typeof content === "string" ? content : content?.find(part => part.type === "text")?.text ?? "");
			assert.equal(intention.outcome, "Recognize a closed circuit");
			const nodes = ["Charge", "Conductors", "Paths", "Closed path"].map((title, index) => ({
				id: String(index), title, layer: index === 3 ? 1 : 0, parent: index === 3 ? "2" : null,
				summary: title, passages: sections[0].passages,
				why: { serves: index === 3 ? "intention" : "framework", explanation: title },
			}));
			return response("submit_stack_outline", { layers: [{ name: "Framework", story: "Circuits" }, { name: "Explanation", story: "Closed paths" }], nodes });
		},
		...Array.from({ length: 2 }, () => [response("submit_layer_links", { links: [] }), response("submit_layer_audit", { flags: [] })]).flat(),
		context => {
			const content = context.messages.at(-1)?.content;
			const plan = typeof content === "string" ? content : content?.find(part => part.type === "text")?.text ?? "";
			assert.match(plan, /Closed paths/);
			assert.match(plan, /"title":"Closed path".*"serves":"intention"/);
			assert.doesNotMatch(plan, /Why does charge move\?/);
			assert.equal(stores.chatStore.getChat(id)?.title, "Untitled session");
			return response("submit_lesson_title", { title: "Current in Closed Circuits" });
		},
	]);
	const wake: string[] = [];
	const runner = createJobRunner({
		...stores, deliver: async marker => { wake.push(marker.content); },
		engineFor: role => {
			const faux = role === "researcher" ? researcher : role === "stackSection" ? cheap : strong;
			return { model: faux.getModel(), streamFn: faux.streamSimple };
		},
	});
	const original = jobRunner.runJob;
	let job: Promise<void> | undefined;
	jobRunner.runJob = jobId => job = runner.runJob(jobId);
	t.after(() => { jobRunner.runJob = original; });
	const record = stores.chatStore.getChat(id)!;
	const intention = { question: "Why does charge move?", outcome: "Recognize a closed circuit" };
	const learnerEngine = createFauxCore({});
	const toolContext = { ...stores, chatId: id, spawn: () => assert.fail("Unexpected worker dispatch") };
	const agent = (snapshot: StackSnapshot | null = null) => createStackAgent({
		snapshot, record: stores.stackStore.get(id)!, messages: record.messages,
		currentProgress: () => stores.stackStore.progress(id),
	}, toolContext, { chatId: id, engine: { model: learnerEngine.getModel(), streamFn: learnerEngine.streamSimple } });
	const call = (name: string, args: ToolCall["arguments"], callId: string) => ({
		...fauxAssistantMessage([fauxToolCall(name, args, { id: callId })], { stopReason: "toolUse" }), id: "message_" + callId,
	});
	learnerEngine.setResponses([response("ask_user_question", { question: "What do you want to be able to understand about circuits?" })]);
	const clarifyingTeacher = agent();
	assert.deepEqual(clarifyingTeacher.state.tools.map(tool => tool.name).sort(), ["ask_user_question", "set_learning_intention"]);
	await clarifyingTeacher.prompt("Teach me circuits.");
	assert.ok(clarifyingTeacher.state.messages.some(message => message.role === "toolResult" && message.toolName === "ask_user_question" && !message.isError));
	record.messages.push(newUserMessage("Teach me circuits."),
		call("ask_user_question", { question: "What do you want to be able to understand about circuits?" }, "clarify"),
		newAnswerResult("clarify", "ask_user_question", { kind: "ask", questionText: "What do you want to be able to understand about circuits?",
			answers: [], text: "Why does charge move? I want to recognize a closed circuit.", dontKnow: false, answeredAt: new Date().toISOString() }));
	learnerEngine.setResponses([response("set_learning_intention", intention)]);
	const goalTeacher = agent();
	assert.deepEqual(goalTeacher.state.tools.map(tool => tool.name), ["set_learning_intention"]);
	await goalTeacher.prompt("I want to recognize a closed circuit.");
	const captured = goalTeacher.state.messages.find(message => message.role === "toolResult" && message.toolName === "set_learning_intention");
	assert.ok(captured?.role === "toolResult" && !captured.isError);
	assert.deepEqual(captured.details, intention);
	record.messages.push(call("set_learning_intention", intention, captured.toolCallId), { ...captured, id: "saved_goal" });
	stores.chatStore.saveMessages(id, record.messages);
	syncStackWork(record);
	await job;
	const snapshot = stores.stackStore.snapshot(id)!;
	assert.equal(snapshot.map.lessonTitle, "Current in Closed Circuits");
	assert.equal(stores.chatStore.getChat(id)?.title, snapshot.map.lessonTitle);
	assert.equal(stores.chatStore.listChats().find(chat => chat.id === id)?.title, snapshot.map.lessonTitle);
	assert.deepEqual(snapshot.stack.sources.map(source => source.url), [selected.url]);
	assert.equal(snapshot.stack.candidates, undefined);
	assert.equal(snapshot.passages[0]!.locator.url, selected.url);
	assert.ok(snapshot.map.nodes.filter(node => node.layer > 0).every(node => node.why?.explanation));
	assert.deepEqual(fetched, [overview.url, selected.url, selected.url]);
	assert.deepEqual(wake, ["The stack is ready. Begin teaching over it."]);
	assert.equal(danglingQuestionOf(stores.chatStore.getChat(id)!.messages), null);
	const topics = snapshot.map.nodes.filter(node => node.layer === 0);
	learnerEngine.setResponses(topics.flatMap(node => [
		response("present_node", { nodeId: node.id }), fauxAssistantMessage(fauxText(`Overview of ${node.title}.`)),
	]));
	const teacher = agent(snapshot);
	assert.ok(!teacher.state.tools.some(tool => tool.name === "plan_init" || tool.name === "propose_sources"));
	assert.ok(teacher.state.tools.some(tool => tool.name === "demo"));
	assert.ok(!teacher.state.tools.some(tool => tool.name === "animate"));
	assert.match(teacher.state.systemPrompt, /Use `demo` for generated lesson visuals/);
	assert.match(teacher.state.systemPrompt, /Call `demo` whenever seeing motion, change over time, or behavior under different conditions is central/);
	assert.match(teacher.state.systemPrompt, /let the demo appear on the same step and wait quietly for the learner/);
	assert.match(teacher.state.systemPrompt, /After explaining a grounded follow-up, call quiz with type "predict"/);
	assert.match(teacher.state.systemPrompt, /Keep answerable checks out of lesson prose and demo content/);
	assert.match(teacher.state.systemPrompt, /show a figure that closely resembles the source in the same teaching step/);
	assert.match(teacher.state.systemPrompt, /Make the figure dynamic or interactive with `demo` when motion or a control helps explain the point/);
	assert.doesNotMatch(teacher.state.systemPrompt, /manim/i);
	await teacher.prompt(wake.at(-1)!);
	assert.deepEqual(teacher.state.messages.flatMap(message => message.role === "toolResult" && message.toolName === "present_node" && !message.isError
		? [(message.details as { nodeId: string }).nodeId] : []), topics.map(node => node.id));
	assert.equal(teacher.state.messages.filter(message => message.role === "user").length, 1);
	assert.ok(!teacher.state.messages.some(message => message.role === "toolResult" && message.toolName === "quiz"));
	stores.jobStore.listJobs(id).forEach(job => stores.jobStore.updateJob(job.id, { delivery: { kind: "result", status: "delivered" } }));
	assert.equal((await deleteChatSession(id, "preserve-graph")).ok, true);
	assert.equal(stores.stackStore.get(id), null);
});

test("a recovered ready plan settles its title and wakes the teacher without rebuilding", async () => {
	const runner = createJobRunner({ ...stores, deliver: async () => {}, engineFor: () => assert.fail("The completed plan is already saved") });
	for (const title of ["Circuit Basics", undefined]) {
		const chat = stores.chatStore.createStackChat();
		stores.stackStore.create(chat.id, []);
		stores.stackStore.update(chat.id, stack => ({ ...stack, build: { status: "building" } }));
		assert.equal(stores.stackStore.publish(chat.id, {
			version: 1, lessonTitle: title, layers: [], nodes: [], links: [], auditFlags: [], orphanPassages: [],
		}, []), true);
		const job = stores.jobStore.createJob({ chatId: chat.id, kind: "stack-build", toolCallId: "recover-build", activity: "Naming the lesson" });
		await runner.runJob(job.id);
		assert.equal(stores.stackStore.get(chat.id)?.build.status, "ready");
		assert.equal(stores.chatStore.getChat(chat.id)?.title, title ?? "Untitled session");
		assert.equal(stores.chatStore.getChat(chat.id)?.pendingPlanTitle, undefined);
		assert.deepEqual(stores.jobStore.getJob(job.id)?.result, {});
	}
});

test("demo delivery finishes the overview and a grounded follow-up opens a Prediction card", async () => {
	const { buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
	const { projectView } = await import("../src/core/view.ts");
	const { teachSlides } = await import("../src/core/teach-slides.ts");
	const chat = stores.chatStore.createStackChat();
	stores.stackStore.create(chat.id, [{ source: { id: "elevator", kind: "markdown", title: "Elevator" }, bytes: Buffer.from("Elevator") }]);
	assert.ok(stores.stackStore.publish(chat.id, {
		version: 1, layers: [{ index: 0, name: "Overview", story: "Compare elevator motion." }], links: [], auditFlags: [], orphanPassages: [],
		nodes: [
			{ id: "elevator", layer: 0, parent: null, title: "Two elevators", summary: "Compare the motion.", topic: "elevator", passages: [] },
			{ id: "tides", layer: 0, parent: null, title: "Tides", summary: "Compare how the distance changes.", topic: "tides", passages: ["distance"] },
		],
	}, [{ id: "distance", sourceId: "elevator", text: "The vertical gap grows when the lower object moves down faster than the upper one.", locator: { headings: ["Tides"] } }]));
	const snapshot = stores.stackStore.snapshot(chat.id)!;
	const faux = createFauxCore({});
	const construct = (messages: Parameters<typeof projectView>[0]) => createStackAgent({
		snapshot, record: snapshot.stack, messages: [...messages], currentProgress: () => snapshot.progress,
	}, { ...stores, chatId: chat.id, spawn: () => {} }, { messages: [...messages], engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
	faux.setResponses([
		response("present_node", { nodeId: "elevator" }),
		response("demo", { title: "Two elevators", brief: "Switch elevator cases and scrub time to compare the two objects' separation." }),
		fauxAssistantMessage(fauxText("This should wait for the demo.")),
	]);
	const teacher = construct([]);
	const history = (agent: typeof teacher) => agent.state.messages.map((message, index) => ({ id: `example-${index}`, ...message })) as Parameters<typeof projectView>[0];
	await teacher.prompt(newUserMessage("Teach me the elevator example."));
	const [job] = stores.jobStore.listJobs(chat.id);
	assert.equal(job?.kind, "demo");
	assert.doesNotMatch(JSON.stringify(teacher.state.messages), /This should wait/);

	const artifact = buildSubagentSteer(job!, { title: "Two elevators", html: "<button>Switch elevator</button>", tested: true });
	assert.match(artifact.content, /prepare the remaining overview slides/);
	faux.setResponses([
		fauxAssistantMessage([]),
		response("present_node", { nodeId: "tides" }),
		response("demo", { title: "Tides", brief: "Scrub time to compare the distance between objects." }),
	]);
	const resumed = construct(history(teacher));
	await resumed.prompt(artifact);
	const finalJob = stores.jobStore.listJobs(chat.id).find(candidate => candidate.id !== job!.id);
	assert.equal(finalJob?.kind, "demo");
	const finalArtifact = buildSubagentSteer(finalJob!, { title: "Tides", html: "<button>Step time</button>", tested: true });
	faux.setResponses([fauxAssistantMessage([])]);
	const finished = construct(history(resumed));
	await finished.prompt(finalArtifact);
	const transcript = projectView(history(finished));
	const slides = teachSlides(transcript, true);
	const delivery = transcript.findIndex(message => message.id === artifact.id);
	assert.ok(delivery >= 0);
	assert.equal(slides.count, 2);
	assert.equal(slides.lastOverviewSlide, 1);
	assert.equal(slides.messages[delivery], 0);
	assert.equal(slides.messages.at(-1), 1);
	assert.equal(transcript.at(-1)?.id, finalArtifact.id);
	assert.equal(finished.state.messages.filter(message => message.role === "user").length, 1);
	assert.equal(danglingQuestionOf(history(finished)), null);

	const followUp = "I still don’t understand.";
	const input = {
		type: "predict", question: "If both objects move down at the same speed, what happens to the gap?",
		options: [{ label: "It stays the same", value: "same" }, { label: "It grows", value: "grows" }],
		correctAnswer: "same", explanation: "Their positions change by the same amount, so the difference stays the same.",
		nodeIds: ["tides"], passageIds: ["distance"], testGroup: "tides-follow-up", testGroupSize: 1,
	};
	faux.setResponses([
		response("quiz", input),
		response("stack_passages", { nodeIds: ["tides"] }),
		response("material_answer", { question: "When does the distance grow?", claim: "The gap increases if the lower object falls faster.", passageIds: ["distance"] }),
		response("classify_support", { decision: { basis: "direct", passageIds: ["distance"] } }),
		fauxAssistantMessage([fauxText("The gap is the difference between the two positions."), fauxToolCall("quiz", input, { id: "prediction" })], { stopReason: "toolUse" }),
	]);
	const repair = construct([...history(finished), newUserMessage(followUp)]);
	await repair.continue();
	const repairHistory = history(repair);
	const earlyQuiz = repairHistory.find(message => message.role === "toolResult" && message.toolName === "quiz" && message.isError);
	assert.match(JSON.stringify(earlyQuiz?.content), /call material_answer for this learner follow-up/);
	const savedRepair = repairHistory.filter(message => message.role !== "toolResult" || message.toolName !== "quiz" || message.details !== null || message.isError);
	assert.equal(pendingQuestionOf(savedRepair)?.toolCallId, "prediction");
});

test("a gap pauses on independently reviewable topics and saves only approved content outside the source map", async () => {
	const { GET, PUT } = await import("../app/api/chats/[id]/stack/supplements/[callId]/route.ts");
	const { createStackStore } = await import("../src/store/stacks.ts");
	const chat = stores.chatStore.createStackChat();
	const quote = "One index identifies a direction of momentum transport.";
	stores.stackStore.create(chat.id, [{ source: { id: "book", title: "Momentum.txt", kind: "text" }, bytes: Buffer.from(quote) }]);
	const top = { id: "tensor", title: "Tensor indices", summary: "Read two indices.", topic: "tensor", layer: 0, parent: null, passages: ["p"] };
	const flux = { ...top, id: "flux", title: "Momentum flux", layer: 1, parent: top.id };
	const normal = { ...flux, id: "normal", title: "Surface normals" };
	const map = { version: 1 as const, nodes: [top, flux, normal], layers: [
		{ index: 0, name: "Overview", story: "" }, { index: 1, name: "Details", story: "" },
	], links: [], orphanPassages: [], auditFlags: [] };
	assert.ok(stores.stackStore.publish(chat.id, map, [{ id: "p", sourceId: "book", locator: { headings: [] }, text: quote }]));
	const snapshot = stores.stackStore.snapshot(chat.id)!;
	const intro = response("present_node", { nodeId: top.id });
	const introCall = intro.content.find(part => part.type === "toolCall")!;
	const question = "What is the sheer stress component in T?";
	const messages: LhMessage[] = [newUserMessage("Teach this."), { ...intro, id: "intro" }, {
		role: "toolResult", id: "introduced", toolName: "present_node", toolCallId: introCall.id, isError: false,
		timestamp: Date.now(), content: [{ type: "text", text: "Opened." }], details: { nodeId: top.id, title: top.title, summary: top.summary },
	}, newUserMessage(question)];
	const proposals = [
		{ title: "Shear stress", summary: "Shear transfers momentum along a face.", connections: [
			{ id: top.id, explanation: "Shear is an off-diagonal spatial component of the tensor." },
			{ id: flux.id, explanation: "Shear measures the flux of tangential momentum." },
		] },
		{ title: "Surface traction", summary: "Traction gives the force per unit area on an oriented face.", connections: [{ id: flux.id, explanation: "Traction resolves momentum flux on a particular face." }] },
	];
	const callId = "proposal|native-id";
	const model = createFauxCore({});
	model.setResponses([
		response("stack_passages", { query: "shear" }), response("stack_passages", { nodeIds: [flux.id] }),
		fauxAssistantMessage([fauxToolCall("material_answer", { question: "How do tensor indices describe shear?", claim: proposals[0]!.summary, passageIds: ["p"] }, { id: callId })], { stopReason: "toolUse" }),
		context => {
			const raw = context.messages.at(-1)!.content;
			const check = JSON.parse(typeof raw === "string" ? raw : raw.find(part => part.type === "text")!.text);
			assert.equal(check.learnerQuestion, question);
			assert.deepEqual(check.excerpts, [{ passageId: "p", text: quote }]);
			return response("classify_support", { decision: { basis: "supplementary", proposals } });
		},
		fauxAssistantMessage(fauxText("This must wait for the review.")),
	]);
	const agent = createStackAgent({ snapshot, record: snapshot.stack, messages, currentProgress: () => snapshot.progress },
		{ ...stores, chatId: chat.id, spawn: () => {} }, { messages, engine: { model: model.getModel(), streamFn: model.streamSimple } });
	await agent.continue();
	const history = agent.state.messages.filter(message => (message as { role: string }).role !== "system")
		.map((message, index) => ({ id: `saved-${index}`, ...message })) as LhMessage[];
	const result = history.at(-1);
	assert.ok(result?.role === "toolResult" && !result.isError && result.toolCallId === callId);
	const card = result.details as unknown as StackAnswerCard;
	assert.equal(card.fromMaterial, false);
	assert.deepEqual(card.passages, []);
	assert.deepEqual(slideSupplementProposals(card).map(item => item.relatedNodes.map(node => node.id)), [[top.id, flux.id], [flux.id]]);
	assert.equal(slideSupplementProposals(card)[0]?.relatedNodes[1]?.explanation, proposals[0]!.connections[1]!.explanation);
	assert.equal(needsContinuation(history), false);
	stores.chatStore.saveMessages(chat.id, history);
	const ctx = { params: Promise.resolve({ id: chat.id, callId }) };
	const url = "http://localhost/stack/supplements/review?index=";
	const get = async (i: number) => (await GET(new Request(url + i), ctx)).json();
	const put = (i: number, body?: unknown) => PUT(new Request(url + i, { method: "PUT", body: JSON.stringify(body) }), ctx);
	assert.equal((await get(0)).state, "available");
	assert.equal((await get(1)).state, "available");
	assert.equal((await put(0)).status, 400);
	assert.equal((await put(0, { decision: "approve", title: "Title only" })).status, 400);
	assert.equal((await put(9, { decision: "decline" })).status, 404);
	assert.equal((await (await put(1, { decision: "decline" })).json()).state, "declined");
	assert.deepEqual(approvedSupplements(stores.stackStore.get(chat.id)!), []);
	const edit = { decision: "approve", title: "Tangential stress", summary: "The component $T^{yx}$ is the flux of y-momentum across an x-normal face." };
	const added = await (await put(0, { ...edit, relatedNodeIds: ["forged"] })).json();
	assert.equal(added.state, "added");
	assert.deepEqual(added.node, { id: added.node.id, title: edit.title, summary: edit.summary, relatedNodeIds: [top.id, flux.id] });
	assert.deepEqual(await (await put(0, { ...edit, title: "A stale second edit" })).json(), added);
	assert.equal((await (await put(1, edit)).json()).state, "declined");
	assert.deepEqual(await get(0), added);
	const reopened = createStackStore(join(directory, "stacks")).snapshot(chat.id)!;
	assert.deepEqual(reopened.map, map);
	assert.deepEqual(approvedSupplements(reopened.stack), [added.node]);
	assert.deepEqual(reopened.progress.lit, {});
	assert.equal(reopened.stack.supplementReviews?.length, 2);

	const nextId = "additional-connection";
	const nextCall = fauxAssistantMessage([fauxToolCall("material_answer", { question: "Which face?", claim: edit.summary, passageIds: [] }, { id: nextId })], { stopReason: "toolUse" });
	stores.chatStore.saveMessages(chat.id, [...history, newUserMessage("Which face?"), { ...nextCall, id: "next-call" }, {
		...result, id: "next-card", toolCallId: nextId, details: { question: "Which face?", fromMaterial: false, passages: [],
			supplements: [{ title: edit.title, summary: edit.summary, relatedNodes: [{ id: normal.id, title: normal.title, explanation: "The face normal selects the second tensor index." }] }] },
	}]);
	const nextContext = { params: Promise.resolve({ id: chat.id, callId: nextId }) };
	assert.equal((await (await GET(new Request(url + 0), nextContext)).json()).state, "available");
	const linked = await (await PUT(new Request(url + 0, { method: "PUT", body: JSON.stringify(edit) }), nextContext)).json();
	assert.equal(linked.node.id, added.node.id);
	assert.deepEqual(linked.node.relatedNodeIds, [top.id, flux.id, normal.id]);
	assert.deepEqual(linked.node.connectionNotes, { [normal.id]: "The face normal selects the second tensor index." });
	assert.equal(approvedSupplements(stores.stackStore.get(chat.id)!).length, 1);
	const { DELETE } = await import("../app/api/chats/[id]/stack/nodes/[nodeId]/route.ts");
	const savedLesson = stores.chatStore.getChat(chat.id)!.messages;
	const remove = () => DELETE(new Request("http://localhost/stack/nodes", { method: "DELETE" }),
		{ params: Promise.resolve({ id: chat.id, nodeId: linked.node.id }) });
	assert.equal((await remove()).status, 204);
	assert.equal((await remove()).status, 204);
	assert.deepEqual(approvedSupplements(stores.stackStore.get(chat.id)!), []);
	assert.equal((await get(0)).state, "removed");
	assert.equal((await (await GET(new Request(url + 0), nextContext)).json()).state, "removed");
	assert.equal((await (await put(0, edit)).json()).state, "removed");
	assert.equal((await get(1)).state, "declined");
	assert.deepEqual(stores.chatStore.getChat(chat.id)!.messages, savedLesson);
});

test("existing supplementary links generate once per pair, retry a summary-only reply, and survive reopening", async () => {
	const { createStackStore } = await import("../src/store/stacks.ts");
	const { supplementConnectionResponse } = await import("../src/server/supplement-connections.ts");
	const { POST } = await import("../app/api/chats/[id]/stack/connections/route.ts");
	const chat = stores.chatStore.createStackChat();
	const root = { id: "flux", title: "Momentum flux", summary: "Momentum crosses surfaces.", topic: "flux", layer: 0, parent: null, passages: [] };
	const normal = { ...root, id: "surface", title: "Surface normal", summary: "A normal specifies the orientation of a face." };
	const shear = { id: "shear", title: "Shear stress", summary: "A tangential force acts on the surface." };
	const legacy = { id: "legacy", title: "Traction", parentId: root.id, summary: "Force per unit area on a face." };
	stores.stackStore.create(chat.id, [{ source: { id: "book", title: "Notes", kind: "text" }, bytes: Buffer.from("Notes") }]);
	stores.stackStore.publish(chat.id, { version: 1, layers: [{ index: 0, name: "Topics", story: "" }], nodes: [root, normal],
		links: [], orphanPassages: [], auditFlags: [] }, []);
	stores.stackStore.update(chat.id, stack => ({ ...stack, supplements: [legacy, { ...shear, relatedNodeIds: [root.id, normal.id] }] }));
	const model = createFauxCore({});
	let admissions = 0;
	const engineFor = async () => { admissions++; return { model: model.getModel(), streamFn: model.streamSimple }; };
	const explain = (id: string, topic: string) => supplementConnectionResponse(chat.id, id, topic, engineFor);
	const route = (supplementId: string, nodeId: string) => POST(new Request("http://localhost/stack/connections", {
		method: "POST", body: JSON.stringify({ supplementId, nodeId }),
	}), { params: Promise.resolve({ id: chat.id }) });
	assert.equal((await route(legacy.id, normal.id)).status, 404);
	const fluxNote = "Shear is the flux of tangential momentum across the surface.";
	const normalNote = "The normal chooses the face; shear is the component of the force perpendicular to that normal.";
	const pendingFlux = Promise.withResolvers<void>();
	model.setResponses([
		async context => {
			const input = context.messages.at(-1)!.content;
			assert.deepEqual(JSON.parse(typeof input === "string" ? input : input.find(part => part.type === "text")!.text),
				{ mainTopic: { title: root.title, summary: root.summary }, supplementaryMaterial: { title: shear.title, summary: shear.summary }, excerpts: [] });
			await pendingFlux.promise;
			return fauxAssistantMessage(fluxNote);
		},
		fauxAssistantMessage(shear.summary),
		fauxAssistantMessage(normalNote),
		fauxAssistantMessage("The tangential traction equals the tangential momentum flux through this face."),
	]);
	const first = explain(shear.id, root.id);
	const duplicate = explain(shear.id, root.id);
	pendingFlux.resolve();
	for (const res of await Promise.all([first, duplicate])) assert.deepEqual(await res.json(), { explanation: fluxNote });
	assert.equal(admissions, 1);
	assert.equal((await explain(shear.id, normal.id)).status, 502);
	assert.equal(approvedSupplements(stores.stackStore.get(chat.id)!)[1]?.connectionNotes?.[normal.id], undefined);
	assert.deepEqual(await (await explain(shear.id, normal.id)).json(), { explanation: normalNote });
	assert.equal((await explain(legacy.id, root.id)).status, 200);
	const fromDisk = approvedSupplements(createStackStore(join(directory, "stacks")).get(chat.id)!);
	assert.deepEqual(fromDisk[1]?.connectionNotes, { [root.id]: fluxNote, [normal.id]: normalNote });
	assert.deepEqual(fromDisk[0]?.relatedNodeIds, [root.id]);
	assert.ok(fromDisk[0]?.connectionNotes?.[root.id]);
	assert.deepEqual(await (await route(shear.id, root.id)).json(), { explanation: fluxNote });
});

test("saved main-stack links explain each child in its parent's context and preserve sibling notes", async () => {
	const { parentConnectionResponse } = await import("../src/server/stack-connections.ts");
	const { createStackStore } = await import("../src/store/stacks.ts");
	const { POST } = await import("../app/api/chats/[id]/stack/connections/route.ts");
	const { id } = stores.chatStore.createStackChat();
	const parent = { id: "balance", title: "Momentum balance", summary: "Account for changes of momentum.", topic: "balance", layer: 0, parent: null, passages: ["p"] };
	const child = { ...parent, id: "flux", title: "Flux", summary: "Momentum crosses a surface.", layer: 1, parent: parent.id, passages: ["c"] };
	const sibling = { ...child, id: "density", title: "Density", summary: "Momentum per unit volume.", parentConnection: "Momentum per unit volume." };
	const authored = { ...child, id: "force", title: "Force", parentConnection: "A force supplies momentum to the balance." };
	const note = "Flux gives the term in the balance for momentum that leaves through the surface.";
	const siblingNote = "Integrating density gives the momentum stored inside the volume.";
	stores.stackStore.create(id, [{ source: { id: "book", title: "Notes", kind: "text" }, bytes: Buffer.from("Notes") }]);
	stores.stackStore.publish(id, { version: 1, nodes: [parent, child, sibling, authored], layers: [
		{ index: 0, name: "Overview", story: "" }, { index: 1, name: "Detail", story: "" },
	], links: [], orphanPassages: [], auditFlags: [] }, [
		{ id: "p", sourceId: "book", locator: { headings: [] }, text: "Parent evidence" },
		{ id: "c", sourceId: "book", locator: { headings: [] }, text: "Child evidence" },
	]);
	const route = (parentId: string, childId: string) => POST(new Request("http://localhost/stack/connections", {
		method: "POST", body: JSON.stringify({ parentId, childId }),
	}), { params: Promise.resolve({ id }) });
	assert.equal((await route(child.id, parent.id)).status, 404);
	assert.equal((await route(sibling.id, child.id)).status, 404);
	assert.deepEqual(await (await route(parent.id, authored.id)).json(), { explanation: authored.parentConnection });
	const model = createFauxCore({});
	let admissions = 0;
	const explain = (childId: string) => parentConnectionResponse(id, parent.id, childId, async () => {
		admissions++;
		return { model: model.getModel(), streamFn: model.streamSimple };
	});
	const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	model.setResponses([
		fauxAssistantMessage(child.summary),
		async context => {
			const input = context.messages.at(-1)!.content;
			assert.deepEqual(JSON.parse(typeof input === "string" ? input : input.find(part => part.type === "text")!.text), {
				parent: { title: parent.title, summary: parent.summary, excerpts: ["Parent evidence"] },
				child: { title: child.title, summary: child.summary, excerpts: ["Child evidence"] },
			});
			started.resolve();
			await release.promise;
			return fauxAssistantMessage(note);
		},
		fauxAssistantMessage(siblingNote),
	]);
	assert.equal((await explain(child.id)).status, 502);
	assert.equal(stores.stackStore.map(id)?.nodes[1]?.parentConnection, undefined);
	const first = explain(child.id);
	const duplicate = explain(child.id);
	await started.promise;
	try { assert.deepEqual(await (await explain(sibling.id)).json(), { explanation: siblingNote }); }
	finally { release.resolve(); }
	for (const response of await Promise.all([first, duplicate])) assert.deepEqual(await response.json(), { explanation: note });
	assert.equal(admissions, 3);
	assert.deepEqual(createStackStore(join(directory, "stacks")).map(id)?.nodes.map(n => n.parentConnection),
		[undefined, note, siblingNote, authored.parentConnection]);
	assert.deepEqual(await (await route(parent.id, child.id)).json(), { explanation: note });
});

test("reopening a saved reference choice retires the question and schedules automatic selection once", t => {
	const chat = stores.chatStore.createStackChat();
	const intention = { question: "How does current flow?", outcome: "Explain a closed circuit" };
	const candidates = [{ id: "old_reference", title: "Circuits", url: "https://example.org/circuits", kind: "article", why: "An introduction." }];
	stores.stackStore.create(chat.id, []);
	stores.stackStore.update(chat.id, stack => ({ ...stack, intention, candidates, scoutAttempt: "v1", build: { status: "approval" } }));
	const oldJob = stores.jobStore.createJob({ chatId: chat.id, kind: "source-scout", toolCallId: "source-scout_v1", activity: "Finished" });
	stores.jobStore.updateJob(oldJob.id, { status: "done" });
	stores.chatStore.saveMessages(chat.id, [newUserMessage(intention.question), {
		...response("propose_sources", { candidates }), id: "legacy_choice",
	}]);
	const saved = stores.chatStore.getChat(chat.id)!;
	assert.equal(danglingQuestionOf(saved.messages)?.tool, "propose_sources");
	assert.equal(pendingQuestionOf(saved.messages), null);
	const original = jobRunner.runJob;
	const started: string[] = [];
	jobRunner.runJob = async id => { started.push(id); };
	t.after(() => { jobRunner.runJob = original; });

	const resumed = activateTeachingStack(saved);
	assert.deepEqual(resumed.messages.slice(0, 2), saved.messages);
	assert.equal(danglingQuestionOf(resumed.messages), null);
	assert.equal(endsInDismissal(resumed.messages), false);
	assert.equal(stores.stackStore.get(chat.id)?.build.status, "scouting");
	assert.deepEqual(stores.stackStore.get(chat.id)?.intention, intention);
	assert.deepEqual(activateTeachingStack(resumed), resumed);
	assert.equal(started.length, 1);
	assert.notEqual(started[0], oldJob.id);
	assert.equal(stores.jobStore.getJob(started[0]!)?.kind, "source-scout");
});

test("an unreadable reference produces a preparation failure without a build", async t => {
	const chat = stores.chatStore.createStackChat();
	stores.stackStore.create(chat.id, []);
	stores.stackStore.update(chat.id, stack => ({
		...stack, intention: { question: "What is current?", outcome: "Define current" }, build: { status: "scouting" },
	}));
	const source = { title: "Circuit Basics", url: "https://example.org/circuits", kind: "article", why: "Relevant introduction" };
	safeFetchOverride.current = async () => new Response(null, { status: 404 });
	t.after(() => { safeFetchOverride.current = undefined; });
	const engine = createFauxCore({});
	engine.setResponses([
		response("verify_source", { url: source.url }),
		response("submit_stack_source", source),
		fauxAssistantMessage(fauxText("No readable references found.")),
	]);
	const wakes: string[] = [];
	const runner = createJobRunner({
		...stores,
		deliver: async marker => { wakes.push(marker.content); },
		engineFor: role => {
			assert.equal(role, "researcher");
			return { model: engine.getModel(), streamFn: engine.streamSimple };
		},
	});
	const job = stores.jobStore.createJob({ chatId: chat.id, kind: "source-scout", toolCallId: "unreadable-reference", activity: "Choosing" });
	await runner.runJob(job.id);
	assert.equal(stores.stackStore.get(chat.id)?.build.status, "failed");
	assert.equal(stores.stackStore.snapshot(chat.id), null);
	assert.equal(stores.jobStore.listJobs(chat.id).length, 1);
	assert.match(wakes[0]!, /No suitable readable reference/);
});

test("retirement deletes recorded Practice and 2D plan sessions", async () => {
	const practice = stores.chatStore.createChat("Old practice", "practice");
	const planar = stores.chatStore.createChat("Old plan");
	stores.chatStore.saveTree(planar.id, { version: 1, nodes: [], edges: [] });
	const probe = stores.chatStore.createChat("Unplanned transcript");
	await removeRetiredSessions();
	assert.equal(stores.chatStore.getChat(practice.id), null);
	assert.equal(stores.chatStore.getChat(planar.id), null);
	assert.ok(stores.chatStore.getChat(probe.id));
});

test("a saved passive session resumes teaching without an unfinished diagnostic question", () => {
	const chat = stores.chatStore.createChat("Circuits", undefined, "passive");
	stores.stackStore.create(chat.id, []);
	const opening = newUserMessage("Teach me circuits.");
	const diagnostic = {
		...fauxAssistantMessage([fauxToolCall("ask_user_question", { question: "What concepts do you already know?" }, { id: "diagnostic" })], { stopReason: "toolUse" }),
		id: "diagnostic_turn",
	};
	stores.chatStore.saveMessages(chat.id, [opening, diagnostic]);
	const before = stores.chatStore.getChat(chat.id)!;
	assert.equal(danglingQuestionOf(before.messages)?.toolCallId, "diagnostic");
	const upgraded = activateTeachingStack(before);
	assert.equal(upgraded.stack, true);
	assert.equal(upgraded.stackMode, undefined);
	assert.deepEqual(upgraded.messages.slice(0, 2), before.messages);
	assert.equal(danglingQuestionOf(upgraded.messages), null);
	assert.equal(endsInDismissal(upgraded.messages), false);
	assert.deepEqual(stores.chatStore.getChat(chat.id), upgraded);
	assert.deepEqual(activateTeachingStack(upgraded).messages, upgraded.messages);
});

test("upgrading a teaching session keeps its current stack check", () => {
	const chat = stores.chatStore.createChat("Circuits", undefined, "passive");
	const stack = stores.stackStore.create(chat.id, []);
	const presented = {
		...response("present_node", { nodeId: "current" }), id: "presentation",
	};
	const call = presented.content.find(part => part.type === "toolCall")!;
	const result = {
		id: "presented", role: "toolResult" as const, toolName: "present_node", toolCallId: call.id,
		content: [{ type: "text" as const, text: "Presented current" }], timestamp: Date.now(), isError: false,
	};
	const check = { ...response("ask_user_question", { question: "Why are closed paths necessary for current?" }), id: "check" };
	stores.chatStore.saveMessages(chat.id, [newUserMessage("Teach me about circuits"), presented, result, check]);
	const saved = stores.chatStore.getChat(chat.id)!;
	const upgraded = activateTeachingStack(saved);
	assert.equal(upgraded.stack, true);
	assert.deepEqual(upgraded.messages, saved.messages);
	assert.equal(danglingQuestionOf(upgraded.messages)?.tool, "ask_user_question");
	assert.deepEqual(stores.stackStore.get(chat.id), stack);
});

test("stack delivery wakes the teacher only after the opening message, without a probe handoff", async () => {
	const { buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
	const { deliverJobResult, setTurnRunner, settleSteers } = await import("../src/server/jobs.ts");
	const chat = stores.chatStore.createChat("An attached lesson", undefined, true);
	const job = stores.jobStore.createJob({ chatId: chat.id, kind: "stack-build", toolCallId: "build", activity: "Ready" });
	const result = {};
	stores.jobStore.updateJob(job.id, { result, delivery: { status: "pending", kind: "result" } });
	let wakes = 0;
	setTurnRunner(async (chatId, input) => {
		assert.equal(chatId, chat.id);
		assert.ok(input.type === "steers");
		const record = stores.chatStore.getChat(chatId)!;
		assert.ok(record.messages.some(message => message.role === "user"));
		stores.chatStore.saveMessages(chatId, [...record.messages, ...input.steers]);
		wakes++;
		return 200;
	});
	const delivery = deliverJobResult(buildSubagentSteer(job, result));
	await new Promise(resolve => setTimeout(resolve, 850));
	assert.equal(wakes, 0);
	stores.chatStore.saveMessages(chat.id, [newUserMessage("Teach me this material.")]);
	settleSteers(chat.id, []);
	await delivery;
	assert.equal(wakes, 1);
	assert.equal(stores.jobStore.getJob(job.id)?.delivery?.status, "delivered");
});
