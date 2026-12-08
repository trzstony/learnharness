import { pdfTextLines, type PdfLine as Line } from "../../core/pdf-text.ts";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * PDF → Markdown by rule, no model: pdfjs text positions and font sizes become headings,
 * line-separated text and lists. Serves the notes import (whose chunker then splits the Markdown)
 * and the pdf-reader tools. Preserve extracted lines, words and repeated margin text: the model
 * interprets the source, rather than relying on deletion or wrapped-line reconstruction here.
 */

export type PdfPage =
	| { kind: "text"; number: number; markdown: string }
	| { kind: "image-only"; number: number }
	| { kind: "empty"; number: number };

interface PageScan {
	page: PDFPageProxy;
	lines: Line[];
}

type Block =
	| { type: "heading"; level: 1 | 2 | 3; text: string }
	| { type: "item"; depth: number; y: number; text: string }
	| { type: "paragraph"; text: string };

const BULLET = /^\s*[\u2022\u25CF\u25AA\u2013\u2014\uF0B7-]\s+/;
const MAX_HEADING_CHARS = 150;
const roundSize = (l: Line) => Math.round(l.size * 10) / 10;
// A heading is mostly letters; figure labels ("∑=") and chart or zone digits ("2 2/3 43") are not.
const mostlyLetters = (s: string) => (s.match(/\p{L}/gu) ?? []).length >= s.replace(/\s/g, "").length / 2;

async function scanPage(page: PDFPageProxy, signal?: AbortSignal): Promise<PageScan> {
	signal?.throwIfAborted();
	const content = await page.getTextContent();
	signal?.throwIfAborted();
	return { page, lines: pdfTextLines(content.items) };
}

/** Whether a page without text draws a picture. Asked only of such pages: building the operator list
 * was two thirds of the conversion time when every page paid for it. */
async function drawsImage(page: PDFPageProxy, signal?: AbortSignal): Promise<boolean> {
	signal?.throwIfAborted();
	const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	signal?.throwIfAborted();
	const imageOps = new Set([
		OPS.paintImageXObject,
		OPS.paintImageXObjectRepeat,
		OPS.paintInlineImageXObject,
		OPS.paintInlineImageXObjectGroup,
		OPS.paintImageMaskXObject,
		OPS.paintImageMaskXObjectGroup,
		OPS.paintImageMaskXObjectRepeat,
		OPS.paintSolidColorImageMask,
	]);
	const operators = await page.getOperatorList();
	signal?.throwIfAborted();
	return operators.fnArray.some((op) => imageOps.has(op));
}

/** Body size: the whole-point size covering the most characters. Whole points, because justified
 * text jitters between 9.8 and 10.2pt; sideways text (arXiv margin stamps) never counts. */
function bodySize(lines: readonly Line[]): number {
	const chars = new Map<number, number>();
	for (const l of lines) if (!l.rotated) chars.set(Math.round(l.size), (chars.get(Math.round(l.size)) ?? 0) + l.text.length);
	let best = 0;
	let most = -1;
	for (const [size, n] of chars) if (n > most) [best, most] = [size, n];
	return best;
}

/** Slide apps write text boxes in z-order (Keynote writes the title last), but stream order is right
 * for papers, whose columns and author grids a top-to-bottom sort scrambles. So only a title that sits
 * clearly above everything else, plus its wrapped lines, moves back to the front. */
function titleFirst(lines: Line[], body: number): Line[] {
	const [top, next] = lines.filter((l) => !l.rotated).sort((p, q) => q.y - p.y);
	if (!top || !next) return lines;
	const i = lines.indexOf(top);
	if (i <= 0 || top.size < body + 1.95 || top.y - next.y < top.size * 0.8) return lines;
	let j = i + 1;
	while (j < lines.length && Math.abs(lines[j]!.size - top.size) < 0.5 && lines[j - 1]!.y - lines[j]!.y < top.size * 1.8) j++;
	return [...lines.slice(i, j), ...lines.slice(0, i), ...lines.slice(j)];
}

function toBlocks(lines: readonly Line[], body: number): Block[] {
	// Levels by size relative to the page's body: ranking every size fails on slides, where one 72pt figure label takes level 1.
	const levelOf = (l: Line): 0 | 1 | 2 | 3 => {
		if (l.rotated || BULLET.test(l.text) || roundSize(l) < body + 1.95 || !mostlyLetters(l.text)) return 0;
		return l.size >= body * 1.6 ? 1 : l.size >= body * 1.3 ? 2 : 3;
	};
	const blocks: Block[] = [];
	const listXs: number[] = []; // x of each open list depth
	for (const l of lines) {
		const level = levelOf(l);
		const indent = l.size * 0.3;
		const bullet = BULLET.test(l.text);
		if (level) {
			blocks.push({ type: "heading", level, text: l.text });
		} else if (bullet) {
			// A bullet higher up the page than the last one starts a new side-by-side list column.
			const lastItem = blocks.findLast((b) => b.type === "item");
			if (lastItem && l.y > lastItem.y + indent) listXs.length = 0;
			while (listXs.length && l.x0 < listXs.at(-1)! - indent) listXs.pop();
			if (!listXs.length || l.x0 > listXs.at(-1)! + indent) listXs.push(l.x0);
			blocks.push({ type: "item", depth: listXs.length - 1, y: l.y, text: l.text.replace(BULLET, "") });
		} else {
			blocks.push({ type: "paragraph", text: l.text });
		}
	}
	return blocks;
}

function toMarkdown(blocks: readonly Block[]): string {
	// Body text that starts with "#" ("# of pixels") must not read as a heading.
	const plain = (s: string) => s.replace(/^#/, "\\#");
	return blocks
		.map((b, i) => {
			switch (b.type) {
				case "heading":
					return b.text.length <= MAX_HEADING_CHARS ? `${"#".repeat(b.level)} ${b.text}` : plain(b.text);
				case "item":
					return `${"  ".repeat(b.depth)}- ${plain(b.text)}${blocks[i + 1]?.type === "item" ? "\n" : ""}`;
				case "paragraph":
					return plain(b.text);
			}
		})
		.join("\n\n")
		.replace(/\n\n\n/g, "\n");
}

/** Convert the given pages (default: all). Formatting is page-local so search and selected reads agree.
 * Cancellation is checked around asynchronous page work, not during synchronous pdfjs/formatting work. */
export async function documentToMarkdown(doc: PDFDocumentProxy, pageNumbers?: readonly number[], signal?: AbortSignal): Promise<PdfPage[]> {
	signal?.throwIfAborted();
	const numbers = pageNumbers ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
	const pages: PageScan[] = [];
	for (const n of numbers) {
		signal?.throwIfAborted();
		const page = await doc.getPage(n);
		signal?.throwIfAborted();
		pages.push(await scanPage(page, signal));
	}
	const out: PdfPage[] = [];
	for (const p of pages) {
		signal?.throwIfAborted();
		const number = p.page.pageNumber;
		if (!p.lines.length) {
			out.push({ kind: (await drawsImage(p.page, signal)) ? "image-only" : "empty", number });
			continue;
		}
		// Judge the body below the page's largest size (often its title), falling
		// back to the page's dominant size for uniform text. Never depend on which
		// other pages were requested: that would change title order and search lines.
		const top = Math.max(...p.lines.map(roundSize));
		const body = bodySize(p.lines.filter((l) => roundSize(l) < top)) || bodySize(p.lines);
		out.push({ kind: "text", number, markdown: toMarkdown(toBlocks(titleFirst(p.lines, body), body)) });
	}
	signal?.throwIfAborted();
	return out;
}

/** The pages that carry text, each under a `--- Page N ---` marker (the pdf-reader's existing format). */
export function joinPages(pages: readonly PdfPage[]): string {
	return pages.flatMap((p) => (p.kind === "text" ? [`--- Page ${p.number} ---\n\n${p.markdown}`] : [])).join("\n\n");
}
