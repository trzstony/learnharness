/** Temporary Ask conversations. Follow-ups live in memory while the panel
 * is open, and never become part of the saved lesson. */
import { emit } from "../core/events.ts";
import type { Usage } from "@earendil-works/pi-ai";
import type { CallUsage, ChatRecord, SideChatMessage, SideChatThread } from "../core/contracts.ts";
import type { SearchProvider } from "../core/search.ts";
import type { ChatStore } from "../core/ports.ts";
import { failedOutputCallIds, newMessageId, userFacingTextOf } from "../core/native-messages.ts";
import {
	newSideQuestion, newSideThread, sideSegmentId, sideChatLessonDocument,
	sideChatModelTurns, sideMaterialSegmentId, sideThreadAwaitsAnswer, SIDE_QUOTE_MAX_CHARS, type SideAskInput,
} from "../core/side-chat.ts";
import type { StackSource } from "../core/stacks.ts";
import { collectCitations } from "../core/citations.ts";
import { COMPACTION_RESERVE_TOKENS } from "../core/compaction.ts";
import { resolveSideQuestionSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../core/settings.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { composeSideChatInstructions, streamSideAnswer, type SideAnswerResult } from "../agent/side-chat.ts";
import { findYouTubeClip } from "../agent/subagents/youtube-finder.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { awaitCompaction } from "./compaction.ts";
import { searchProvider } from "./search.ts";
import { stackNoteContext } from "./stack-notes.ts";

export type SideStreamEvent =
	| { type: "thread"; thread: SideChatThread }
	| { type: "text"; text: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "error"; error: string };
type SideEngine = PiEngine & { sideUsageAdmitted?: () => boolean };
export interface SideChatDeps {
	chatStore: ChatStore;
	engineFor: (record: ChatRecord) => Promise<SideEngine | Response>;
	instructions: () => string;
	beforeAsk?: (chatId: string) => Promise<void>;
	searchProvider?: () => SearchProvider | null;
	materialSource?: (chatId: string, sourceId: string) => StackSource | undefined;
	stackNote?: (chatId: string, key: string) => string | undefined;
}
interface SideRun {
	controller: AbortController;
	text: string;
	answerId: string;
	model: string;
	updatedAt: string;
	operationId?: string;
	listeners: Set<(event: SideStreamEvent) => void>;
	settled: Promise<void>;
}
export interface SideChatService {
	list(chatId: string): { threads: SideChatThread[]; answering: Record<string, string> } | null;
	ask(chatId: string, input: SideAskInput, signal?: AbortSignal): Promise<Response>;
	watch(chatId: string, threadId: string): Response;
	/** Temporary snapshots, including current streamed text. */
	snapshot(chatId: string): SideChatThread[];
	setOpen(chatId: string, threadId: string, open: boolean): SideChatThread | "unknown-chat" | "unknown-thread";
	discard(chatId: string, threadId: string): void;
	stop(chatId: string, threadId: string): boolean;
	stopAll(chatId: string): void;
	settled(chatId: string, threadId: string): Promise<void>;
}
const runKey = (chatId: string, threadId: string) => `${chatId}\u0000${threadId}`;
const encoder = new TextEncoder();
const IDLE_TIMEOUT = 30 * 60_000;
const CLOSED_TIMEOUT = 2 * 60_000;
const newMemory = () => ({ threads: new Map<string, SideChatThread>(), runs: new Map<string, SideRun>(),
	timers: new Map<string, ReturnType<typeof setTimeout>>(), closed: new Set<string>() });

export function createSideChatService(deps: SideChatDeps, { threads, runs, timers, closed } = newMemory()): SideChatService {
	const announce = (chatId: string) => emit("side-chats-changed", { chatId });
	const threadsFor = (chatId: string) => [...threads].filter(([key]) => key.startsWith(`${chatId}\u0000`)).map(([, thread]) => thread);
	const cancelTimer = (key: string) => { clearTimeout(timers.get(key)); timers.delete(key); };
	const refreshExpiry = (chatId: string, threadId: string) => {
		const key = runKey(chatId, threadId);
		cancelTimer(key);
		timers.set(key, setTimeout(() => discard(chatId, threadId), IDLE_TIMEOUT).unref());
	};

	function list(chatId: string) {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return null;
		const answering: Record<string, string> = {};
		const active = threadsFor(chatId);
		for (const thread of active) {
			const run = runs.get(runKey(chatId, thread.id));
			if (run) answering[thread.id] = run.text;
		}
		return { threads: active, answering };
	}

	function responseFor(chatId: string, thread: SideChatThread, run?: SideRun): Response {
		let detach = () => {};
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				let closed = false;
				const write = (event: SideStreamEvent) => {
					if (!closed) { try { stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { closed = true; } }
				};
				const close = () => {
					if (closed) return;
					closed = true;
					try { stream.close(); } catch { /* detached view */ }
				};
				const listener = (event: SideStreamEvent) => {
					write(event);
					if (event.type === "done" || event.type === "error") { run?.listeners.delete(listener); close(); }
				};
				write({ type: "thread", thread });
				if (!run) { write({ type: "done", thread }); close(); return; }
				write({ type: "text", text: run.text });
				run.listeners.add(listener);
				detach = () => { closed = true; run.listeners.delete(listener); };
				void run.settled.then(() => {
					if (closed) return;
					const latest = threads.get(runKey(chatId, thread.id));
					write(latest ? { type: "done", thread: latest } : { type: "error", error: "This side conversation was discarded." });
					run.listeners.delete(listener);
					close();
				});
			},
			cancel() { detach(); },
		});
		return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform" } });
	}

	function watch(chatId: string, threadId: string): Response {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const thread = threads.get(runKey(chatId, threadId));
		if (thread) refreshExpiry(chatId, threadId);
		return thread ? responseFor(chatId, thread, runs.get(runKey(chatId, threadId))) : Response.json({ error: "Unknown side conversation" }, { status: 404 });
	}

	async function ask(chatId: string, input: SideAskInput, signal?: AbortSignal): Promise<Response> {
		const requestedId = input.threadId ?? input.conversationId;
		const unavailable = () => signal?.aborted || (requestedId && closed.has(runKey(chatId, requestedId)));
		if (unavailable()) return Response.json({ error: "This side conversation was discarded." }, { status: 410 });
		await deps.beforeAsk?.(chatId);
		const initial = deps.chatStore.getChat(chatId);
		if (!initial) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const engine = await deps.engineFor(initial);
		if (unavailable()) return Response.json({ error: "This side conversation was discarded." }, { status: 410 });
		if (engine instanceof Response) return engine;
		// No awaits between reading, deduplicating, saving and registration.
		const record = deps.chatStore.getChat(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const previous = requestedId ? threads.get(runKey(chatId, requestedId)) : undefined;
		let target = previous;
		if (input.threadId && !target) return Response.json({ error: "Unknown side conversation" }, { status: 404 });
		if (input.stackNote && previous && previous.anchor.stackNote !== input.stackNote) {
			return Response.json({ error: "This side conversation belongs to another note." }, { status: 409 });
		}
		if (!target && input.stackNote) {
			const context = deps.stackNote?.(chatId, input.stackNote);
			if (!context) return Response.json({ error: "This note is no longer on the map." }, { status: 404 });
			target = newSideThread({ messageId: input.stackNote, partId: `${input.stackNote}-t0`, blockIndex: 0,
				blockText: context.slice(0, SIDE_QUOTE_MAX_CHARS), stackNote: input.stackNote });
		}
		if (!target && input.material) {
			const { context, ...location } = input.material;
			const source = deps.materialSource?.(chatId, location.sourceId);
			if (!source || (source.format === "pdf" && location.page === undefined)) {
				return Response.json({ error: "This material source is unavailable in the saved lesson." }, { status: 404 });
			}
			const segment = sideMaterialSegmentId(input.material);
			const page = location.page === undefined ? "" : ` · PDF page ${location.page}`;
			target = threads.get(runKey(chatId, input.conversationId ?? `side_${segment}`)) ?? newSideThread({
				messageId: segment, partId: `${segment}-t0`, blockIndex: location.block, material: location,
				blockText: `${source.title}${page}\n\n${context}`,
			});
		}
		if (!target && input.anchor) {
			const segment = sideSegmentId(record.messages, input.anchor.messageId);
			if (!segment) return Response.json({ error: "The source is not a teaching segment in this session" }, { status: 400 });
			target = threads.get(runKey(chatId, input.conversationId ?? `side_${segment}`)) ?? newSideThread({
				...input.anchor, messageId: segment, partId: `${segment}-t0`, blockIndex: 0,
				// The client chooses a segment, not what the tutor allegedly said.
				blockText: userFacingTextOf(record.messages.find((message) => message.id === segment && message.role === "assistant")?.content ?? [], failedOutputCallIds(record.messages)).join("\n\n").slice(0, 4_000) || "This teaching segment and its associated question.",
			});
		}
		if (!target) return Response.json({ error: "A passage or threadId is required" }, { status: 400 });
		if (input.conversationId && !previous) target = { ...target, id: input.conversationId };
		if (input.quoteCitations) {
			if (input.quoteCitations.length !== input.quotes.length) return Response.json({ error: "Quote sources do not match the passages" }, { status: 400 });
			for (const [index, link] of input.quoteCitations.entries()) {
				const citations = collectCitations(link);
				const citation = citations[0]?.citation;
				const source = citation && record.messages.find((message) => message.id === citation.messageId && message.role === "assistant");
				if (citations.length !== 1 || citations[0]!.source !== link || !citation || citation.chatId !== chatId || citation.text.trim() !== input.quotes[index] || !source || sideSegmentId(record.messages, source.id) !== target.anchor.messageId) {
					return Response.json({ error: "The quoted source is not in this teaching segment" }, { status: 400 });
				}
			}
		}
		const key = runKey(chatId, target.id);
		const active = runs.get(key);
		if (input.requestId && (active?.operationId === input.requestId || target.messages.some((message) => message.id === input.requestId || message.requestId === input.requestId))) {
			return responseFor(chatId, target, active);
		}
		if (active) return Response.json({ error: "This side conversation is still being answered" }, { status: 409 });

		let thread = target;
		let modelThread = target;
		if (input.retry) {
			const last = target.messages.at(-1);
			if (last?.role === "assistant" && last.error !== undefined) {
				// Keep the failed reply visible while retrying without it in model context.
				modelThread = { ...target, messages: target.messages.slice(0, target.messages.findLastIndex((message) => message.role === "user") + 1) };
			} else if (!sideThreadAwaitsAnswer(target)) return Response.json({ error: "Nothing to retry" }, { status: 409 });
		} else {
			const question = newSideQuestion(input.text, input.quotes);
			if (input.mode === "youtube") question.mode = input.mode;
			if (input.quoteCitations?.length) question.quoteCitations = [...input.quoteCitations];
			if (input.requestId) question.id = input.requestId;
			thread = { ...target, open: true, messages: [...target.messages, question] };
			modelThread = thread;
		}
		const question = modelThread.messages.findLast(message => message.role === "user");
		const search = question?.mode === "youtube" ? deps.searchProvider?.() : undefined;
		if (question?.mode === "youtube" && !search) {
			return Response.json({ error: "Configure a web search provider in Settings to find YouTube explanations." }, { status: 503 });
		}
		const turns = search ? [] : sideChatModelTurns(modelThread, sideChatLessonDocument(record.messages));
		if (turns.length && input.working?.trim()) turns[turns.length - 1]!.text += `\n\nLearner's current working (not submitted):\n${input.working.trim()}`;
		const instructions = search ? "" : deps.instructions();
		const estimatedTokens = Math.ceil((instructions.length + turns.reduce((sum, turn) => sum + turn.text.length, 0)) / 4);
		if (engine.model.contextWindow > 0 && estimatedTokens > Math.max(1, engine.model.contextWindow - Math.min(COMPACTION_RESERVE_TOKENS, engine.model.maxTokens))) {
			return Response.json({ error: "This side conversation and lesson exceed the selected model's context window. Select a model with a larger context window." }, { status: 400 });
		}
		threads.set(key, thread);
		refreshExpiry(chatId, thread.id);
		const run: SideRun = {
			controller: new AbortController(), text: "", answerId: newMessageId(), updatedAt: new Date().toISOString(),
			model: `${engine.model.provider}:${engine.model.id}`, operationId: input.requestId,
			listeners: new Set(), settled: Promise.resolve(),
		};
		runs.set(key, run);
		const broadcast = (event: SideStreamEvent) => {
			for (const listener of [...run.listeners]) { try { listener(event); } catch { /* detached view */ } }
		};
		announce(chatId);
		run.settled = (async () => {
			let settledThread: SideChatThread | undefined;
			const steps: CallUsage[] = [];
			const recordUsage = (usage: Usage) => {
				if (usageWasAdmitted(usage) && engine.sideUsageAdmitted?.() !== false) steps.push({
					inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite,
					cacheWrite1hTokens: usage.cacheWrite1h ?? 0, reasoningTokens: usage.reasoning ?? 0,
				});
			};
			try {
				const result: SideAnswerResult & Pick<SideChatMessage, "youtubeClip"> = search && question ? await findYouTubeClip({
					question: question.text,
					passage: (question.quotes?.join("\n\n") || modelThread.messages.findLast(message => message.quotes?.length)?.quotes?.join("\n\n") || thread.anchor.blockText).slice(0, 4_000),
					search, engine, chatId, signal: run.controller.signal, onUsage: recordUsage,
				}).then(youtubeClip => ({
					outcome: "done", youtubeClip,
					text: youtubeClip ? `${youtubeClip.title} at ${youtubeClip.startSeconds}s. ${youtubeClip.segment}` : "No YouTube explanation with a verified timestamp matched this question.",
				}), () => run.controller.signal.aborted
					? { outcome: "aborted", text: "" }
					: { outcome: "error", text: "", errorMessage: "The YouTube search failed. Try again." })
					: await streamSideAnswer({ engine, instructions, turns, signal: run.controller.signal, chatId, runId: run.answerId, captureDiagnostics: false,
					onText: (text) => { run.text = text; run.updatedAt = new Date().toISOString(); broadcast({ type: "text", text }); },
				});
				if (result.usage) recordUsage(result.usage);
				const at = new Date().toISOString();
				const answer: SideChatMessage = {
					id: run.answerId, role: "assistant", text: result.text, at, model: run.model, requestId: input.requestId,
					...(result.youtubeClip ? { youtubeClip: result.youtubeClip } : {}),
					...(result.outcome === "aborted" ? { stopped: true } : {}),
					...(result.outcome === "error" ? { error: result.errorMessage ?? "The model call failed." } : {}),
				};
				const current = threads.get(key);
				if (current && runs.get(key) === run) {
					settledThread = { ...current, messages: [...current.messages, answer] };
					threads.set(key, settledThread);
					refreshExpiry(chatId, thread.id);
				}
				if (steps.length) {
					try {
						deps.chatStore.appendTurnUsage(chatId, { id: run.answerId, messageId: answer.id, at, model: run.model, steps });
					} catch { /* deleted session has no usage destination */ }
				}
			} catch (error) {
				console.error(`[chat ${chatId}] side answer failed:`, error);
				broadcast({ type: "error", error: "The side answer could not be completed." });
			} finally {
				if (runs.get(key) === run) runs.delete(key);
				announce(chatId);
				emit("record-changed", { chatId });
				if (settledThread) broadcast({ type: "done", thread: settledThread });
				run.listeners.clear();
			}
		})();
		return responseFor(chatId, thread, run);
	}

	function snapshot(chatId: string): SideChatThread[] {
		return threadsFor(chatId).map((thread) => {
			const run = runs.get(runKey(chatId, thread.id));
			const messages = run ? [...thread.messages, {
				id: run.answerId, role: "assistant" as const, text: run.text, at: run.updatedAt, model: run.model, pending: true,
			}] : [...thread.messages];
			return { ...thread, messages };
		});
	}
	function setOpen(chatId: string, threadId: string, open: boolean) {
		if (!deps.chatStore.getChat(chatId)) return "unknown-chat" as const;
		const thread = threads.get(runKey(chatId, threadId));
		if (!thread) return "unknown-thread" as const;
		if (!open) discard(chatId, threadId);
		return { ...thread, open };
	}
	function discard(chatId: string, threadId: string): void {
		const key = runKey(chatId, threadId);
		const existed = threads.delete(key);
		cancelTimer(key);
		// A close can arrive while the first ask is still resolving its model.
		if (/^side_[a-f0-9]{32}$/.test(threadId) && !closed.has(key)) {
			closed.add(key);
			setTimeout(() => closed.delete(key), CLOSED_TIMEOUT).unref();
		}
		const run = runs.get(key);
		if (run) {
			runs.delete(key);
			for (const listener of [...run.listeners]) listener({ type: "error", error: "This side conversation was discarded." });
			run.listeners.clear();
			run.controller.abort();
		}
		if (existed) announce(chatId);
	}
	function stop(chatId: string, threadId: string): boolean {
		const run = runs.get(runKey(chatId, threadId));
		if (!run) return false;
		run.controller.abort(); return true;
	}
	function stopAll(chatId: string): void {
		for (const thread of threadsFor(chatId)) discard(chatId, thread.id);
	}
	return { list, ask, watch, snapshot, setOpen, discard, stop, stopAll,
		settled: (chatId, threadId) => runs.get(runKey(chatId, threadId))?.settled ?? Promise.resolve() };
}

export async function sideQuestionEngineFor(record: ChatRecord): Promise<SideEngine | Response> {
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (!spec) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (isSubscriptionProvider(spec.provider)) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return Response.json(providerKeyMissingEnvelope(spec.provider, ["strong"]), { status: 503 });
	try {
		let denied = false;
		const engine = piEngineForSpec(spec, false, { captured() {}, beforeDispatch() {}, noDispatch() { denied = true; } },
			() => stores.settingsStore.readSettings()?.models?.strong?.cacheRetention);
		return { ...engine, sideUsageAdmitted: () => !denied };
	} catch { return Response.json({ error: "The selected model is unavailable." }, { status: 503 }); }
}
// Share in-flight streams across route bundles while letting dev reloads
// adopt the current request handler.
const globalSideChats = globalThis as typeof globalThis & { __lhTemporarySideChats?: ReturnType<typeof newMemory> };
export const sideChats = createSideChatService({
	chatStore: stores.chatStore, engineFor: sideQuestionEngineFor, beforeAsk: awaitCompaction, searchProvider,
	materialSource: (chatId, sourceId) => stores.stackStore.get(chatId)?.sources.find(source => source.id === sourceId),
	stackNote: stackNoteContext,
	instructions: () => composeSideChatInstructions(effectiveSettings().agent.prompts),
}, globalSideChats.__lhTemporarySideChats ??= newMemory());
