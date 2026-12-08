"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, WaypointsIcon } from "lucide-react";
import { teachSlides, type SlideMessage, type TeachSlides } from "@/src/core";

/**
 * The teaching stage (owner, 2026-11-30): once a teaching session crosses the
 * teach seam, the whole window clears to pure black and the lesson is shown
 * one step at a time — a slide per teaching step, closed by its check. The
 * record, the agents and the question flow are untouched; the stage is a
 * view over the same transcript (core/teach-slides.ts does the folding).
 *
 * Chrome on the stage is deliberately minimal: a drag strip, the slide
 * counter with back/next, and the Plan button. The question dock still
 * arrives exactly as before, at the bottom of the stage.
 */

export interface TeachStageState {
	/** True once the session is on stage (teaching kind, teach phase). */
	active: boolean;
	slides: TeachSlides;
	/** The slide on screen. */
	current: number;
	/** True while the stage follows the newest slide as the lesson grows. */
	following: boolean;
	back: () => void;
	next: () => void;
	/** Is a whole transcript row on the current slide? */
	rowVisible: (messageIndex: number, role: "user" | "assistant") => boolean;
	/** Is one assistant part on the current slide? */
	partVisible: (messageIndex: number, partIndex: number) => boolean;
}

export function useTeachStage(
	messages: readonly SlideMessage[],
	opts: { hasStack?: boolean; enabled: boolean; chatId: string; keysEnabled: boolean; scroller: HTMLElement | null },
): TeachStageState {
	const slides = useMemo(() => teachSlides(messages, opts.hasStack), [messages, opts.hasStack]);
	const active = opts.enabled && slides.count > 0;
	const latest = Math.max(0, slides.count - 1);
	const overview = active && slides.lastOverviewSlide === latest;
	// The default starts at the first overview slide, then follows the newest teaching step.
	const [cursor, setCursor] = useState<number | null>(null);
	const previous = useRef({ chatId: opts.chatId, overview });
	if (previous.current.chatId !== opts.chatId || (previous.current.overview && !overview)) {
		if (cursor !== null) setCursor(null);
	}
	previous.current = { chatId: opts.chatId, overview };
	const defaultSlide = overview ? 0 : latest;
	const current = cursor === null ? defaultSlide : Math.min(cursor, latest);

	const back = useCallback(() => {
		setCursor((c) => Math.max(0, (c ?? defaultSlide) - 1));
	}, [defaultSlide]);
	const next = useCallback(() => {
		setCursor((c) => {
			const target = (c ?? defaultSlide) + 1;
			if (target > latest) return c;
			return target === latest && !overview ? null : target;
		});
	}, [defaultSlide, latest, overview]);

	// A slide change starts at the top of the slide; following the newest
	// slide keeps the transcript's normal stick-to-bottom behavior.
	useEffect(() => {
		if (!active || cursor === null) return;
		opts.scroller?.scrollTo({ top: 0 });
	}, [active, cursor, opts.scroller]);

	// ←/→ step through slides. Off while a question is up: the quiz dock owns
	// the arrows then (confidence cycling), and the buttons still work.
	useEffect(() => {
		if (!active || !opts.keysEnabled) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return;
			event.preventDefault();
			if (event.key === "ArrowLeft") back();
			else next();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [active, opts.keysEnabled, back, next]);

	const rowVisible = useCallback(
		(mi: number, role: "user" | "assistant") => {
			if (!active) return true;
			if (role === "assistant") return slides.parts[mi]?.includes(current) ?? false;
			return slides.messages[mi] === current;
		},
		[active, slides, current],
	);
	const partVisible = useCallback(
		(mi: number, pi: number) => !active || slides.parts[mi]?.[pi] === current,
		[active, slides, current],
	);

	return { active, slides, current, following: current === latest, back, next, rowVisible, partVisible };
}

/** The stage's only chrome: a drag strip with the counter, back/next and Plan. */
export function TeachStageBar({ stage, onOpenPlan, planHint, planOpen = false }: {
	stage: TeachStageState; onOpenPlan?: () => void; planHint?: string; planOpen?: boolean;
}) {
	const { current, slides } = stage;
	const button =
		"lh-no-drag flex size-8 cursor-pointer items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-25";
	return (
		<header data-testid="teach-stage-bar" className="lh-drag flex h-12 shrink-0 items-center justify-end gap-1 px-4">
			<button type="button" aria-label="Previous step" data-testid="teach-stage-back" className={button} disabled={current <= 0} onClick={stage.back}>
				<ChevronLeftIcon className="size-4" />
			</button>
			<span data-testid="teach-stage-counter" className="min-w-14 select-none text-center font-ui text-xs tabular-nums text-white/60">
				{current + 1} / {slides.count}
			</span>
			<button type="button" aria-label="Next step" data-testid="teach-stage-next" className={button} disabled={current >= slides.count - 1} onClick={stage.next}>
				<ChevronRightIcon className="size-4" />
			</button>
			{onOpenPlan && (
				<button
					type="button"
					data-testid="teach-stage-plan"
					aria-expanded={planOpen}
					title={planHint}
					onClick={onOpenPlan}
					className="lh-no-drag ml-3 flex cursor-pointer items-center gap-1.5 rounded-full border border-white/20 px-2.5 py-0.5 font-ui text-xs font-medium uppercase tracking-wide text-white/60 transition-colors hover:border-white/50 hover:text-white"
				>
					<WaypointsIcon className="size-3.5" aria-hidden />
					Plan
				</button>
			)}
		</header>
	);
}
