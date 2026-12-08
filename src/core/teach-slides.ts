/**
 * The teaching stage's slide segmentation: a pure, view-only fold over the
 * projected transcript that assigns every teach-phase part to ONE slide.
 *
 * A slide is one teaching step — the teacher's prose, figures, demos and
 * animations, closed by the question that checks it (quiz / explain /
 * ask_user_question / a plugin teach question). Sibling questions posed in
 * the same batch stay on the same slide. Nothing here is stored: the record,
 * the model context and the phase fold are untouched; the stage is only a
 * different way of looking at the same transcript.
 *
 * Rules:
 * - Before the teach seam (probe + plan) everything is -1 (not on stage).
 *   The seam is phaseTimeline's flip message; inside it, teachStepIndex
 *   says which part boundary teaching starts at (the plan presentation can
 *   share the message, in an earlier provider step).
 * - A question CLOSES its slide lazily: the next content part opens the
 *   following slide, so a question at the transcript tail never leaves an
 *   empty trailing slide, and adjacent sibling questions share a slide.
 * - A background result (a sub-agent steer: figure, demo, animation) lands
 *   on the slide of the tool call that dispatched it, matched by
 *   toolCallId — results are delivered after the check is answered, but
 *   they belong to the step that asked for them. Unmatched steers fall on
 *   the current slide without closing it.
 * - Learner text messages open a new slide when the previous one is closed
 *   (they prompt the next step) and otherwise join the current one.
 * - Data-only marker rows (compaction dividers, context cards) join the
 *   current slide without opening one.
 */

import { phaseTimeline, teachStepIndex, type PhaseMessage } from "./phases.ts";
import { posedPluginQuestionOfPart } from "./tool-parts.ts";

/** The structural slice of a view message the fold reads. */
export interface SlideMessage extends PhaseMessage {
	role: "user" | "assistant";
	parts: ReadonlyArray<PhaseMessage["parts"][number] & { toolCallId?: string }>;
	metadata?: unknown;
}

export interface TeachSlides {
	/** Number of slides (0 before teaching begins). */
	count: number;
	/** Index of the last Stack overview slide generated so far. */
	lastOverviewSlide?: number;
	/** Slide of each part: parts[messageIndex][partIndex]; -1 = not on stage. */
	parts: number[][];
	/** Slide of each message as a whole row (user rows, steer cards, marker
	 *  rows). For assistant messages: the slide of its first on-stage part,
	 *  or -1 when none is. */
	messages: number[];
}

const QUESTION_PART_TYPES = new Set(["tool-quiz", "tool-explain", "tool-ask_user_question"]);

/** True for a part that poses a teach-phase question (closes its slide). */
export function isSlideQuestionPart(part: SlideMessage["parts"][number]): boolean {
	if (part.pluginQuestion !== undefined) return posedPluginQuestionOfPart(part) !== undefined;
	return QUESTION_PART_TYPES.has(part.type);
}

/** The dispatching tool call of a sub-agent steer row, if any. */
function steerToolCallId(message: SlideMessage): string | undefined {
	const meta = (message.metadata as { subagentResult?: { toolCallId?: unknown } } | undefined)?.subagentResult;
	return typeof meta?.toolCallId === "string" ? meta.toolCallId : undefined;
}

function isSteer(message: SlideMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

function isMarkerRow(message: SlideMessage): boolean {
	return message.role === "user" && message.parts.length > 0 && message.parts.every((p) => p.type.startsWith("data-"));
}

/** Parts that carry nothing to look at on their own: they never open a slide. */
function isInert(part: SlideMessage["parts"][number]): boolean {
	return part.type === "step-start";
}

function stackSlides(messages: readonly SlideMessage[]): TeachSlides {
	const parts: number[][] = messages.map(message => message.parts.map(() => -1));
	const rows: number[] = messages.map(() => -1);
	const callSlide = new Map<string, number>();
	let slide = -1;
	let lastOverviewSlide: number | undefined;
	messages.forEach((message, mi) => {
		if (message.role === "user") {
			const call = steerToolCallId(message);
			if (call && callSlide.has(call)) {
				rows[mi] = callSlide.get(call)!;
				return;
			}
			const kind = (message.metadata as { subagentResult?: { kind?: unknown } } | undefined)?.subagentResult?.kind;
			if (slide >= 0 && !isMarkerRow(message) && kind !== "visual" && kind !== "demo") slide++;
			rows[mi] = slide;
			return;
		}
		message.parts.forEach((part, pi) => {
			if (part.state === "output-available") {
				if (part.type === "tool-present_node") lastOverviewSlide = ++slide;
				if (part.type === "tool-stack_recap") slide++;
			}
			parts[mi]![pi] = slide;
			if (slide >= 0 && part.toolCallId) callSlide.set(part.toolCallId, slide);
		});
		rows[mi] = parts[mi]!.find(value => value >= 0) ?? -1;
	});
	return { count: slide + 1, parts, messages: rows, lastOverviewSlide };
}

export function teachSlides(messages: readonly SlideMessage[], hasStack = false): TeachSlides {
	if (hasStack) return stackSlides(messages);
	const phases = phaseTimeline(messages);
	const parts: number[][] = messages.map((m) => m.parts.map(() => -1));
	const rows: number[] = messages.map(() => -1);
	const seam = phases.findIndex((p) => p === "teach");
	if (seam < 0) return { count: 0, parts, messages: rows };

	const callSlide = new Map<string, number>();
	let slide = 0;
	let closed = false;
	let opened = false;
	/** Move onto the next slide if the current one was closed by a question. */
	const open = (): void => {
		if (closed) {
			slide++;
			closed = false;
		}
		opened = true;
	};

	for (let mi = seam; mi < messages.length; mi++) {
		const m = messages[mi]!;
		if (m.role === "user") {
			if (isSteer(m)) {
				const call = steerToolCallId(m);
				const target = call !== undefined ? callSlide.get(call) : undefined;
				rows[mi] = target ?? slide;
				if (target === undefined) opened = true;
				continue;
			}
			if (isMarkerRow(m)) {
				rows[mi] = slide;
				continue;
			}
			open();
			rows[mi] = slide;
			continue;
		}
		const start = mi === seam ? Math.max(0, teachStepIndex(m.parts)) : 0;
		for (let pi = start; pi < m.parts.length; pi++) {
			const part = m.parts[pi]!;
			if (isSlideQuestionPart(part)) {
				// A sibling question right after another stays on its slide.
				if (!closed) open();
				parts[mi]![pi] = slide;
				closed = true;
			} else if (isInert(part)) {
				// Inert boundaries ride the slide of what follows them.
				parts[mi]![pi] = closed ? slide + 1 : slide;
			} else {
				open();
				parts[mi]![pi] = slide;
			}
			if (typeof part.toolCallId === "string") callSlide.set(part.toolCallId, parts[mi]![pi]!);
		}
		rows[mi] = parts[mi]!.find((s) => s >= 0) ?? -1;
	}
	// A trailing inert part may point one past the last slide; clamp it.
	const count = opened || closed ? slide + 1 : 0;
	for (const row of parts) for (let i = 0; i < row.length; i++) if (row[i]! >= count) row[i] = count - 1;
	for (let i = 0; i < rows.length; i++) if (rows[i]! >= count) rows[i] = count - 1;
	return { count, parts, messages: rows };
}
