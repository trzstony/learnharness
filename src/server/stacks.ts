import { randomUUID } from "node:crypto";
import { isJobLive } from "../agent/subagents/aborts.ts";
import { ensureStackJob } from "../agent/subagents/runner.ts";
import { approvedSupplements, slideSupplementProposals, type StackAnswerCard, SUPPLEMENT_CONTENT_LIMIT, SUPPLEMENT_TITLE_LIMIT, type StackFile, type StackRecord,
	type SupplementContent, type SupplementNode, type SupplementReview, type SupplementStatus } from "../core/stacks.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { hasProbeDone, newAnswerResult, pluginQuestionCallsOf, probeDoneResultIds, questionCallsOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { parseProbeDoneInput, parseQuestionInput } from "../core/tool-parts.ts";
import { toolQuestionKind } from "../core/pending.ts";
import { dismissedAnswer, type QuestionAnswerData } from "../core/question-core.ts";
import { emit } from "../core/events.ts";
import { parseLearningIntention } from "../core/stack-source-question.ts";
import { saveTeachingStack } from "../store/chats.ts";
import { jobRunner } from "./chat-handler.ts";
import { compactionInFlight } from "./compaction.ts";
import { retirePluginProbe } from "./plugin-questions.ts";
import { readLegacyStackFiles } from "./stack-attachments.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

function probeInput(record: ChatRecord) {
	const done = probeDoneResultIds(record.messages);
	const callIds = new Set(record.messages.flatMap(message => message.role === "toolResult" && done.has(message.id) ? [message.toolCallId] : []));
	for (const message of record.messages) {
		if (message.role !== "assistant") continue;
		for (const call of message.content) {
			if (call.type !== "toolCall" || !callIds.has(call.id)) continue;
			const input = parseProbeDoneInput(call.arguments);
			if (input) return { id: call.id, ...input };
		}
	}
}

function latestLegacySourceAnswer(record: ChatRecord) {
	return record.messages.findLast(message => message.role === "toolResult" && message.toolName === "propose_sources" && !message.isError && Boolean(message.details));
}

/** Reopen saved sessions in the current flow, closing obsolete questions. */
export function activateTeachingStack(record: ChatRecord): ChatRecord {
	const existing = stores.stackStore.get(record.id);
	if (isTurnRunning(record.id) || compactionInFlight(record.id)) return record;
	const calls = questionCallsOf(record.messages);
	const waitingForChoice = existing?.build.status === "approval";
	if (record.stack && existing && !waitingForChoice && !calls.some(call => call.tool === "propose_sources")) return record;
	if (!existing) {
		const opening = record.messages.find(message => message.role === "user");
		const content = opening?.content;
		const text = typeof content === "string" ? content : content?.flatMap(block =>
			block.type === "text" ? [block.text] : []).join("\n") ?? "";
		let files: StackFile[] = [];
		try { files = readLegacyStackFiles(text); }
		catch { /* Historical paths may no longer be readable. Search for a reference. */ }
		stores.stackStore.create(record.id, files);
	}
	const probePending = !record.stack && !hasProbeDone(record.messages) && phaseAt3Lh(record.messages, undefined, true) !== "teach";
	const cancelled = calls.flatMap(call => {
		const sourceChoice = call.tool === "propose_sources";
		if (!sourceChoice && (record.stack || (!probePending && call.tool !== "probe" && call.tool !== "recall"))) return [];
		const parsed = parseQuestionInput(call.tool, call.input);
		const answer = dismissedAnswer(toolQuestionKind(call.tool), parsed?.question ?? "");
		const result = newAnswerResult(call.toolCallId, call.tool, sourceChoice ? answer : { ...answer, retiredProbe: true });
		const text = sourceChoice ? "The app now chooses a reference automatically."
			: "The host closed this diagnostic question when the probing stage was retired.";
		return [{
			...result, content: [{ type: "text" as const, text }],
		}];
	});
	const pluginCancelled = record.stack ? [] : pluginQuestionCallsOf(record.messages).flatMap(call =>
		call.status === "answerable" && call.snapshot?.variant === "probe" ? [retirePluginProbe(call.snapshot)] : []);
	const changed = cancelled.length > 0 || pluginCancelled.length > 0;
	const upgraded = changed || !record.stack ? saveTeachingStack({ ...record, messages: [...record.messages, ...cancelled, ...pluginCancelled] }) : record;
	if (changed) emit("record-changed", { chatId: record.id });
	if (waitingForChoice) syncStackWork(upgraded);
	return upgraded;
}

export function syncStackWork(record: ChatRecord): StackRecord | null {
	const store = stores.stackStore;
	let stack = store.get(record.id);
	if (!stack) return null;
	if (stack.source === "framework" && stack.build.status === "waiting") {
		const result = record.messages.findLast(message => message.role === "toolResult" &&
			message.toolName === "set_learning_intention" && !message.isError);
		const savedGoal = result?.role === "toolResult" && parseLearningIntention(result.details);
		const legacy = savedGoal ? undefined : probeInput(record);
		const intention = savedGoal || legacy?.intention;
		if (intention) stack = store.update(record.id, value => ({
			...value, intention, scoutAttempt: result?.role === "toolResult" ? result.toolCallId : legacy?.id, build: { status: "scouting" },
		}));
	}
	if (stack?.build.status === "approval") {
		const previous = latestLegacySourceAnswer(record);
		const answer = previous?.role === "toolResult" && previous.toolCallId !== stack.scoutAttempt ? previous : undefined;
		const data = answer?.details as unknown as QuestionAnswerData | undefined;
		const accepted = new Set(!data?.dismissed && Array.isArray(data?.answers) ? data.answers.map(option => option.value) : []);
		const sources = stack.candidates?.filter(source => accepted.has(source.id)) ?? [];
		if (answer && sources.length > 0 && sources.length === accepted.size) {
			stack = store.update(record.id, value => ({
				...value, sources, candidates: undefined, scoutAttempt: answer.toolCallId, build: { status: "building" },
			}));
		} else {
			const hint = !data?.dismissed && typeof data?.other === "string" ? data.other.trim() : undefined;
			stack = store.update(record.id, value => ({
				...value, scoutAttempt: randomUUID(), scoutHint: hint || value.scoutHint, build: { status: "scouting" },
			}));
		}
	}
	const job = stack && ensureStackJob(stores.jobStore, record.id, stack);
	if (job?.status === "running" && !isJobLive(job.id)) void jobRunner.runJob(job.id).catch(console.error);
	return stack;
}

export function retryStackWork(record: ChatRecord): StackRecord | null {
	const store = stores.stackStore;
	const stack = store.get(record.id);
	if (stack?.build.status !== "failed" || (!stack.sources.length && !stack.intention)) return stack;
	store.update(record.id, value => ({
		...value,
		scoutAttempt: randomUUID(),
		build: { status: value.sources.length ? "building" : "scouting" },
	}));
	emit("record-changed", { chatId: record.id });
	return syncStackWork(record);
}

function readSupplementReview(input: unknown): SupplementReview | null {
	if (!input || typeof input !== "object" || !("decision" in input)) return null;
	if (input.decision === "decline") return { decision: "decline" };
	if (input.decision !== "approve" || !("title" in input) || typeof input.title !== "string"
		|| !("summary" in input) || typeof input.summary !== "string") return null;
	const title = input.title.trim(), summary = input.summary.trim();
	return title && title.length <= SUPPLEMENT_TITLE_LIMIT && summary && summary.length <= SUPPLEMENT_CONTENT_LIMIT
		? { decision: "approve", title, summary } : null;
}

function matchingSupplement(nodes: SupplementNode[], content: SupplementContent) {
	return nodes.find(node => node.title === content.title && node.summary === content.summary);
}

export function deleteStackNode(chatId: string, nodeId: string): Response {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(nodeId)) return Response.json({ error: "Invalid node ID." }, { status: 400 });
	try {
		if (!stores.stackStore.deleteNode(chatId, nodeId)) return Response.json({ error: "Stack not found." }, { status: 404 });
	} catch (error) {
		console.error(`[chat ${chatId}] Could not delete stack node:`, error);
		return Response.json({ error: "Could not delete the node. Try again." }, { status: 500 });
	}
	emit("record-changed", { chatId });
	return new Response(null, { status: 204 });
}

export function stackSupplementResponse(chatId: string, callId: string, index: number, input?: unknown): Response {
	if (!Number.isSafeInteger(index) || index < 0) return Response.json({ error: "Invalid proposal index." }, { status: 400 });
	const stack = stores.stackStore.get(chatId);
	if (!stack) return Response.json({ error: "Stack not found." }, { status: 404 });
	const result = stores.chatStore.getChat(chatId)?.messages.find(message =>
		message.role === "toolResult" && message.toolCallId === callId && message.toolName === "material_answer" && !message.isError);
	const card = result?.role === "toolResult" ? result.details as unknown as StackAnswerCard | undefined : undefined;
	const proposal = card && slideSupplementProposals(card)[index];
	if (!proposal) {
		if (!result && input === undefined && isTurnRunning(chatId)) return Response.json({ state: "pending" });
		return Response.json({ error: "This slide has no such supplementary proposal." }, { status: 404 });
	}
	const related = proposal.relatedNodes.map(node => node.id).filter(id => !stack.removedNodeIds?.includes(id));
	const status = (record: StackRecord): SupplementStatus => {
		const review = record.supplementReviews?.find(item => item.callId === callId && item.index === index);
		if (review?.removed) return { state: "removed" };
		if (review?.nodeId === null) return { state: "declined" };
		const nodes = approvedSupplements(record);
		const node = review ? nodes.find(node => node.id === review.nodeId) : matchingSupplement(nodes, proposal);
		return node && related.every(id => node.relatedNodeIds.includes(id)) ? { state: "added", node } : { state: "available" };
	};
	if (input === undefined) return Response.json(status(stack));
	const review = readSupplementReview(input);
	if (!review) return Response.json({ error: "Approve a topic and its content, or decline the proposal." }, { status: 400 });
	const existing = status(stack);
	if (existing.state !== "available") return Response.json(existing);
	if (review.decision === "approve") {
		const map = stores.stackStore.map(chatId);
		if (!related.length || !map || !related.every(id => map.nodes.some(node => node.id === id))) {
			return Response.json({ error: "A connected topic is unavailable. Reopen the map and try again." }, { status: 409 });
		}
	}
	// Save the decision and the exact approved text together. Retries and other windows read the same outcome.
	const updated = stores.stackStore.update(chatId, current => {
		if (status(current).state !== "available") return current;
		let supplements = current.supplements;
		let nodeId: string | null = null;
		if (review.decision === "approve") {
			const match = matchingSupplement(approvedSupplements(current), review);
			nodeId = match?.id ?? `node_${randomUUID()}`;
			const notes = { ...match?.connectionNotes };
			if (review.title === proposal.title && review.summary === proposal.summary) {
				for (const link of proposal.relatedNodes) if (related.includes(link.id) && link.explanation?.trim()) notes[link.id] = link.explanation;
			}
			const node = { id: nodeId, title: review.title, summary: review.summary,
				...(Object.keys(notes).length > 0 && { connectionNotes: notes }),
				relatedNodeIds: [...new Set([...(match?.relatedNodeIds ?? []), ...related])] };
			supplements = match ? supplements!.map(item => item.id === match.id ? node : item) : [...(supplements ?? []), node];
		}
		return { ...current, supplements, supplementReviews: [...(current.supplementReviews ?? []), { callId, index, nodeId }] };
	});
	if (!updated) return Response.json({ error: "Could not save this review." }, { status: 409 });
	emit("record-changed", { chatId });
	return Response.json(status(updated));
}
