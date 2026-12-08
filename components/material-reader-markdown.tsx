"use client";

import { useMemo } from "react";
import { Streamdown } from "streamdown";
import type { Element, Root } from "hast";
import { streamdownPlugins, streamdownRehypePlugins } from "@/components/ai-elements/message";
import { MarkdownDisplayOnlyContext, mdComponents } from "@/components/md-blocks";
import type { MaterialReaderView } from "@/src/core";

/** Mark document blocks by source positions after sanitization. All blocks
 * share one Markdown document so tables, math and reference links survive. */
export function MaterialMarkdown({ view }: { view: Exclude<MaterialReaderView, { format: "pdf" }> }) {
	const plugins = useMemo(() => [...streamdownRehypePlugins, () => (tree: Root) => {
		const anchorBlocks = (parent: Root | Element) => {
			for (const node of parent.children) {
				if (node.type !== "element") continue;
				const start = node.position?.start.offset;
				const paragraph = /^(p|pre|table|h[1-6])$/.test(node.tagName) ||
					(node.tagName === "li" && !node.children.some(child => child.type === "element" && child.tagName === "p"));
				if (paragraph && start !== undefined && start < view.content.length) {
					node.properties["data-material-demo-block"] = (view.start ?? 0) + start;
				} else {
					anchorBlocks(node);
				}
			}
		};
		anchorBlocks(tree);
		const ranges = view.highlights ?? (view.highlight ? [view.highlight] : []);
		if (!ranges.length) return;
		tree.children = tree.children.map(node => {
			const start = node.position?.start.offset, end = node.position?.end.offset;
			if (node.type !== "element" || start === undefined || end === undefined || !ranges.some(([a, b]) => start < b && end > a)) return node;
			const active = view.highlight && start < view.highlight[1] && end > view.highlight[0];
			return { type: "element", tagName: "div", properties: { "data-material-highlight": "", ...(active && { "data-material-active": "" }) }, children: [node] };
		});
	}], [view.content.length, view.start, view.highlight, view.highlights]);
	return <MarkdownDisplayOnlyContext.Provider value={true}>
		<Streamdown mode="static" className="lh-prose" controls={false} parseIncompleteMarkdown={false} components={mdComponents}
			plugins={streamdownPlugins} rehypePlugins={plugins} linkSafety={{ enabled: false }}>
			{view.content + (view.definitions ? "\n\n" + view.definitions : "")}
		</Streamdown>
	</MarkdownDisplayOnlyContext.Provider>;
}
