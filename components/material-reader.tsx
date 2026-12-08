"use client";

import dynamic from "next/dynamic";
import { ChevronLeftIcon, ChevronRightIcon, MessageCircleQuestion, SlidersHorizontalIcon, Trash2Icon, XIcon } from "lucide-react";
import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { MaterialReaderNavigation } from "./material-reader-navigation";
import { CITATION_MAX_TEXT_LENGTH, MATERIAL_DEMO_INSTRUCTIONS_LIMIT, SIDE_QUOTE_MAX_CHARS, passageLocation, readyDemoResult, type DemoToolInput, type JobRecord, type MaterialDemoAnchor, type MaterialReaderView, type StackReference } from "@/src/core";
import { Textarea } from "@/components/ui/textarea";
import { stackRequest } from "@/lib/stack-request";
import { JobsContext } from "./jobs-context";
import { SelectionToolbar } from "./selection-toolbar";
import { SelectionVisualCard } from "./selection-visuals";
import { materialDemoKey, materialDemoSelection, useMaterialDemoHighlights } from "./material-demo-anchor";
import { readSourceText, type CapturedSelection } from "./selection-text";
import { SideThreadBody } from "./side-thread";
import { useSideThread } from "./use-side-thread";

const PdfMaterial = dynamic(() => import("./material-reader-pdf").then(module => module.PdfMaterial),
	{ ssr: false, loading: () => <p className="p-4 text-sm" role="status">Opening PDF…</p> });
const MaterialMarkdown = dynamic(() => import("./material-reader-markdown").then(module => module.MaterialMarkdown),
	{ loading: () => <p className="p-4 text-sm" role="status">Opening document…</p> });

type TextView = Exclude<MaterialReaderView, { format: "pdf" }>;
type MaterialDemo = { job: JobRecord; anchor: MaterialDemoAnchor };
type DemoDraft = { instructions: string; revisionOf?: string; requestId?: string; submitting?: boolean; error?: string };
type DemoInstructions = Pick<DemoToolInput, "instructions" | "revisionOf">;
type CurrentDemo = { anchor: MaterialDemoAnchor; jobId?: string; pending?: boolean; draft?: DemoDraft; submitted?: DemoInstructions };

function DemoActions({ job, endpoint, onDeleted }: { job: JobRecord; endpoint: string; onDeleted: () => void }) {
	const [confirm, setConfirm] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	return confirm ? <div className="space-y-1.5">
		<p className="text-sm">Delete this demo?</p>
		<div className="flex gap-1.5">
			<Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => {
				setBusy(true);
				setError(undefined);
				void stackRequest<void>(endpoint + "/" + encodeURIComponent(job.id), { method: "DELETE" }).then(onDeleted).catch(cause => {
					setError(cause instanceof Error ? cause.message : "Could not delete the demo.");
					setBusy(false);
				});
			}}>Delete</Button>
			<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
		</div>
		{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
	</div> : <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(true)}><Trash2Icon />Delete demo</Button>;
}

function PlainMaterial({ view }: { view: TextView }) {
	const ranges = view.highlights ?? (view.highlight ? [view.highlight] : []);
	const renderText = (start: number, end: number) => {
		let last = start;
		return <>{ranges.filter(([a, b]) => a < end && b > start).map(([a, b]) => {
			const from = Math.max(a, start), to = Math.min(b, end);
			const before = view.content.slice(last, from);
			last = to;
			return <Fragment key={a}>{before}<mark data-material-highlight=""
				data-material-active={from === view.highlight?.[0] ? "" : undefined}>{view.content.slice(from, to)}</mark></Fragment>;
		})}{view.content.slice(last, end)}</>;
	};
	let start = 0;
	const paragraph = (from: number, to: number) => <span data-material-demo-block={(view.start ?? 0) + from}>{renderText(from, to)}</span>;
	return <pre className="whitespace-pre-wrap break-words font-mono text-sm leading-relaxed">
		{Array.from(view.content.matchAll(/\r?\n[^\S\r\n]*\r?\n(?:[^\S\r\n]*\r?\n)*/g), match => {
			const from = start;
			start = match.index + match[0].length;
			return <Fragment key={from}>{paragraph(from, match.index)}{match[0]}</Fragment>;
		})}{paragraph(start, view.content.length)}
	</pre>;
}

function TextMaterial({ view, sourceId, browse, browsing, choose, query, search }: {
	view: TextView; sourceId: string; browse: (cursor?: number) => void; browsing: boolean; choose: (index: number) => void;
	query: string; search: (query: string) => void;
}) {
	const scroll = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const root = scroll.current;
		if (!root) return;
		const reveal = () => {
			const mark = root.querySelector("[data-material-active]") ?? root.querySelector("[data-material-highlight]");
			if (mark) mark.scrollIntoView({ block: "center", inline: "nearest" });
			return !!mark;
		};
		root.scrollTop = 0;
		if (!view.highlight || reveal()) return;
		// The Markdown renderer is loaded only when a Markdown citation opens.
		const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
		observer.observe(root, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [view]);
	return <>
		{!browsing && <MaterialReaderNavigation precision={view.precision} count={view.matchCount} index={view.matchIndex}
			choose={choose} query={query} search={search} scope="document" together={!!view.highlights} />}
		{(view.previous !== undefined || view.next !== undefined || browsing) &&
			<div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-4 py-1.5 text-xs text-muted-foreground">
				{browsing && <Button variant="ghost" size="sm" onClick={() => browse()}>{query ? "Back to search result" : "Back to citation"}</Button>}
				{(view.previous !== undefined || view.next !== undefined) && <div className="ml-auto flex gap-1">
					<Button size="icon-sm" variant="ghost" aria-label="Previous part of document" disabled={view.previous === undefined}
						onClick={() => browse(view.previous)}><ChevronLeftIcon /></Button>
					<Button size="icon-sm" variant="ghost" aria-label="Next part of document" disabled={view.next === undefined}
						onClick={() => browse(view.next)}><ChevronRightIcon /></Button>
				</div>}
			</div>}
		<div ref={scroll} className="min-h-0 flex-1 overflow-auto overscroll-contain">
			<article data-material-selection-source={sourceId} data-material-demo-window={view.start ?? 0} className="mx-auto max-w-[78ch] px-5 py-8 sm:px-8">
				{view.format === "markdown" ? <MaterialMarkdown view={view} /> : <PlainMaterial view={view} />}
			</article>
		</div>
	</>;
}

export function MaterialReader({ chatId, reference, related, cue, onClose }: {
	chatId: string; reference: StackReference; related: string[]; cue: string; onClose: () => void;
}) {
	const heading = useId();
	const [cursor, setCursor] = useState<number>();
	const [matchIndex, setMatchIndex] = useState(0);
	const [query, setQuery] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [view, setView] = useState<MaterialReaderView>();
	const [error, setError] = useState<string>();
	const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
	const sideThread = useSideThread(chatId, []);
	const question = sideThread.state;
	const [pdfPage, setPdfPage] = useState<number>();
	const [current, setCurrent] = useState<CurrentDemo>();
	const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set());
	const jobRecords = useContext(JobsContext);
	const page = view?.format === "pdf" ? pdfPage ?? view.page : undefined;
	const windowStart = view && view.format !== "pdf" ? view.start ?? 0 : undefined;
	const windowEnd = windowStart !== undefined && view && view.format !== "pdf" ? windowStart + view.content.length : undefined;
	const onPage = (anchor: MaterialDemoAnchor) => anchor.format === "pdf" ? anchor.page === page
		: windowStart !== undefined && windowEnd !== undefined && anchor.block >= windowStart && anchor.block < windowEnd;
	const groups = useMemo(() => {
		const result = new Map<string, MaterialDemo[]>();
		for (const job of jobRecords) {
			const anchor = job.materialDemoAnchor;
			if (!anchor || job.chatId !== chatId || job.selectionSourceMaterialId !== reference.sourceId ||
				job.materialDemoDeleted || deleted.has(job.id)) continue;
			if (anchor.format === "pdf" ? anchor.page !== page :
				windowStart === undefined || windowEnd === undefined || anchor.block < windowStart || anchor.block >= windowEnd) continue;
			const key = materialDemoKey(anchor);
			const group = result.get(key) ?? [];
			group.push({ job, anchor });
			result.set(key, group);
		}
		for (const group of result.values()) group.sort((a, b) => b.job.createdAt.localeCompare(a.job.createdAt) || b.job.id.localeCompare(a.job.id));
		return result;
	}, [jobRecords, chatId, reference.sourceId, deleted, page, windowStart, windowEnd]);
	const active = current && onPage(current.anchor) ? current : undefined;
	const activeKey = active && materialDemoKey(active.anchor);
	const activeGroup = activeKey !== undefined ? groups.get(activeKey) : undefined;
	const activeIndex = activeGroup?.findIndex(demo => demo.job.id === active?.jobId) ?? -1;
	const activeJob = activeGroup?.[activeIndex]?.job;
	const starting = !!active?.pending && !activeJob;
	useEffect(() => {
		if (current?.pending && activeJob) setCurrent(current => current?.jobId === activeJob.id ? { ...current, pending: false } : current);
	}, [current?.pending, activeJob]);
	const draft = active?.draft;
	const submitted = (activeJob?.input as DemoInstructions | undefined) ?? active?.submitted;
	const shown = !!active && (!!activeJob || starting || !!draft);
	const activeAnchor = shown ? active.anchor : undefined;
	const highlights = useMemo(() => {
		const anchors = new Map(Array.from(groups, ([key, demos]) => [key, demos[0]!.anchor] as const));
		if (activeAnchor && !anchors.has(materialDemoKey(activeAnchor))) anchors.set(materialDemoKey(activeAnchor), activeAnchor);
		return anchors;
	}, [groups, activeAnchor]);
	const hit = useMaterialDemoHighlights(viewport, highlights, shown ? activeKey : undefined);
	const chooseDemo = (demo: MaterialDemo) => {
		sideThread.close();
		setCurrent({ anchor: demo.anchor, jobId: demo.job.id });
	};
	const openHighlight = (key: string | undefined) => {
		const demos = key !== undefined ? groups.get(key) : undefined;
		const demo = demos?.find(item => item.job.id === current?.jobId) ?? demos?.find(item => item.job.status === "done") ?? demos?.[0];
		if (!demo) return false;
		chooseDemo(demo);
		return true;
	};
	const base = `/api/chats/${encodeURIComponent(chatId)}/stack`;
	const selectionEndpoint = `/api/chats/${encodeURIComponent(chatId)}/selection-visual`;
	const animate = (capture: CapturedSelection) => {
		const anchor = viewport && materialDemoSelection(viewport, capture);
		if (!anchor || !onPage(anchor)) return false;
		sideThread.close();
		setCurrent({ anchor, draft: { instructions: "" } });
		return true;
	};
	const submitDemo = () => {
		if (!active || !draft || draft.submitting || (draft.revisionOf && !draft.instructions.trim())) return;
		const { anchor } = active;
		const submitting = { ...draft, requestId: draft.requestId ?? crypto.randomUUID(), submitting: true, error: undefined };
		setCurrent({ ...active, draft: submitting });
		void stackRequest<{ jobId: string }>(selectionEndpoint, {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "demo", sourceId: reference.sourceId, text: anchor.quote, anchor,
				instructions: submitting.instructions, revisionOf: submitting.revisionOf, requestId: submitting.requestId }),
		}).then(result => setCurrent(current => current?.draft === submitting ? {
			anchor, jobId: result.jobId, pending: true,
			submitted: { instructions: submitting.instructions.trim(), revisionOf: submitting.revisionOf },
		} : current)).catch(cause => {
			const error = cause instanceof Error ? cause.message : "Could not start the demo.";
			setCurrent(current => current?.draft === submitting ? { ...current, draft: { ...submitting, submitting: false, error } } : current);
		});
	};
	const ask = (capture: CapturedSelection) => {
		const anchor = viewport && materialDemoSelection(viewport, capture);
		if (!viewport || !anchor || !onPage(anchor)) return false;
		const blocks = Array.from(viewport.querySelectorAll(`[data-material-demo-block="${anchor.block}"]`));
		const text = capture.selector.text.trim();
		const context = readSourceText(blocks).text.trim().slice(0, SIDE_QUOTE_MAX_CHARS) || text;
		setCurrent(undefined);
		sideThread.open({
			anchor: { kind: "range", range: capture.range.cloneRange() },
			passage: { text },
			material: { sourceId: reference.sourceId, block: anchor.block, context,
				...(anchor.format === "pdf" ? { page: anchor.page } : {}) },
		});
		return true;
	};
	useEffect(() => {
		const abort = new AbortController();
		setError(undefined);
		setView(undefined);
		void (async () => {
			const response = await fetch(base + "/reader", { method: "POST", signal: abort.signal, headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ passageId: reference.id, excerpt: reference.excerpt, related, cue: cue.slice(0, 2000), cursor, matchIndex, query }) });
			const data = await response.json();
			if (!response.ok) throw new Error(data.error ?? "Could not open the saved material.");
			if (!abort.signal.aborted) setView(data);
		})().catch(cause => { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not open the saved material."); });
		return () => abort.abort();
	}, [base, reference, related, cue, cursor, matchIndex, query, attempt]);
	const close = () => { onClose(); return "closed" as const; };
	return <HostDialog open aria-labelledby={heading} onClose={close}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/55 p-2 sm:p-5" }}
		frame={<div className="lh-material-reader flex h-[90dvh] max-h-[70rem] w-full max-w-5xl flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xl" />}>
		<header className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
			<div className="min-w-0"><h2 id={heading} className="truncate text-lg font-semibold" title={reference.material}>{reference.material}</h2>
				<p className="truncate text-xs text-muted-foreground">{passageLocation(reference.locator)}{reference.anchor && ` · ¶ ${reference.anchor.paragraph}`}</p></div>
			{reference.locator.url && /^https?:\/\//i.test(reference.locator.url) && <a href={reference.locator.url} target="_blank" rel="noreferrer"
				className="ml-auto shrink-0 text-xs underline">Publisher’s source</a>}
			<div className={`flex shrink-0 items-center gap-1 ${reference.locator.url ? "" : "ml-auto"}`}>
				<Button type="button" aria-label="Close source reader" title="Close source reader" size="icon-sm" variant="ghost" onClick={close}><XIcon /></Button>
			</div>
		</header>
		<div className="flex min-h-0 flex-1 flex-col md:flex-row">
			<div ref={setViewport} className="flex min-h-0 min-w-0 flex-1 flex-col"
				onClick={event => {
					const selection = window.getSelection();
					if (event.detail > 1 || event.metaKey || event.ctrlKey || event.altKey ||
						(selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode))) return;
					if (!(event.target instanceof Element) || event.target.closest("button, input, textarea, select")) return;
					if (openHighlight(hit.atPoint(event.clientX, event.clientY))) event.preventDefault();
				}}
				onKeyDown={event => {
					if ((event.key === "Enter" || event.key === " ") && !event.repeat && event.target instanceof HTMLElement &&
						openHighlight(hit.atElement(event.target))) event.preventDefault();
				}}>
				{error ? <div className="p-4"><p role="alert">{error}</p><Button variant="outline" size="sm" className="mt-3" onClick={() => setAttempt(a => a + 1)}>Retry</Button></div>
				: !view ? <p role="status" className="p-4 text-sm">Opening source…</p>
				: view.format === "pdf" ? <PdfMaterial view={view} cue={cue} passageId={reference.id} sourceId={reference.sourceId} onPage={setPdfPage}
					url={base + "/sources/" + encodeURIComponent(reference.sourceId)} />
				: <TextMaterial view={view} sourceId={reference.sourceId} browse={setCursor} browsing={cursor !== undefined} query={query}
					choose={index => { setCursor(undefined); setMatchIndex(index); }}
					search={value => { setCursor(undefined); setMatchIndex(0); setQuery(value); }} />}
			</div>
			{question && <aside aria-label="Side question about the material" className="flex h-[45%] min-h-0 shrink-0 flex-col border-t p-3 md:h-auto md:w-[45%] md:border-l md:border-t-0">
				<SideThreadBody key={question.threadId} state={question}
					draft={sideThread.draftFor(question.threadId)}
					readDraft={() => sideThread.draftFor(question.threadId)}
					onDraftChange={text => sideThread.saveDraft(question.threadId, text)}
					onAsk={(text, retry, mode) => sideThread.ask(text, retry, question.threadId, mode)}
					onStop={sideThread.stop} onClose={() => sideThread.close(question.threadId)} />
			</aside>}
			{shown && <aside aria-label="Selection demo" className="min-h-0 max-h-[45%] w-full shrink-0 overflow-auto overscroll-contain border-t p-3 md:max-h-none md:w-[45%] md:border-t-0 md:border-l">
				<div className="grid gap-3">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-sm font-medium">Selection demo</h3>
						{!draft && activeGroup && activeGroup.length > 1 && activeJob && <div className="flex items-center gap-1">
							<Button type="button" variant="ghost" size="icon-sm" aria-label="Previous demo" disabled={activeIndex === 0}
								onClick={() => chooseDemo(activeGroup[activeIndex - 1]!)}><ChevronLeftIcon /></Button>
							<span className="text-xs tabular-nums">{activeIndex + 1} / {activeGroup.length}</span>
							<Button type="button" variant="ghost" size="icon-sm" aria-label="Next demo" disabled={activeIndex === activeGroup.length - 1}
								onClick={() => chooseDemo(activeGroup[activeIndex + 1]!)}><ChevronRightIcon /></Button>
						</div>}
						<Button type="button" variant="ghost" size="icon-sm" aria-label="Close demo" onClick={() => setCurrent(undefined)}><XIcon /></Button>
					</div>
					{starting && <p role="status" className="text-sm text-muted-foreground">Starting demo…</p>}
					{!draft && typeof submitted?.instructions === "string" && submitted.instructions && <details className="text-sm" open={starting || activeJob?.status === "running"}>
						<summary className="cursor-pointer text-muted-foreground">{submitted.revisionOf ? "Requested changes" : "Animation instructions"}</summary>
						<p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words">{submitted.instructions}</p>
					</details>}
					{draft && active && <form className="space-y-3" onSubmit={event => { event.preventDefault(); submitDemo(); }}>
						<blockquote className="line-clamp-4 border-l-2 pl-3 text-sm text-muted-foreground">{active.anchor.quote}</blockquote>
						<label className="block space-y-1.5 text-sm font-medium">
							<span>{draft.revisionOf ? "What should change?" : "Animation instructions (optional)"}</span>
							<Textarea value={draft.instructions} rows={4} maxLength={MATERIAL_DEMO_INSTRUCTIONS_LIMIT} required={!!draft.revisionOf}
								disabled={draft.submitting}
								placeholder={draft.revisionOf ? "Describe the changes you want…" : "Describe what to show, how it should move, or which controls to include…"}
								onChange={event => {
									const instructions = event.target.value;
									setCurrent(current => current?.draft === draft ? { ...current, draft: { instructions, revisionOf: draft.revisionOf } } : current);
								}} />
						</label>
						{draft.error && <p role="alert" className="text-sm text-destructive">{draft.error}</p>}
						<div className="flex flex-wrap gap-2">
							<Button type="submit" size="sm" disabled={draft.submitting || (!!draft.revisionOf && !draft.instructions.trim())}>
								{draft.submitting ? "Starting…" : draft.revisionOf ? "Generate revision" : "Generate demo"}
							</Button>
							<Button type="button" size="sm" variant="ghost" disabled={draft.submitting}
								onClick={() => setCurrent(draft.revisionOf ? { ...active, draft: undefined } : undefined)}>Cancel</Button>
						</div>
					</form>}
					{activeJob && <Fragment key={activeJob.id}>
						{!draft && <div className="flex flex-wrap items-start gap-1">
							{active && readyDemoResult(activeJob) && <Button type="button" variant="outline" size="sm" onClick={() => {
								setCurrent({ ...active, pending: false, draft: { instructions: "", revisionOf: activeJob.id } });
							}}>Edit demo</Button>}
							<DemoActions job={activeJob} endpoint={selectionEndpoint} onDeleted={() => {
									setDeleted(ids => new Set([...ids, activeJob.id]));
								setCurrent(current => {
									if (current?.jobId !== activeJob.id) return current;
									const next = activeGroup?.[activeIndex + 1] ?? activeGroup?.[activeIndex - 1];
									return next ? { anchor: next.anchor, jobId: next.job.id } : undefined;
								});
							}} />
						</div>}
						<SelectionVisualCard job={activeJob} />
					</Fragment>}
				</div>
			</aside>}
		</div>
		<SelectionToolbar viewport={viewport} sourceAttribute="data-material-selection-source" actions={[{
			id: "material-demo", icon: SlidersHorizontalIcon, label: "Animate", ariaLabel: "Animate selected material",
			visible: () => true,
			disabledLabel: capture => starting ? "Starting demo…" : capture.selector.text.length > CITATION_MAX_TEXT_LENGTH ? "Shorten selection"
				: viewport && materialDemoSelection(viewport, capture) ? null : "Select text in the material",
			onSelect: animate,
		}, {
			id: "material-ask", icon: MessageCircleQuestion, label: "Ask", ariaLabel: "Ask about selected material",
			visible: () => true,
			disabledLabel: capture => capture.selector.text.length > SIDE_QUOTE_MAX_CHARS ? "Shorten selection" : null,
			onSelect: ask,
		}]} />
	</HostDialog>;
}
