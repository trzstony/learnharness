"use client";

import { StackLabel } from "./stack-label";
import { CheckIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StackProse } from "./stack-prose";
import { stackRequest } from "@/lib/stack-request";
import { MaterialReferences } from "./material-references";
import { useServerEvent } from "./server-events";
import { slideSupplementProposals, SUPPLEMENT_CONTENT_LIMIT, SUPPLEMENT_TITLE_LIMIT, type StackAnswerCard, type StackPresentation,
	type SupplementProposal, type SupplementReview, type SupplementStatus } from "@/src/core";

export function StackNodeSlide({ node }: { node: StackPresentation }) {
	return <section aria-label={node.title} className="space-y-2 py-4">
		<h2 className="font-display text-3xl font-semibold"><StackLabel>{node.title}</StackLabel></h2>
		<StackProse>{node.summary}</StackProse>
	</section>;
}

function SupplementReviewCard({ chatId, callId, index, proposal, busy }: {
	chatId: string; callId: string; index: number; proposal: SupplementProposal; busy: boolean;
}) {
	const url = `/api/chats/${encodeURIComponent(chatId)}/stack/supplements/${encodeURIComponent(callId)}?index=${index}`;
	const [status, setStatus] = useState<SupplementStatus>();
	const [editing, setEditing] = useState(false);
	const [title, setTitle] = useState(proposal.title);
	const [summary, setSummary] = useState(proposal.summary);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [retry, setRetry] = useState(0);
	const heading = useId();
	useServerEvent("record-changed", event => { if (event.chatId === chatId) setRetry(value => value + 1); });
	useEffect(() => {
		if (saving) return;
		const abort = new AbortController();
		stackRequest<SupplementStatus>(url, { signal: abort.signal, cache: "no-store" }).then(result => {
			if (abort.signal.aborted) return;
			setStatus(result);
			setError("");
		}).catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); });
		return () => abort.abort();
	}, [url, busy, retry, saving]);
	async function decide(review: SupplementReview) {
		setSaving(true);
		setError("");
		try {
			const result = await stackRequest<SupplementStatus>(url, {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(review),
			});
			setStatus(result);
			setEditing(false);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not save your decision.");
		} finally { setSaving(false); }
	}
	const added = status?.state === "added" ? status.node : undefined;
	const declined = status?.state === "declined";
	const removed = status?.state === "removed";
	const ready = status?.state === "available" && !saving;
	const edit = editing && !added && !declined && !removed;
	const content = added ?? proposal;
	const connections = proposal.relatedNodes.filter(node => !added || added.relatedNodeIds.includes(node.id)).map(node => ({
		...node, explanation: added ? added.connectionNotes?.[node.id] : node.explanation,
	}));
	const connectedTitles = <>Connects to {connections.map((node, i) => <span key={node.id}>{i > 0 && " · "}<StackLabel>{node.title}</StackLabel></span>)}</>;
	return <article aria-labelledby={heading} className="space-y-2 border-t border-current/15 pt-3 text-sm">
		{edit ? <div className="space-y-2">
			<h4 id={heading} className="sr-only">Edit {proposal.title}</h4>
			<label className="block font-medium">Topic<Input autoFocus value={title} disabled={saving} maxLength={SUPPLEMENT_TITLE_LIMIT}
				onChange={event => setTitle(event.target.value)} /></label>
			<label className="block font-medium">Node content<Textarea value={summary} disabled={saving} rows={4} maxLength={SUPPLEMENT_CONTENT_LIMIT}
				onChange={event => setSummary(event.target.value)} /></label>
		</div> : <>
			<h4 id={heading} className="font-semibold"><StackLabel>{content.title}</StackLabel></h4>
			<StackProse>{content.summary}</StackProse>
		</>}
		{connections.length > 0 && (!edit && connections.some(node => node.explanation) ? <details>
			<summary className="cursor-pointer text-muted-foreground">{connectedTitles}</summary>
			<dl className="mt-2 space-y-2">{connections.map(node => node.explanation && <div key={node.id}>
				<dt className="font-medium"><StackLabel>{node.title}</StackLabel></dt>
				<dd><StackLabel>{node.explanation}</StackLabel></dd>
			</div>)}</dl>
		</details> : <p className="text-muted-foreground">{connectedTitles}</p>)}
		{added ? <p role="status" className="flex items-center gap-1.5 font-medium"><CheckIcon aria-hidden="true" className="size-4" />Approved and added to your map</p>
			: removed ? <p role="status" className="text-muted-foreground">Removed from map</p>
			: declined ? <p role="status" className="text-muted-foreground">Proposal declined</p> : <>
				<p>Approve this topic and content for your map?</p>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="button" size="sm" disabled={!ready || !title.trim() || !summary.trim()}
						onClick={() => decide({ decision: "approve", title, summary })}>{saving ? "Saving…" : "Approve node"}</Button>
					<Button type="button" size="sm" variant="outline" disabled={!ready} onClick={() => {
						if (edit) { setTitle(proposal.title); setSummary(proposal.summary); }
						setEditing(!edit);
					}}>{edit ? "Cancel edits" : "Edit"}</Button>
					<Button type="button" size="sm" variant="ghost" disabled={!ready} onClick={() => decide({ decision: "decline" })}>Decline</Button>
					{status?.state === "pending" && <span role="status" className="text-muted-foreground">Saving slide…</span>}
				</div>
			</>}
		{error && <div role="alert" className="flex items-center gap-2 text-destructive">{error}
			{(!status || status.state === "pending") && <Button type="button" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button>}
		</div>}
	</article>;
}

export function StackMaterialCard({ chatId, callId, busy = false, card, explanation = "" }: {
	chatId: string; callId: string; busy?: boolean; card: StackAnswerCard; explanation?: string;
}) {
	const proposals = slideSupplementProposals(card);
	if (proposals.length) return <section aria-label="Supplementary material" className="my-3 space-y-3 rounded-lg border border-current/20 p-4">
		<h3 className="font-semibold">Supplementary material</h3>
		<p role="status" className="text-sm">This question goes beyond the passages in your material.</p>
		{proposals.map((proposal, index) => <SupplementReviewCard key={`${chatId}/${callId}/${index}`} chatId={chatId} callId={callId} index={index} proposal={proposal} busy={busy} />)}
	</section>;
	if (card.unverified) return <p className="my-2 text-sm font-medium opacity-75">Source check unavailable</p>;
	if (!card.fromMaterial) return <p className="my-2 text-sm font-medium opacity-75">Not from your material</p>;
	return <section aria-label="From your material" className="my-3 max-h-72 overflow-y-auto rounded-lg border border-current/20 p-3 text-sm">
		<h3 className="font-semibold">From your material</h3>
		<MaterialReferences chatId={chatId} references={card.passages} cue={card.question + "\n" + explanation} />
	</section>;
}
