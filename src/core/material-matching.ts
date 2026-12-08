/** Comparison only. The reader always displays the unmodified source. Keep
 * mathematical signs and superscripts distinct when matching equations. */
function words(text: string): string {
	return (text.normalize("NFC").replace(/[\uFB00-\uFB06]/g, c => c.normalize("NFKC"))
		.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "").replace(/(\p{L})[-\u00ad\u2010]\s*\n\s*(?=\p{Ll})/gu, "$1").replace(/\u00ad/g, "")
		.toLowerCase().match(/[\p{L}\p{N}]+|\p{Sm}/gu) ?? []).join(" ");
}

function contains(text: string, phrase: string): boolean {
	return !!phrase && (" " + text + " ").includes(" " + phrase + " ");
}

/** Locate the teacher's verbatim quote despite line wrapping, preserving
 * offsets into the actual saved evidence. Repeated quotations are ambiguous. */
export function materialQuoteRange(text: string, quote: string): [number, number] | undefined {
	const tokens = quote.trim().split(/\s+/).filter(Boolean);
	if (!tokens.length) return;
	const pattern = tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
	const re = new RegExp(pattern, "gu");
	const hit = re.exec(text);
	if (hit && !re.exec(text)) return [hit.index, hit.index + hit[0].length];
}

export type MaterialBlockKind = "body" | "heading" | "equation" | "margin";
export interface MaterialBlock { text: string; kind?: MaterialBlockKind; continues?: boolean; page?: number }
export interface MaterialMatch {
	indices: number[];
	precision: "paragraph" | "excerpt" | "suggested" | "passage" | "location" | "search";
	/** Disjoint supporting passages in reading order. Each contains original block indices. */
	groups?: number[][];
}
const location: MaterialMatch = { indices: [], precision: "location" };
const paragraph = (index: number): MaterialMatch => ({ indices: [index], precision: "paragraph" });

export function materialBlockKind(text: string): MaterialBlockKind {
	const trimmed = text.trim();
	if (/^#{1,6}\s/.test(trimmed)) return "heading";
	const letters = trimmed.match(/\p{L}[\p{L}’'-]*/gu) ?? [];
	// A scan can preserve the equation number even when almost all its symbols are missing.
	if (/^\$\$|^\\\[/.test(trimmed) || (letters.filter(w => w.length > 2).length <= 4 &&
		(/\(\d+(?:[.\-]\d+)*[a-z]?\)$/.test(trimmed) || /[=≈≡≤≥∑∫]/u.test(trimmed)))) return "equation";
	if (trimmed.length < 135 && !/[\n.!?;:=。！？]/u.test(trimmed) && letters.length > 0 && letters.length <= 16) {
		const major = letters.filter(w => !stopWords.has(w.toLowerCase()));
		if (major.some(w => w.length >= 3) && major.every(w => /^\p{Lu}/u.test(w))) return "heading";
	}
	return "body";
}

/** Map occurrences back to physical blocks, including a quotation that crosses a block boundary. */
function originalText(blocks: string[]) {
	const spans: { start: number; end: number; index: number }[] = [];
	let length = 1;
	for (const [index, block] of blocks.entries()) {
		if (!block) continue;
		spans.push({ start: length, end: length + block.length, index });
		length += block.length + 1;
	}
	const text = " " + blocks.filter(Boolean).join(" ") + " ";
	return (phrase: string, allowed?: Set<number>) => {
		const hits: number[][] = [];
		if (!phrase) return hits;
		const needle = " " + phrase + " ";
		let first = 0;
		for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
			const start = at + 1, end = start + phrase.length;
			while (first < spans.length && spans[first]!.end <= start) first++;
			const indices: number[] = [];
			for (let i = first; i < spans.length && spans[i]!.start < end; i++) indices.push(spans[i]!.index);
			if (indices.length && (!allowed || indices.every(i => allowed.has(i))) &&
				(hits.at(-1)?.[0] !== indices[0] || hits.at(-1)?.at(-1) !== indices.at(-1))) hits.push(indices);
		}
		return hits;
	};
}

const stopWords = new Set(("a an the and are as at be been being but by can could did do does each for from had has have here how i if in into is it its " +
	"may more most much my of on one or our out should so some such than that their them then there these they this those to two use used using was " +
	"we were what when where whether which while why will with without would you your text mathrm operatorname left right begin end frac").split(" "));

/** Plural variants help rank paraphrases only. Verbatim evidence keeps its original symbols. */
function terms(normalized: string): string[] {
	return normalized.split(" ").filter(w => w.length > 1 && !stopWords.has(w) && /\p{L}/u.test(w)).map(w =>
		w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y"
		: /(?:ch|sh|ss|x|z)es$/.test(w) ? w.slice(0, -2)
		: w.length > 3 && w.endsWith("s") && !/(?:ss|us|is)$/.test(w) ? w.slice(0, -1) : w);
}

function rankParagraphs(blocks: string[], cue: string) {
	const [topic, ...explanation] = cue.slice(0, 2000).split("\n");
	const focus = new Set(terms(words(topic ?? "")));
	const query = new Set([...focus, ...terms(words(explanation.join(" ")))]);
	if (!query.size) return [];
	const rows = blocks.map((block, index) => {
		const tokens = terms(block);
		return { index, length: tokens.length, matches: [...new Set(tokens)].filter(term => query.has(term)) };
	});
	const frequency = new Map<string, number>();
	for (const { matches } of rows) for (const word of matches) frequency.set(word, (frequency.get(word) ?? 0) + 1);
	return rows.flatMap(({ index, length, matches }) => {
		if (!matches.length || matches.length === 1 && !(focus.has(matches[0]!) && matches[0]!.length >= 5 && frequency.get(matches[0]!) === 1)) return [];
		const relevance = matches.reduce((score, term) => score + Math.log1p((rows.length + 1) / frequency.get(term)!) * (focus.has(term) ? 2 : 1), 0);
		// Short page headers and isolated equation labels seldom explain the topic.
		const score = relevance / Math.sqrt(12 + length) * Math.min(1, length / 8);
		return [{ index, score }];
	}).sort((a, b) => b.score - a.score || a.index - b.index);
}

/** Search is an explicit reader action and can navigate beyond the saved evidence. */
export function searchMaterialParagraphs(paragraphs: readonly string[], query: string): MaterialMatch {
	const hits = originalText(paragraphs.map(words))(words(query));
	return { indices: [...new Set(hits.flat())], precision: "search" };
}

export function materialSelection(match: MaterialMatch, requested = 0): { index: number; count: number; indices: number[]; focus?: number } {
	const count = match.groups?.length ?? (match.precision === "excerpt" ? 1 : match.indices.length);
	const index = Math.max(0, Math.min(requested, count - 1));
	if (match.groups) return { index, count, indices: match.precision === "passage" ? match.groups[index]! : match.indices, focus: match.groups[index]?.[0] };
	return { index, count, indices: match.precision === "excerpt" ? match.indices : match.indices.slice(index, index + 1) };
}

/** Section labels locate the introduction. Displayed math and split OCR lines
 * belong to the paragraph that introduces them. Never bridge a gap in the evidence. */
function readingPassages(blocks: MaterialBlock[], indices: number[]) {
	const passages: { indices: number[]; heading?: number }[] = [];
	let heading: number | undefined;
	for (const i of indices) {
		const block = blocks[i]!;
		if (block.kind === "heading") { heading = i; continue; }
		if (block.kind === "margin") { heading = undefined; continue; }
		const previous = passages.at(-1);
		if (previous?.indices.at(-1) === i - 1 && blocks[i - 1]?.page === block.page &&
			(block.continues || block.kind === "equation")) previous.indices.push(i);
		else passages.push({ indices: [i], heading: heading === i - 1 && blocks[heading]?.page === block.page ? heading : undefined });
		heading = undefined;
	}
	return passages;
}

function suggested(groups: number[][]): MaterialMatch {
	const indices = groups.flat();
	return { indices, precision: "suggested", ...(indices.length > 1 && { groups }) };
}

/** Recover the extent of a saved passage first. Only rank original blocks
 * inside that extent, even when other parts of the page better fit the lesson. */
export function matchMaterialParagraphs(paragraphs: readonly (string | MaterialBlock)[], evidence: string, quote = "", context = "", anchor?: number,
	related: readonly { paragraph: number; text: string }[] = []): MaterialMatch {
	const original = words(evidence);
	if (!original) return location;
	const blocks = paragraphs.map(p => {
		const block = typeof p === "string" ? { text: p } : p;
		return { ...block, kind: block.kind ?? materialBlockKind(block.text) };
	});
	const normalized = blocks.map(b => words(b.text));
	const anchored = anchor !== undefined && contains(normalized[anchor] ?? "", original);
	if (anchored && blocks[anchor]!.kind !== "heading" && blocks[anchor]!.kind !== "margin") {
		const passages = readingPassages(blocks, blocks.map((_, i) => i));
		const verified = [anchor, ...related.filter(ref => contains(normalized[ref.paragraph - 1] ?? "", words(ref.text))).map(ref => ref.paragraph - 1)];
		const groups = [...new Set(verified.map(i => passages.find(p => p.indices.includes(i))).filter(p => p !== undefined))].map(p => p.indices);
		return groups.length === 1 && groups[0]!.length === 1 ? paragraph(anchor)
			: { indices: groups.flat().sort((a, b) => a - b), precision: "paragraph", groups };
	}
	const occurrences = originalText(normalized);
	const extent = occurrences(original);
	let indices = [...new Set(extent.flat())];
	if (!indices.length) {
		// Old chunks can start halfway through a paragraph, or have extra
		// formatting inside one. Require consecutive source words to recover
		// partially matching paragraphs; topic similarity alone is insufficient.
		const tokens = original.split(" ");
		const phrases = new Set(tokens.slice(4).map((_, i) => tokens.slice(i, i + 5).join(" ")));
		indices = normalized.flatMap((text, i) => {
			if (text.length >= 8 && contains(original, text)) return [i];
			const parts = text.split(" ");
			return parts.slice(4).some((_, j) => phrases.has(parts.slice(j, j + 5).join(" "))) ? [i] : [];
		});
	}
	if (anchored) indices = [anchor];
	const evidenceScope = new Set(indices);
	let scope = evidenceScope;
	const exact = words(quote);
	if (exact && contains(original, exact)) {
		const hits = occurrences(exact, indices.length ? scope : undefined);
		const found = [...new Set(hits.flat())];
		if (found.some(i => blocks[i]!.kind !== "heading" && blocks[i]!.kind !== "margin")) {
			if (found.length === 1) {
				const group = readingPassages(blocks, indices).find(p => p.indices.includes(found[0]!));
				return group && group.indices.length > 1 ? { indices: group.indices, precision: "excerpt" } : paragraph(found[0]!);
			}
			return { indices: found, precision: hits.length === 1 ? "excerpt" : "suggested" };
		}
		if (found.length) { indices = found; scope = new Set(found); }
	}
	if (!indices.length) return location;
	// Some saved citations point specifically to a section heading. Its
	// explanatory context is a suggestion bounded by the next original heading.
	const headingsOnly = indices.every(i => blocks[i]!.kind === "heading");
	if (headingsOnly) {
		const hasBodyEvidence = [...evidenceScope].some(i => blocks[i]!.kind === "body" || blocks[i]!.kind === "equation");
		for (const i of indices) {
			for (let j = i + 1; j < blocks.length && blocks[j]!.page === blocks[i]!.page; j++) {
				if (blocks[j]!.kind === "heading" || blocks[j]!.kind === "margin" || (hasBodyEvidence && !evidenceScope.has(j))) break;
				scope.add(j);
			}
		}
		indices = [...scope].sort((a, b) => a - b);
	}
	if (!headingsOnly && (anchored || extent.length === 1) && indices.length === 1) return paragraph(indices[0]!);
	const passages = readingPassages(blocks, indices);
	if (!passages.length) return { indices, precision: "passage" };
	const texts = passages.map(p => p.indices.map(i => normalized[i]).join(" "));
	const labels = passages.map(p => p.heading === undefined ? "" : normalized[p.heading]!);
	const cue = context || (headingsOnly ? evidence : "");
	// A heading can identify the section even when the introduction uses only pronouns.
	const ranked = rankParagraphs(texts.map((text, i) => (labels[i] + " " + text).trim()), cue);
	const relevant = new Set(ranked.filter(row => row.score >= ranked[0]!.score * 0.55).map(row => row.index));
	if (headingsOnly) relevant.add(0);
	const focus = new Set(terms(words(cue.split("\n", 1)[0]!)));
	const cueWords = words(cue.slice(0, 2000)).split(" ");
	const cueTerms = new Set(terms(cueWords.join(" ")));
	const phrases = new Set(cueWords.slice(3).map((_, i) => cueWords.slice(i, i + 4).join(" ")).filter(s => terms(s).length >= 2));
	let headingTerms: string[] = [];
	let last = -1;
	for (const [i, p] of passages.entries()) {
		const first = p.indices[0]!;
		if (first !== last + 1 || blocks[first]!.page !== blocks[last]?.page) headingTerms = [];
		if (labels[i]) {
			const labelTerms = new Set(terms(labels[i]!));
			headingTerms = [...labelTerms].filter(w => cueTerms.has(w));
			if (headingTerms.length >= 2 && (headingTerms.some(w => focus.has(w)) || headingTerms.length >= labelTerms.size * 0.6) || headingsOnly) relevant.add(i);
		}
		const tokens = texts[i]!.split(" ");
		if (tokens.slice(3).some((_, j) => phrases.has(tokens.slice(j, j + 4).join(" ")))) relevant.add(i);
		if (headingTerms.length && p.indices.some(j => blocks[j]!.kind === "equation") &&
			terms(texts[i]!).some(w => headingTerms.includes(w))) relevant.add(i);
		last = p.indices.at(-1)!;
	}
	// Definitions and interpretations immediately following a displayed equation
	// often use its symbols or the section's terminology instead of the learner's words.
	for (const i of [...relevant]) {
		const p = passages[i]!, next = passages[i + 1];
		const end = p.indices.at(-1)!;
		if (blocks[end]!.kind !== "equation" || !next || next.indices[0] !== end + 1 || blocks[end]!.page !== blocks[end + 1]!.page) continue;
		const nextText = texts[i + 1]!;
		const shared = new Set(terms((labels[i] + " " + texts[i]).trim()).filter(w => w.length >= 5));
		if (/^(?:where|here|in which|this (?:says|means|implies))\b/.test(nextText) ||
			terms(nextText).some(w => shared.has(w) && (cueTerms.has(w) || terms(labels[i]!).includes(w)))) relevant.add(i + 1);
	}
	const groups = passages.filter((_, i) => relevant.has(i)).map(p => p.indices);
	if (groups.length) return suggested(groups);
	const cited = passages.map(p => p.indices);
	return { indices: cited.flat(), precision: "passage", ...(cited.some(g => g.length > 1) && { groups: cited }) };
}
