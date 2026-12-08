"use client";

import { useEffect, useRef } from "react";
import type { MaterialDemoAnchor } from "@/src/core";
import { chunkPoint, rawRangeFor, readSourceText, type CapturedSelection, type TextChunk } from "./selection-text";

const sourceSelector = "[data-material-selection-source]";
const blockSelector = "[data-material-demo-block]";
const pageAttribute = "data-material-demo-page";

function elementAt(node: Node) {
	return node instanceof HTMLElement ? node : node.parentElement;
}

export function materialDemoKey(anchor: MaterialDemoAnchor): string {
	return JSON.stringify([anchor.format === "pdf" ? anchor.page : null, anchor.block,
		anchor.selector ? [anchor.selector.start, anchor.selector.end] : anchor.quote.replace(/\s+/g, " ").trim()]);
}

export function materialDemoSelection(root: HTMLElement, capture: CapturedSelection) {
	const source = root.querySelector<HTMLElement>(sourceSelector);
	if (!source?.contains(capture.range.startContainer) || !source.contains(capture.range.endContainer)) return;
	const first = elementAt(capture.range.startContainer)?.closest<HTMLElement>(blockSelector);
	const quote = capture.selector.text;
	const page = source.dataset.materialDemoPage;
	const block = Number(first?.dataset.materialDemoBlock ?? source.dataset.materialDemoWindow ?? 1);
	const selection = { block, quote, selector: capture.selector };
	const anchor: MaterialDemoAnchor = page ? { format: "pdf", page: Number(page), ...selection } : { format: "text", ...selection };
	return anchor;
}

function offsetsFor(text: string, chunks: readonly TextChunk[], anchor: MaterialDemoAnchor) {
	if (anchor.selector) return rawRangeFor(text, anchor.selector, true);
	// Earlier jobs saved a paragraph location and the selected words. Recover
	// only an unambiguous match within that paragraph.
	const members = chunks.filter(({ node }) =>
		elementAt(node)?.closest<HTMLElement>(blockSelector)?.dataset.materialDemoBlock === String(anchor.block));
	const first = members[0], last = members.at(-1);
	if (!first || !last) return null;
	const raw = rawRangeFor(text.slice(first.start, last.end), { text: anchor.quote.trim(), start: 0, end: 0, prefix: "", suffix: "" });
	return raw && { start: raw.start + first.start, end: raw.end + first.start };
}

export function materialDemoRanges(root: HTMLElement, anchors: ReadonlyMap<string, MaterialDemoAnchor>) {
	const source = root.querySelector<HTMLElement>(sourceSelector);
	const result = new Map<string, Range[]>();
	if (!source) return result;
	const { text, chunks } = readSourceText([source]);
	for (const [key, anchor] of anchors) {
		if (anchor.format === "pdf" && source.getAttribute(pageAttribute) !== String(anchor.page)) continue;
		const raw = offsetsFor(text, chunks, anchor);
		if (!raw) continue;
		const pieces = chunks.flatMap(chunk => {
			const from = Math.max(raw.start, chunk.start), to = Math.min(raw.end, chunk.end);
			if (from >= to) return [];
			const start = chunkPoint([chunk], from, "start");
			const end = chunkPoint([chunk], to, "end");
			if (!start || !end) return [];
			const piece = root.ownerDocument.createRange();
			if (start.atomic) piece.setStartBefore(start.node); else piece.setStart(start.node, start.offset);
			if (end.atomic) piece.setEndAfter(end.node); else piece.setEnd(end.node, end.offset);
			return [piece];
		});
		if (pieces.length) result.set(key, pieces);
	}
	return result;
}

export function useMaterialDemoHighlights(viewport: HTMLElement | null, anchors: ReadonlyMap<string, MaterialDemoAnchor>, activeKey?: string) {
	const ranges = useRef(new Map<string, Range[]>());
	const openers = useRef(new Map<HTMLElement, string[]>());
	useEffect(() => {
		if (!viewport || !anchors.size || typeof Highlight === "undefined") return;
		const regular = CSS.highlights.get("material-demo") ?? new Highlight();
		const active = CSS.highlights.get("material-demo-active") ?? new Highlight();
		CSS.highlights.set("material-demo", regular);
		CSS.highlights.set("material-demo-active", active);
		const enabled = new Map<HTMLElement, { tabIndex: string | null; description: string | null }>();
		const clear = () => {
			for (const pieces of ranges.current.values()) for (const piece of pieces) { regular.delete(piece); active.delete(piece); }
			for (const [element, original] of enabled) {
				delete element.dataset.materialDemoOpener;
				if (original.tabIndex === null) element.removeAttribute("tabindex");
				else element.setAttribute("tabindex", original.tabIndex);
				if (original.description === null) element.removeAttribute("aria-description");
				else element.setAttribute("aria-description", original.description);
			}
			ranges.current.clear();
			openers.current.clear();
			enabled.clear();
		};
		let revealed: Node | undefined;
		const paint = () => {
			clear();
			ranges.current = materialDemoRanges(viewport, anchors);
			for (const [key, pieces] of ranges.current) {
				const highlight = key === activeKey ? active : regular;
				for (const piece of pieces) highlight.add(piece);
				const first = pieces[0]!.startContainer;
				const element = elementAt(first);
				if (!element) continue;
				const keys = openers.current.get(element) ?? [];
				keys.push(key);
				openers.current.set(element, keys);
				if (!enabled.has(element)) {
					enabled.set(element, { tabIndex: element.getAttribute("tabindex"), description: element.getAttribute("aria-description") });
					element.tabIndex = 0;
					element.setAttribute("aria-description", "Open selected-text demo with Enter or Space");
					element.dataset.materialDemoOpener = "";
				}
				if (key === activeKey && first !== revealed) {
					revealed = first;
					element.scrollIntoView({ block: "nearest", inline: "nearest" });
				}
			}
		};
		const observer = new MutationObserver(paint);
		observer.observe(viewport, { childList: true, subtree: true, characterData: true, attributes: true,
			attributeFilter: ["data-material-demo-block", pageAttribute] });
		paint();
		return () => { observer.disconnect(); clear(); };
	}, [viewport, anchors, activeKey]);
	return {
		atPoint(x: number, y: number) {
			const hits = [...ranges.current].filter(([, pieces]) => pieces.some(piece =>
				Array.from(piece.getClientRects()).some(rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)));
			// A shorter selection takes precedence where two highlights overlap.
			return hits.sort(([a], [b]) => (anchors.get(a)?.quote.length ?? 0) - (anchors.get(b)?.quote.length ?? 0))[0]?.[0];
		},
		atElement(element: HTMLElement) {
			const keys = openers.current.get(element);
			if (!keys?.length) return;
			const last = activeKey ? keys.indexOf(activeKey) : -1;
			return keys[(last + 1) % keys.length];
		},
	};
}
