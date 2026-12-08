"use client";

import { BookOpenIcon, ChevronRightIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import { passageLocation, type StackReference } from "@/src/core";

const MaterialReader = dynamic(() => import("./material-reader").then(module => module.MaterialReader));

export function MaterialReferences({ chatId, references, cue }: {
	chatId: string; references: StackReference[]; cue: string;
}) {
	const [selected, setSelected] = useState<{ reference: StackReference; cue: string; related: string[] }>();
	const groups = new Map<string, StackReference[]>();
	for (const reference of references) {
		const group = groups.get(reference.sourceId) ?? [];
		group.push(reference);
		groups.set(reference.sourceId, group);
	}
	return <>
		{[...groups].map(([sourceId, entries]) => {
			const locations = entries.map(entry => passageLocation(entry.locator) + (entry.anchor ? ` · ¶ ${entry.anchor.paragraph}` : ""));
			return <div key={sourceId} className="mt-2 min-w-0">
				<h4 className="flex items-start gap-2 text-sm font-medium"><BookOpenIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
					<span className="break-words">{entries[0]!.material}</span></h4>
				<ul className="mt-1">{entries.map((entry, i) => {
					const location = locations[i]!;
					const duplicate = locations.indexOf(location) !== locations.lastIndexOf(location);
					const label = duplicate ? `${location} · Passage ${locations.slice(0, i + 1).filter(item => item === location).length}` : location;
					return <li key={entry.id}><button type="button" aria-haspopup="dialog" aria-label={`Open ${entry.material}, ${label}`}
						className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:bg-muted"
						onClick={() => setSelected({ reference: entry, cue, related: entry.anchor ? entries.filter(other =>
							other.id !== entry.id && other.anchor && passageLocation(other.locator) === passageLocation(entry.locator)).map(other => other.id) : [] })}>
						{label}<ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" /></button></li>;
				})}</ul>
			</div>;
		})}
		{selected && <MaterialReader key={selected.reference.id} chatId={chatId} reference={selected.reference} related={selected.related} cue={selected.cue} onClose={() => setSelected(undefined)} />}
	</>;
}
