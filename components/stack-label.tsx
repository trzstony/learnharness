"use client";

import katex from "katex";
import { memo } from "react";
import { readContentSpans, repairMathForDisplay } from "@/src/core";

// Older stack summaries used Unicode scripts directly in prose. Recognize a
// single indexed symbol without interpreting a word followed by a footnote.
const upper = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ";
const lower = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ";
const indexedSymbol = new RegExp(`(?<![\\p{L}\\p{N}_])([A-Za-z\\p{Script=Greek}])([${upper}${lower}]+)(?![\\p{L}\\p{N}_])`, "gu");
const scriptRuns = new RegExp(`[${upper}]+|[${lower}]+`, "gu");

type LabelPart = string | { tex: string };

export function indexedParts(text: string): LabelPart[] {
	const parts: LabelPart[] = [];
	let start = 0;
	for (const match of text.matchAll(indexedSymbol)) {
		if (start < match.index) parts.push(text.slice(start, match.index));
		const scripts = match[2]!.match(scriptRuns)!;
		const tex = match[1] + scripts.map((run, i) =>
			(i > 1 ? "{}" : "") + (upper.includes(run[0]!) ? "^{" : "_{") + run.normalize("NFKC").replaceAll("−", "-") + "}").join("");
		parts.push({ tex });
		start = match.index + match[0].length;
	}
	if (start < text.length) parts.push(text.slice(start));
	return parts;
}

const mathSyntax = new RegExp(`[$\\\\${upper}${lower}]`, "u");

export function plainLabelTooltip(text: string) {
	return mathSyntax.test(text) ? undefined : text;
}

/** Map labels sit inside buttons. Keep the markup inline and the same math
 * font as stack prose. Memoization keeps rotation from typesetting again. */
export const StackLabel = memo(function StackLabel({ children }: { children: string }) {
	if (!mathSyntax.test(children)) return children;
	const spans = readContentSpans(repairMathForDisplay(children));
	const parts = spans.flatMap<LabelPart>(span => {
		if (span.kind === "math") return [{ tex: span.body.trim() }];
		return span.kind === "prose" ? indexedParts(span.raw) : [span.raw];
	});
	return <>{parts.map((part, i) => typeof part === "string" ? part :
		<span key={i} data-tex={part.tex} dangerouslySetInnerHTML={{
			__html: katex.renderToString(part.tex, { throwOnError: false, trust: false, output: "htmlAndMathml" }),
		}} />)}</>;
});
