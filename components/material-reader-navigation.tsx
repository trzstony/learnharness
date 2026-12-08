"use client";

import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MaterialMatch } from "@/src/core";

export function MaterialReaderNavigation({ precision, index, count, choose, query, search, scope, together }: {
	precision: MaterialMatch["precision"]; index: number; count: number; choose: (index: number) => void;
	query: string; search: (query: string) => void; scope: "page" | "document"; together?: boolean;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(query);
	const label = { paragraph: count > 1 ? "Matching passages" : "Matching paragraph", excerpt: "Quoted passage", suggested: together ? (count > 1 ? "Suggested passages" : "Suggested passage") : "Suggested paragraph",
		passage: "Cited passage", location: scope === "page" ? "Original page" : "Original section",
		search: count ? "Search result" : "No matching text" }[precision];
	const open = editing || !!query;
	return <div aria-label="Passage navigation" className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
		<span role="status">{label}{count > 1 && ` · ${index + 1} of ${count}`}</span>
		{count > 1 && <div className="flex gap-0.5">
			<Button size="icon-sm" variant="ghost" aria-label="Previous matching paragraph" disabled={index === 0} onClick={() => choose(index - 1)}><ChevronLeftIcon /></Button>
			<Button size="icon-sm" variant="ghost" aria-label="Next matching paragraph" disabled={index >= count - 1} onClick={() => choose(index + 1)}><ChevronRightIcon /></Button>
		</div>}
		{open ? <form className="ml-auto flex min-w-0 items-center gap-1" onSubmit={e => {
			e.preventDefault();
			if (draft.trim()) search(draft.trim());
		}}>
			<Input aria-label={`Find text in this ${scope}`} placeholder={`Find in ${scope}`} maxLength={240} value={draft}
				autoFocus={editing} onChange={e => setDraft(e.target.value)} className="h-7 w-36" />
			<Button type="submit" size="sm" variant="outline" disabled={!draft.trim()}>Find</Button>
			<Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(""); if (query) search(""); }}>Close search</Button>
		</form> : <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing(true)}><SearchIcon />Find text</Button>}
	</div>;
}
