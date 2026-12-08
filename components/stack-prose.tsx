"use client";

import type { Element, ElementContent, Root } from "hast";
import { useMemo } from "react";
import { streamdownRehypePlugins, ToolContentResponse } from "@/components/ai-elements/message";
import { indexedParts } from "./stack-label";
import { MarkdownDisplayOnlyContext } from "@/components/md-blocks";

export function rehypeStackIndices() {
	function visit(parent: Element | Root) {
		const result: ElementContent[] = [];
		for (const node of parent.children) {
			if (node.type === "doctype") continue;
			if (node.type !== "text") {
				if (node.type === "element" && !["code", "pre", "math", "a", "kbd", "samp"].includes(node.tagName)) visit(node);
				result.push(node);
				continue;
			}
			for (const part of indexedParts(node.value)) {
				if (typeof part === "string") result.push({ type: "text", value: part });
				else result.push({ type: "element", tagName: "code", properties: { className: ["language-math", "math-inline"] }, children: [{ type: "text", value: part.tex }] });
			}
		}
		parent.children = result;
	}
	return visit;
}

export function StackProse({ children, className = "" }: { children: string; className?: string }) {
	const stackPlugins = useMemo(() => [rehypeStackIndices, ...streamdownRehypePlugins], []);
	return <MarkdownDisplayOnlyContext.Provider value={true}>
		<ToolContentResponse mode="static" className={`h-auto ${className}`} rehypePlugins={stackPlugins}>{children}</ToolContentResponse>
	</MarkdownDisplayOnlyContext.Provider>;
}
