import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api.d.ts";
import { materialBlockKind, type MaterialBlock } from "./material-matching.ts";

type TextContentItem = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>["items"][number];

interface Glyph {
	index: number;
	str: string;
	rtl: boolean;
	x: number;
	y: number;
	size: number;
	width: number;
	rotated: boolean;
	hasEOL: boolean;
}

export interface PdfLine {
	items: number[];
	x1: number;
	text: string;
	rotated: boolean;
	size: number;
	y: number;
	x0: number;
}

const PRIVATE_USE = /[\uE000-\uF8FF]/g;
// Arabic presentation forms and Latin ligatures only: full-text NFKC would also flatten x² to x2.
const COMPAT = /[\uFB00-\uFB06\uFB50-\uFDFF\uFE70-\uFEFF]+/g;

// Control bytes (NUL from emoji and stretchy math glyphs) carry no text; tab and newline are whitespace already.
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

const clean = (s: string) => s.replace(COMPAT, (m) => m.normalize("NFKC")).replace(PRIVATE_USE, "").replace(CONTROL, "");
function toGlyph(item: Extract<TextContentItem, { str: string }>, index: number): Glyph {
	const [a, b, c, d, x, y] = item.transform.map(Number);
	return {
		index,
		str: item.str,
		rtl: item.dir === "rtl",
		x: x ?? 0,
		y: y ?? 0,
		size: Math.hypot(a ?? 0, b ?? 0),
		width: item.width,
		rotated: Math.abs(b ?? 0) > 0.01 || Math.abs(c ?? 0) > 0.01,
		hasEOL: item.hasEOL,
	};
}

function toLine(glyphs: Glyph[]): PdfLine | null {
	const visible = glyphs.filter((g) => g.str.trim());
	const first = visible[0];
	if (!first) return null;
	const rtl = glyphs.filter((g) => g.str && g.rtl).length > glyphs.filter((g) => g.str).length / 2;
	// pdfjs streams right-to-left words in visual order: read them back right to left.
	const ordered = rtl ? [...glyphs].sort((p, q) => q.x - p.x) : glyphs;
	let joined = "";
	let prevEnd: number | null = null;
	for (const g of ordered) {
		// Separate boxes on a form touch in the stream with no space item: add one on a visible gap, or when
		// the text jumps back left ("2025" then "U.S." on a form, "Hours" then the next column line).
		const size = g.size || 1;
		const apart = prevEnd !== null && (g.x - prevEnd > size * 0.25 || g.x < prevEnd - size * 2);
		if (!rtl && apart && g.str && !/\s$/.test(joined) && !/^\s/.test(g.str)) joined += " ";
		joined += g.str;
		if (g.str) prevEnd = g.x + g.width;
	}
	const text = clean(joined).replace(/\s+/g, " ").trim();
	if (!text) return null;
	return {
		text,
		items: visible.map(g => g.index),
		x1: Math.max(...visible.map(g => g.x + g.width)),
		rotated: visible.some((g) => g.rotated),
		size: Math.max(...visible.map((g) => g.size)),
		y: first.y,
		x0: Math.min(...visible.map((g) => g.x)),
	};
}

const visible = (line: readonly Glyph[]) => line.filter((g) => g.str.trim() && !g.rotated && !g.rtl).sort((p, q) => p.x - q.x);

/** Gaps of at least a font size between neighbouring glyphs of one line. */
function gapsIn(line: readonly Glyph[]): { lo: number; hi: number; y: number; size: number }[] {
	const v = visible(line);
	return v.slice(1).flatMap((g, k) => {
		const lo = v[k]!.x + v[k]!.width;
		return g.x - lo >= Math.max(g.size, 6) ? [{ lo, hi: g.x, y: g.y, size: g.size }] : [];
	});
}

/** One side of a gutter reads as a prose column: no cell gaps inside (a table's halves still hold them),
 * pieces of 15+ characters, and mostly lowercase words (table cells are codes and numbers: "SDA0 SA5 PCLK"). */
function isProseColumn(halves: readonly Glyph[][]): boolean {
	if (halves.filter((half) => gapsIn(half).length > 0).length > halves.length * 0.3) return false;
	const texts = halves.map((half) => visible(half).map((g) => g.str).join(" ").trim());
	const lengths = texts.map((t) => t.length).sort((a, b) => a - b);
	const words = texts.join(" ").split(/\s+/).filter(Boolean);
	const lowercase = words.filter((w) => /\p{Ll}/u.test(w)).length;
	return (lengths[Math.floor(lengths.length / 2)] ?? 0) >= 15 && lowercase >= words.length / 2;
}

/** Two prose columns that share baselines reach us glued, one pdfjs line per baseline ("generating" then
 * "• Direct Replacement"). A gutter is one empty vertical strip that at least 5 lines jump across; split
 * there only when both sides read as prose, then emit the whole left column before the right. */
function splitColumns(lines: Glyph[][]): Glyph[][] {
	const gaps = lines.flatMap((line, index) => gapsIn(line).map((gap) => ({ ...gap, index })));
	for (const seed of gaps) {
		let [lo, hi] = [seed.lo, seed.hi];
		const members = new Set<number>();
		const ys: number[] = [];
		for (const gap of gaps) {
			const [nlo, nhi] = [Math.max(lo, gap.lo), Math.min(hi, gap.hi)];
			if (nhi - nlo < seed.size * 0.5) continue;
			[lo, hi] = [nlo, nhi];
			members.add(gap.index);
			ys.push(gap.y);
		}
		if (members.size < 5) continue;
		const [top, bottom] = [Math.max(...ys) + seed.size, Math.min(...ys) - seed.size];
		const region = lines.flatMap((line, i) => (visible(line).some((g) => g.y <= top && g.y >= bottom) ? [i] : []));
		if (region.some((i) => visible(lines[i]!).some((g) => g.x < hi - 1 && g.x + g.width > lo + 1))) continue;
		const mid = (lo + hi) / 2;
		const half = (line: Glyph[], left: boolean) => line.filter((g) => (g.x + g.width / 2 < mid) === left);
		if (![true, false].every((left) => isProseColumn([...members].map((i) => half(lines[i]!, left))))) continue;
		const column = (left: boolean) => region.map((i) => half(lines[i]!, left)).filter((l) => l.some((g) => g.str.trim()));
		const outside = (keep: (i: number) => boolean) => lines.filter((_, i) => !region.includes(i) && keep(i));
		const first = region[0]!;
		return splitColumns([...outside((i) => i < first), ...column(true), ...column(false), ...outside((i) => i > first)]);
	}
	return lines;
}

export function pdfTextLines(items: readonly TextContentItem[]): PdfLine[] {
	const glyphs = items.filter(item => "str" in item).map(toGlyph);
	const groups: Glyph[][] = [[]];
	for (const glyph of glyphs) {
		groups.at(-1)!.push(glyph);
		if (glyph.hasEOL) groups.push([]);
	}
	return splitColumns(groups).flatMap((group) => toLine(group) ?? []);
}

export interface PdfParagraph extends MaterialBlock {
	items: number[];
	/** Original column bounds around a numbered display; the scan may lack glyphs in this row. */
	equationBounds?: [number, number, number, number];
}

/** Use the very same text runs when indexing a book and when painting its
 * highlight. Run indices refer to PDF.js TextLayer.textDivs, including empty
 * runs, independent of zoom, page rotation, and device pixel ratio. */
export function pdfParagraphs(items: readonly TextContentItem[]): PdfParagraph[] {
	const paragraphs: PdfParagraph[] = [];
	const runs = items.filter(item => "str" in item);
	let previous: PdfLine | undefined;
	let firstX = 0;
	for (const line of pdfTextLines(items)) {
		const size = Math.max(line.size, previous?.size ?? 0, 1);
		const down = previous ? previous.y - line.y : 0;
		const indent = line.x0 - (previous?.x0 ?? line.x0);
		// A wrapped line returns to the left margin. An indented first line,
		// a new column, a vertical break, a bullet, or a font change starts a block.
		const starts = !previous || down < -size * 0.35 || down > size * 1.65
			|| Math.abs(line.size - previous.size) > size * 0.22
			|| previous.rotated !== line.rotated || Math.abs(indent) > size * 4
			|| (indent > size * 0.65 && line.x0 > firstX + size * 0.4)
			|| /^\s*(?:[•●▪]|[-–—]|\d+[.)])\s+/.test(line.text)
			|| (/[.!?。！？][)’”"]?$/.test(previous.text) && previous.x1 + size * 3 < line.x1);
		if (starts) {
			const continues = previous && down > 0 && down <= size * 1.5 && Math.abs(indent) < size * 1.5 &&
				!/[.!?。！？][)’”"]?$/.test(previous.text) && /^\p{Ll}/u.test(line.text);
			paragraphs.push({ text: line.text, items: [...line.items], ...(continues && { continues: true }) });
			firstX = line.x0;
		} else {
			const paragraph = paragraphs.at(-1)!;
			paragraph.text += "\n" + line.text;
			paragraph.items.push(...line.items);
			firstX = Math.min(firstX, line.x0);
		}
		previous = line;
	}
	for (const [i, block] of paragraphs.entries()) {
		const atMargin = i === 0 || i === paragraphs.length - 1;
		const runningTitle = block.text.replace(/^\d+[.)]?\s+|\s+\d+$/g, "");
		const isMargin = atMargin && (/^\d+$/.test(block.text) || runningTitle !== block.text && materialBlockKind(runningTitle) === "heading");
		block.kind = isMargin ? "margin" : materialBlockKind(block.text);
		// Sentence-case headings need their original layout: a short, isolated
		// line set in larger type or centered above prose.
		const next = paragraphs[i + 1];
		if (block.kind === "body" && !block.continues && next && !next.continues && next.text.length >= 35 &&
			/^\p{Lu}[^\n.!?;:=]{1,95}$/u.test(block.text) && materialBlockKind(next.text) === "body") {
			const first = runs[block.items[0]!]!, below = runs[next.items[0]!]!;
			const left = first.transform[4]! - below.transform[4]!;
			const last = runs[block.items.at(-1)!]!;
			const bodyRight = next.items.reduce((right, j) => Math.max(right, runs[j]!.transform[4]! + runs[j]!.width), 0);
			const right = bodyRight - (last.transform[4]! + last.width);
			const centered = Math.min(left, right) > below.height && Math.abs(left - right) < below.height * 2;
			if (first.transform[5]! - below.transform[5]! > below.height * 1.4 && (first.height > below.height * 1.18 || centered)) block.kind = "heading";
		}
		if (block.kind !== "equation") continue;
		const number = runs[block.items.at(-1)!]!;
		if (!/^\(\d+(?:[.-]\d+)*[a-z]?\)$/.test(number.str.trim()) || number.dir !== "ltr" || number.transform[1] || number.transform[2]) continue;
		const [, , , , x, y] = number.transform;
		const height = number.height;
		const before = paragraphs[i - 1];
		const column = [...(before?.kind === "body" ? before.items : []), ...block.items];
		const left = column.reduce((min, j) => Math.min(min, runs[j]!.transform[4]!), x!);
		if (x! - left > height * 5) block.equationBounds = [left, y! - height * 1.7, x! + number.width, y! + height * 1.6];
	}
	return paragraphs;
}
