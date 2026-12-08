"use client";

/** The Ask panel owns one temporary conversation. */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { serializeCitation, sideMaterialSegmentId, sideSegmentId, type LhMessage, type TextSelector, type SideChatMessage, type SideChatThread, type SideMaterialSelection } from "@/src/core";

export type SideThreadAnchor = { kind: "range"; range: Range } | { kind: "element"; element: HTMLElement } | { kind: "composer" };
export interface SidePassage { text: string; sourceMessageId?: string; selector?: Omit<TextSelector, "text"> }
export interface SideThreadOpenArgs {
	anchor: SideThreadAnchor;
	passage?: SidePassage;
	sourceMessageId?: string;
	questionCallId?: string;
	material?: SideMaterialSelection;
	stackNote?: string;
}
export interface SideThreadState {
	threadId: string;
	segmentId: string;
	messages: SideChatMessage[];
	answering: boolean;
	streamText: string;
	pendingPassage?: SidePassage;
	material?: SideMaterialSelection;
	stackNote?: string;
	mode: "popover" | "panel";
	anchor: SideThreadAnchor;
	error?: string;
	failedQuestion?: string;
}
export type SideThreadAction =
	| ({ type: "open"; segmentId: string; threadId?: string; thread?: SideChatThread } & SideThreadOpenArgs)
	| { type: "snapshot"; thread: SideChatThread; answering?: boolean; text?: string }
	| { type: "start"; threadId: string }
	| { type: "accepted"; threadId: string }
	| { type: "text"; threadId: string; text: string }
	| { type: "error"; threadId: string; error: string; question?: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "mode"; mode: "popover" | "panel" }
	| { type: "close" };
export function sideThreadReducer(state: SideThreadState | null, action: SideThreadAction): SideThreadState | null {
	if (action.type === "close") return null;
	if (action.type === "open") {
		const threadId = action.threadId ?? action.thread?.id ?? (state?.segmentId === action.segmentId ? state.threadId : `side_${action.segmentId}`);
		if (state?.threadId === threadId) return { ...state, ...(action.passage ? { pendingPassage: action.passage } : {}),
			...(action.material ? { material: action.material } : {}) };
		return { threadId, segmentId: action.segmentId, messages: action.thread?.messages ?? [], answering: false, streamText: "",
			mode: state?.mode ?? "popover", anchor: action.anchor, pendingPassage: action.passage, material: action.material, stackNote: action.stackNote };
	}
	if (!state) return state;
	if (action.type === "mode") return { ...state, mode: action.mode };
	const threadId = "thread" in action ? action.thread.id : action.threadId;
	if (threadId !== state.threadId) return state;
	if (action.type === "snapshot" || action.type === "done") return {
		...state, messages: action.thread.messages,
		...(action.type === "done" || (action.type === "snapshot" && action.answering === false && action.thread.messages.at(-1)?.role === "assistant") ? { error: undefined } : {}),
		...(action.type === "done" ? { answering: false, streamText: "" } : {
			...(action.answering !== undefined ? { answering: action.answering } : {}),
			...(action.text !== undefined ? { streamText: action.text } : {}),
		}),
	};
	if (action.type === "start") return { ...state, answering: true, streamText: "", error: undefined, failedQuestion: undefined };
	if (action.type === "accepted") return { ...state, pendingPassage: undefined };
	if (action.type === "text") return { ...state, answering: true, streamText: action.text };
	return { ...state, answering: false, error: action.error, failedQuestion: action.question };
}

export function useSideThread(chatId: string, messages: readonly LhMessage[], getWorking?: () => string) {
	const [state, dispatch] = useReducer(sideThreadReducer, null);
	const stateRef = useRef(state); stateRef.current = state;
	const messagesRef = useRef(messages); messagesRef.current = messages;
	const workingRef = useRef(getWorking); workingRef.current = getWorking;
	const connection = useRef<{ controller: AbortController; token: number } | null>(null);
	const serial = useRef(0);
	const panel = useRef<{ id: string; segmentId: string; requested: boolean; accepted: boolean } | null>(null);
	const uncertain = useRef<{ segmentId: string; text: string; quote?: string; mode?: "youtube"; requestId: string } | null>(null);
	const drafts = useRef(new Map<string, string>());
	const [, syncExternalDraft] = useState(0);
	const draftFor = useCallback((threadId: string) => drafts.current.get(threadId) ?? "", []);
	const saveDraft = useCallback((threadId: string, text: string, notify = false) => {
		if (panel.current?.id !== threadId) return;
		drafts.current.set(threadId, text);
		if (notify) syncExternalDraft((revision) => revision + 1);
	}, []);
	const detach = useCallback(() => {
		connection.current?.controller.abort();
		connection.current = null;
		uncertain.current = null;
		const current = panel.current;
		panel.current = null;
		if (!current) return;
		drafts.current.delete(current.id);
		if (current.requested) void fetch(`/api/chats/${chatId}/side-chats/${current.id}`, {
			method: "DELETE", keepalive: true,
		}).catch(() => {});
	}, [chatId]);
	const close = useCallback((expectedThreadId?: string) => {
		if (expectedThreadId && panel.current?.id !== expectedThreadId) return;
		detach();
		dispatch({ type: "close" });
	}, [detach]);
	useEffect(() => {
		const onPageHide = () => close();
		window.addEventListener("pagehide", onPageHide);
		return () => {
			window.removeEventListener("pagehide", onPageHide);
			detach();
		};
	}, [close, detach]);

	const consume = useCallback(async (response: Response, threadId: string, token: number) => {
		if (token !== connection.current?.token) { await response.body?.cancel(); return; }
		if (!response.ok) {
			const body = await response.json().catch(() => null) as { error?: string | { message?: string } } | null;
			throw new Error(typeof body?.error === "string" ? body.error : body?.error?.message ?? "The side conversation could not be reached.");
		}
		const reader = response.body?.getReader();
		if (!reader) throw new Error("The side answer had no response stream.");
		const decoder = new TextDecoder(); let buffer = ""; let terminal = false;
		const apply = (line: string) => {
			if (!line.trim() || token !== connection.current?.token) return;
			const event = JSON.parse(line) as { type: string; thread?: SideChatThread; text?: string; error?: string };
			if (event.type === "done" || event.type === "error") terminal = true;
			if (event.thread) {
				dispatch({ type: event.type === "done" ? "done" : "snapshot", thread: event.thread });
				uncertain.current = null;
			} else if (event.type === "text") {
				dispatch({ type: "text", threadId, text: event.text ?? "" });
			}
			else if (event.type === "error") throw new Error(event.error ?? "The side answer failed.");
		};
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) { buffer += decoder.decode(); if (buffer.trim()) apply(buffer); break; }
				buffer += decoder.decode(value, { stream: true });
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) { apply(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
			}
			if (!terminal && token === connection.current?.token) throw new Error("The side answer disconnected.");
		} finally { reader.releaseLock(); }
	}, []);

	const attach = useCallback((threadId: string) => {
		connection.current?.controller.abort();
		const controller = new AbortController(); const token = ++serial.current;
		connection.current = { controller, token };
		void fetch(`/api/chats/${chatId}/side-chats/${threadId}`, { cache: "no-store", signal: controller.signal })
			.then((response) => consume(response, threadId, token))
			.catch((error) => { if (!controller.signal.aborted && token === connection.current?.token) dispatch({ type: "error", threadId, error: String(error.message ?? error) }); });
	}, [chatId, consume]);
	const open = useCallback(({ anchor, passage, sourceMessageId, questionCallId, material, stackNote }: SideThreadOpenArgs) => {
		const source = sourceMessageId ?? passage?.sourceMessageId ?? (questionCallId ? messagesRef.current.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === questionCallId))?.id : undefined);
		const segmentId = stackNote ?? (material ? sideMaterialSegmentId(material) : sideSegmentId(messagesRef.current, source));
		if (!segmentId) return;
		if (panel.current?.segmentId !== segmentId) {
			detach();
			panel.current = { id: `side_${crypto.randomUUID().replaceAll("-", "")}`, segmentId, requested: false, accepted: false };
		}
		const threadId = panel.current.id;
		dispatch({ type: "open", segmentId, threadId, anchor, passage, material, stackNote });
	}, [detach]);
	const ask = useCallback(async (text: string, retry = false, expectedThreadId?: string, mode?: "youtube"): Promise<boolean> => {
		const current = stateRef.current;
		const conversation = panel.current;
		if (!current || conversation?.id !== current.threadId || (expectedThreadId && expectedThreadId !== current.threadId) || current.answering || (!text.trim() && !retry)) return false;
		const passage = current.pendingPassage;
		const citation = passage?.sourceMessageId ? serializeCitation({ version: 1, chatId, messageId: passage.sourceMessageId, text: passage.text,
			...(passage.selector ?? { start: 0, end: passage.text.length, prefix: "", suffix: "" }) }) : undefined;
		const quote = citation ?? passage?.text;
		const previous = uncertain.current;
		const requestId = previous?.segmentId === current.segmentId && previous.text === text && previous.quote === quote && previous.mode === mode
			? previous.requestId : `ask_${crypto.randomUUID().replaceAll("-", "")}`;
		uncertain.current = { segmentId: current.segmentId, text, quote, requestId, mode };
		connection.current?.controller.abort();
		const controller = new AbortController(); const token = ++serial.current;
		connection.current = { controller, token };
		conversation.requested = true;
		dispatch({ type: "start", threadId: current.threadId });
		try {
			const working = !current.material && !current.stackNote && !mode && current.segmentId === sideSegmentId(messagesRef.current) ? workingRef.current?.() : undefined;
			const target = conversation.accepted || retry ? { threadId: current.threadId }
				: current.stackNote ? { stackNote: current.stackNote } : current.material ? { material: current.material } : { anchor: {
				messageId: current.segmentId, partId: `${current.segmentId}-t0`, blockIndex: 0, blockText: "This teaching segment and its question.",
			} };
			const response = await fetch(`/api/chats/${chatId}/side-chats`, {
				method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
				body: JSON.stringify({ ...target, ...("threadId" in target ? {} : { conversationId: current.threadId }), text, quotes: passage ? [passage.text] : [], ...(citation ? { quoteCitations: [citation] } : {}),
					requestId, ...(retry ? { retry: true } : {}), ...(working ? { working } : {}), ...(mode ? { mode } : {}) }),
			});
			if (!response.ok) { await consume(response, current.threadId, token); return false; }
			if (token !== connection.current?.token) { await response.body?.cancel(); return false; }
			conversation.accepted = true;
			dispatch({ type: "accepted", threadId: current.threadId });
			void consume(response, current.threadId, token).catch((error) => {
				if (!controller.signal.aborted && token === connection.current?.token) {
					if (error instanceof Error && error.message === "The side answer disconnected.") attach(current.threadId);
					else dispatch({ type: "error", threadId: current.threadId, error: String(error.message ?? error) });
				}
			});
			return true;
		} catch (error) {
			if (!controller.signal.aborted && token === connection.current?.token) dispatch({ type: "error", threadId: current.threadId, error: String((error as Error).message ?? error), question: text });
			return false;
		}
	}, [chatId, consume, attach]);
	const stop = useCallback(() => {
		const current = stateRef.current;
		if (current) void fetch(`/api/chats/${chatId}/side-chats/${current.threadId}/stop`, { method: "POST" }).catch(() => {});
	}, [chatId]);
	return { state, open, close, ask, stop, draftFor, saveDraft, currentSegmentId: sideSegmentId(messages),
		expand: () => dispatch({ type: "mode", mode: "panel" }),
		float: () => dispatch({ type: "mode", mode: "popover" }),
	};
}
