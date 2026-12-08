import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { matchMaterialParagraphs, materialBlockKind, materialSelection, searchMaterialParagraphs, type MaterialMatch } from "../../core/material-matching.ts";
import type { MaterialReaderView, StackPassage, StackSource } from "../../core/stacks.ts";

export interface TextBlock {
	start: number;
	end: number;
	headings: string[];
	kind: "body" | "heading" | "definition";
}

export function materialTextFormat(source: StackSource): "text" | "markdown" {
	if (source.format === "markdown" || source.format === "text") return source.format;
	return /^(?:plain )?text$/i.test(source.kind) || /\.(?:txt|rst|org|adoc|tex)(?:[?#]|$)/i.test(source.url ?? "") ? "text" : "markdown";
}

/** Offsets always point into the original decoded file (also with CRLF).
 * A table, formula, list or fenced listing stays a single citable block. */
export function materialTextBlocks(text: string, format: "markdown" | "text"): TextBlock[] {
	if (format === "text") {
		const blocks: TextBlock[] = [];
		let start = 0;
		for (const match of text.matchAll(/\r?\n[^\S\r\n]*\r?\n(?:[^\S\r\n]*\r?\n)*/g)) {
			if (text.slice(start, match.index).trim()) blocks.push({ start, end: match.index, headings: [], kind: "body" });
			start = match.index + match[0].length;
		}
		if (text.slice(start).trim()) blocks.push({ start, end: text.length, headings: [], kind: "body" });
		return blocks;
	}

	const headings: string[] = [];
	return fromMarkdown(text, { extensions: [math()], mdastExtensions: [mathFromMarkdown()] }).children.flatMap(node => {
		const start = node.position?.start.offset, end = node.position?.end.offset;
		if (start === undefined || end === undefined) return [];
		if (node.type === "heading") {
			headings.length = node.depth - 1;
			headings.push(text.slice(start, end).split(/\r?\n/)[0]!.replace(/^#{1,6}\s+|\s+#+\s*$/g, "").trim());
		}
		const kind = node.type === "heading" ? "heading" : node.type === "definition" ? "definition" : "body";
		return [{ start, end, headings: headings.filter(Boolean), kind }];
	});
}

const WINDOW_CHARS = 14_000;

export function materialTextWindow(text: string, format: "markdown" | "text", passage: StackPassage,
	quote: string, cue: string, cursor?: number, matchIndex = 0, query = "", related: readonly StackPassage[] = []): Extract<MaterialReaderView, { format: "markdown" | "text" }> {
	const blocks = materialTextBlocks(text, format);
	const path = format === "markdown" && "headings" in passage.locator ? passage.locator.headings : [];
	const heading = JSON.stringify(path);
	const sameHeading = path.length ? blocks.filter(b => JSON.stringify(b.headings) === heading) : blocks;
	const section = sameHeading.length ? sameHeading : blocks;
	const kindOf = (b: TextBlock) => {
		if (b.kind === "heading") return "heading";
		const original = text.slice(b.start, b.end);
		return format === "markdown" && !original.startsWith("$$") ? "body" : materialBlockKind(original);
	};
	let highlight = query ? undefined : passage.anchor?.offsets;
	if (highlight && text.slice(...highlight).trim() !== passage.text.trim()) highlight = undefined;
	if (highlight && section.some(b => b.start === highlight![0] && kindOf(b) === "heading")) highlight = undefined;
	let highlights: [number, number][] | undefined;
	let precision: MaterialMatch["precision"] = highlight ? "paragraph" : "location";
	let matchCount = highlight ? 1 : 0;
	if (highlight && related.length) {
		const ranges = new Map([[highlight[0], highlight]]);
		for (const peer of related) {
			const range = peer.anchor?.offsets;
			if (range && text.slice(...range).trim() === peer.text.trim()) ranges.set(range[0], range);
		}
		matchCount = ranges.size;
		matchIndex = Math.max(0, Math.min(matchIndex, matchCount - 1));
		highlight = [...ranges.values()][matchIndex]!;
		highlights = [...ranges.values()].sort((a, b) => a[0] - b[0]);
	}
	let focus = section[0]?.start ?? 0;
	if (!highlight) {
		let body = (query ? blocks : section).filter(b => b.kind !== "definition");
		if (!body.length) body = section;
		// A legacy chunk is an exact slice of the original text. Use the
		// heading as well when identical words occur in different sections.
		const occurrences: number[] = [];
		for (let i = query ? -1 : text.indexOf(passage.text); passage.text && i !== -1; i = text.indexOf(passage.text, i + passage.text.length)) {
			if (body.some(b => b.start <= i && b.end > i)) occurrences.push(i);
			if (occurrences.length === 2) break;
		}
		const start = occurrences.length === 1 ? occurrences[0] : undefined;
		if (start !== undefined) {
			focus = start;
			if (!body.some(b => b.start <= start && b.end >= start + passage.text.length && kindOf(b) === "heading"))
				body = body.filter(b => b.end > start && b.start < start + passage.text.length);
		}
		const texts = body.map(b => text.slice(b.start, b.end));
		const match = query ? searchMaterialParagraphs(texts, query)
			: matchMaterialParagraphs(body.map((b, i) => ({ text: texts[i]!, kind: kindOf(b) })), passage.text, quote, cue);
		const selected = materialSelection(match, matchIndex);
		matchIndex = selected.index;
		matchCount = selected.count;
		precision = match.precision;
		if (selected.indices.length) {
			const first = body[selected.focus ?? selected.indices[0]!]!;
			highlight = [first.start, selected.focus === undefined ? body[selected.indices.at(-1)!]!.end : first.end];
			if (match.groups) highlights = selected.indices.map(i => [body[i]!.start, body[i]!.end]);
			if (query) {
				const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu").exec(texts[selected.indices[0]!]!);
				if (literal) highlight = [first.start + literal.index, first.start + literal.index + literal[0].length];
			}
		} else if (start !== undefined) {
			highlight = [start, start + passage.text.length];
			precision = body.length === 1 ? "paragraph" : "passage";
			matchCount = 1;
		}
	}
	const target = cursor ?? highlight?.[0] ?? focus;
	const starts = [0];
	for (const block of blocks) {
		if (block.start - starts.at(-1)! >= WINDOW_CHARS) starts.push(block.start);
		if (format === "text" && block.end - block.start > WINDOW_CHARS * 2) {
			while (block.end - starts.at(-1)! > WINDOW_CHARS) {
				let boundary = starts.at(-1)! + WINDOW_CHARS;
				// Keep CRLF and an astral character together at a window boundary.
				if (/[\uDC00-\uDFFF]/.test(text[boundary]!) || (text[boundary] === "\n" && text[boundary - 1] === "\r")) boundary++;
				starts.push(boundary);
			}
		}
	}
	const part = starts.findLastIndex(offset => offset <= target);
	const start = starts[part] ?? 0, end = starts[part + 1] ?? text.length;
	const previous = starts[part - 1];
	const clip = ([a, b]: [number, number]): [number, number] => [Math.max(start, a) - start, Math.min(end, b) - start];
	const definitions = format === "markdown" ? blocks.filter(b => b.kind === "definition" && (b.start < start || b.start >= end))
		.map(b => text.slice(b.start, b.end)).join("\n") : "";
	return {
		format, content: text.slice(start, end), start, precision, matchIndex: matchCount > 1 ? matchIndex : 0, matchCount,
		previous, next: end < text.length ? end : undefined,
		highlight: highlight && highlight[0] < end && highlight[1] > start ? clip(highlight) : undefined,
		...(highlights && { highlights: highlights.filter(([a, b]) => a < end && b > start).map(clip) }),
		...(definitions && { definitions }),
	};
}
