"use client";

import { SearchIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { StackNode, SupplementNode } from "@/src/core";
import { StackLabel } from "./stack-label";
import { Input } from "./ui/input";

type Node = StackNode | SupplementNode;

function normalizeTitle(text: string) {
	return text.normalize("NFKD").toLowerCase().replace(/[\p{M}'’]/gu, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function StackNodeSearch({ nodes, supplements, onSelect }: {
	nodes: StackNode[]; supplements: SupplementNode[]; onSelect: (node: Node) => void;
}) {
	const listId = useId();
	const list = useRef<HTMLUListElement>(null);
	const [query, setQuery] = useState("");
	const [expanded, setExpanded] = useState(false);
	const [index, setIndex] = useState(0);
	const titles = useMemo(() => [...nodes, ...supplements].map(node => ({ node, title: normalizeTitle(node.title) })), [nodes, supplements]);
	const results = useMemo(() => {
		const needle = normalizeTitle(query);
		if (!needle) return [];
		const words = needle.split(" ");
		return titles.flatMap(({ node, title }) => {
			if (!words.every(word => title.includes(word))) return [];
			const rank = title === needle ? 0 : title.startsWith(needle) ? 1 : title.includes(needle) ? 2 : 3;
			return [{ node, rank }];
		}).sort((a, b) => a.rank - b.rank).map(({ node }) => node);
	}, [query, titles]);
	const open = expanded && !!query.trim();
	const active = Math.max(0, Math.min(index, results.length - 1));
	useEffect(() => {
		if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
	}, [open, active]);
	const select = (node: Node) => {
		setQuery("");
		setExpanded(false);
		setIndex(0);
		onSelect(node);
	};
	return <div className="relative ml-auto w-56 max-w-full">
		<SearchIcon aria-hidden="true" className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
		<Input
			type="search" role="combobox" aria-label="Search node titles" aria-autocomplete="list" aria-expanded={open}
			aria-controls={open ? listId : undefined} aria-activedescendant={open && results.length ? listId + "-" + active : undefined}
			placeholder="Search node titles…" autoComplete="off" spellCheck={false}
			value={query} className="h-8 bg-card pl-8 text-sm"
			onFocus={() => setExpanded(true)}
			onBlur={() => setExpanded(false)}
			onChange={event => { setQuery(event.target.value); setIndex(0); setExpanded(true); }}
			onKeyDown={event => {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Escape" && open) {
					event.preventDefault();
					event.stopPropagation();
					setExpanded(false);
				} else if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
					event.preventDefault();
					const next = active + (event.key === "ArrowDown" ? 1 : -1);
					setIndex(open ? (next + results.length) % results.length : 0);
					setExpanded(true);
				} else if (event.key === "Enter" && open && results[active]) {
					event.preventDefault();
					select(results[active]);
				}
			}}
		/>
		{open && <div className="absolute top-full right-0 z-30 mt-1 w-[min(24rem,calc(100vw-3rem))] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
			<ul id={listId} ref={list} role="listbox" aria-label="Matching nodes" className="max-h-64 overflow-y-auto overscroll-contain">
				{results.map((node, i) => <li key={node.id} role="presentation">
					<button type="button" id={listId + "-" + i} role="option" aria-selected={i === active} tabIndex={-1}
						className="flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-accent aria-selected:bg-accent"
						onPointerDown={event => event.preventDefault()} onClick={() => select(node)}>
						<span className="min-w-0 break-words"><StackLabel>{node.title}</StackLabel></span>
						<span className="shrink-0 text-xs text-muted-foreground">{"layer" in node ? "L" + node.layer : "Supplement"}</span>
					</button>
				</li>)}
			</ul>
			{!results.length && <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">No matching node titles.</p>}
		</div>}
	</div>;
}
