"use client";

import { SlidersHorizontalIcon } from "lucide-react";
import { CITATION_MAX_TEXT_LENGTH, readyDemoResult, readyVisualResult, type JobRecord } from "@/src/core";
import { DemoOutputCard } from "./artifacts/demo-card";
import { DispatchCard } from "./artifacts/dispatch-card";
import { VisualOutputCard } from "./artifacts/visual-card";
import type { SelectionAction } from "./selection-toolbar";

export function createSelectionDemoAction(start: (messageId: string, text: string) => void): SelectionAction {
	return {
		id: "selection-demo",
		label: "Demo",
		ariaLabel: "Create an interactive demo of this selection",
		icon: SlidersHorizontalIcon,
		iconOnly: true,
		visible: () => true,
		disabledLabel: ({ selector }) => selector.text.length > CITATION_MAX_TEXT_LENGTH ? "Shorten selection" : null,
		onSelect: ({ messageId, selector }) => {
			start(messageId, selector.text);
			return true;
		},
	};
}

export function SelectionVisualCard({ job }: { job: JobRecord }) {
	const messageId = `steer_${job.id}`;
	const demo = readyDemoResult(job);
	if (demo) return <DemoOutputCard output={demo} messageId={messageId} />;
	const image = readyVisualResult(job);
	if (image) return <VisualOutputCard output={image} messageId={messageId} />;
	if (job.activity === "aborted") return <p className="text-xs text-muted-foreground">{job.kind === "demo" ? "Demo" : "Image"} stopped</p>;
	return <DispatchCard kind={job.kind} toolCallId={job.toolCallId} />;
}
