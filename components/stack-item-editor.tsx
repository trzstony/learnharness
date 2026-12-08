"use client";

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ImagePlus, MessageCircleQuestion, Video } from "lucide-react";
import { clipTimes, SIDE_QUOTE_MAX_CHARS, STACK_NOTE_IMAGE_LIMIT, videoClip, type StackAnnotation } from "@/src/core";
import { stackRequest } from "@/lib/stack-request";
import { Button } from "./ui/button";
import { StackNoteMarkdown } from "./stack-note-markdown";
import { SelectionToolbar } from "./selection-toolbar";
import { SideThreadBody } from "./side-thread";
import { useSideThread } from "./use-side-thread";

type SavedText = { explanation: string | null; notes: string | null };
type Draft = { text: string; previous: SavedText };
type EditorContext = {
	stackId: string;
	annotations?: Record<string, StackAnnotation>;
	drafts: Map<string, Draft>;
	onSave: (key: string, annotation: StackAnnotation) => void;
};
const Context = createContext<EditorContext | null>(null);

export function StackEditors({ stackId, annotations, onSave, children }: Omit<EditorContext, "drafts"> & { children: ReactNode }) {
	const drafts = useRef(new Map<string, Draft>());
	return <Context.Provider value={{ stackId, annotations, onSave, drafts: drafts.current }}>{children}</Context.Provider>;
}

function StackNoteView({ stackId, itemKey, onEdit, children }: { stackId: string; itemKey: string; onEdit: () => void; children: ReactNode }) {
	const viewportId = useId();
	const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
	const panel = useRef<HTMLElement>(null);
	const side = useSideThread(stackId, []);
	const question = side.state;
	const threadId = question?.threadId;
	useEffect(() => { if (threadId) panel.current?.scrollIntoView({ block: "nearest" }); }, [threadId]);
	return <div id={viewportId} ref={setViewport} className="min-w-0 space-y-2">
		<div data-stack-note-source={itemKey} className="space-y-2">{children}</div>
		<Button type="button" size="sm" variant="ghost" onClick={onEdit}>Edit</Button>
		{question && <aside ref={panel} aria-label="Side question about the note" className="flex max-h-[min(22rem,50dvh)] flex-col rounded-lg border bg-card p-3">
			<SideThreadBody key={question.threadId} state={question} draft={side.draftFor(question.threadId)}
				readDraft={() => side.draftFor(question.threadId)} onDraftChange={text => side.saveDraft(question.threadId, text)}
				onAsk={(text, retry, mode) => side.ask(text, retry, question.threadId, mode)} onStop={side.stop}
				onClose={() => side.close(question.threadId)} />
		</aside>}
		<SelectionToolbar viewport={viewport} sourceAttribute="data-stack-note-source" zIndex={200} actions={[{
			id: "stack-note-ask", icon: MessageCircleQuestion, label: "Ask", ariaLabel: "Ask about selected note text",
			visible: () => true, disabledLabel: ({ selector }) => selector.text.length > SIDE_QUOTE_MAX_CHARS ? "Shorten selection" : null,
			onSelect: ({ range, selector }) => {
				side.open({ anchor: { kind: "range", range: range.cloneRange() }, passage: { text: selector.text }, stackNote: itemKey });
				return true;
			},
		}]} />
	</div>;
}

const inputStyle = "w-full min-w-0 rounded border bg-background px-2 py-1.5 text-sm";
function ClipForm({ insert, cancel }: { insert: (text: string) => void; cancel: () => void }) {
	const [url, setUrl] = useState("");
	const [start, setStart] = useState("0:00"), [end, setEnd] = useState("");
	const [error, setError] = useState("");
	return <fieldset className="space-y-2 rounded-md border p-2">
		<legend className="px-1 text-xs font-semibold">Video clip</legend>
		<label className="block">Video URL<input type="url" className={inputStyle} placeholder="YouTube, Vimeo, or a video file"
			value={url} onChange={e => {
				const value = e.target.value;
				setUrl(value);
				const times = clipTimes(value);
				if (times?.start) setStart(times.start);
				if (times?.end) setEnd(times.end);
			}} /></label>
		<div className="grid grid-cols-2 gap-2">
			<label>Start<input className={inputStyle} value={start} placeholder="0:30" onChange={e => setStart(e.target.value)} /></label>
			<label>End<input className={inputStyle} value={end} placeholder="1:15" onChange={e => setEnd(e.target.value)} /></label>
		</div>
		{error && <p role="alert" className="text-destructive">{error}</p>}
		<Button type="button" size="sm" variant="outline" onClick={() => {
			const clip = videoClip(url, { start, end });
			if (!clip) { setError("Enter a video URL and two timestamps in seconds or minutes:seconds. End must be after start."); return; }
			insert("[Video clip](<" + clip.url + ">)");
		}}>Insert clip</Button>{" "}
		<Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel clip</Button>
	</fieldset>;
}

export function StackItemEditor({ itemKey, original, children }: { itemKey: string; original?: string; children: ReactNode }) {
	const context = useContext(Context)!;
	const { stackId, annotations, drafts, onSave } = context;
	const annotation = annotations?.[itemKey] ?? {};
	const previous = { explanation: annotation.explanation ?? null, notes: annotation.notes ?? null };
	const text = [annotation.explanation ?? original, annotation.notes].filter(Boolean).join("\n\n");
	const [draft, setDraft] = useState<Draft | undefined>(() => drafts.get(itemKey));
	const [clipForm, setClipForm] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const file = useRef<HTMLInputElement>(null), textarea = useRef<HTMLTextAreaElement>(null);
	const endpoint = "/api/chats/" + encodeURIComponent(stackId) + "/stack/notes";
	const change = (next?: Draft) => {
		if (next) drafts.set(itemKey, next);
		else drafts.delete(itemKey);
		setDraft(next);
	};
	const edit = () => {
		change({ text, previous });
		setError(""); setClipForm(false);
	};
	const insert = (markdown: string) => {
		if (!draft) return;
		const left = textarea.current?.selectionStart ?? draft.text.length, right = textarea.current?.selectionEnd ?? left;
		const before = draft.text.slice(0, left), after = draft.text.slice(right);
		const prefix = before && !before.endsWith("\n\n") ? "\n\n" : "";
		const suffix = after && !after.startsWith("\n\n") ? "\n\n" : "";
		change({ ...draft, text: before + prefix + markdown + suffix + after });
		requestAnimationFrame(() => {
			textarea.current?.focus();
			textarea.current?.setSelectionRange(left + prefix.length + markdown.length, left + prefix.length + markdown.length);
		});
	};
	async function upload(image: File) {
		if (busy) return;
		if (image.size > STACK_NOTE_IMAGE_LIMIT) { setError("Images can be up to 12 MiB."); return; }
		setBusy(true); setError("");
		try {
			const body = new FormData();
			body.append("file", image);
			const result = await stackRequest<{ url: string }>(endpoint + "/images", { method: "POST", body });
			const alt = image.name.replace(/\.[^.]+$/, "").replace(/[[\]\\\r\n]/g, " ") || "Image";
			insert("![" + alt + "](" + result.url + ")");
		} catch (cause) { setError(cause instanceof Error ? cause.message : "Image upload failed."); }
		finally { setBusy(false); }
	}
	async function save() {
		if (!draft || busy) return;
		setBusy(true); setError("");
		try {
			const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ key: itemKey, previous: draft.previous, value: draft.text === original ? "" : draft.text }) });
			const result = await response.json();
			if (response.status === 409 && result.annotation) onSave(itemKey, result.annotation);
			if (!response.ok) throw new Error(result.error ?? "Could not save this edit.");
			onSave(itemKey, result); change();
		} catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save this edit."); }
		finally { setBusy(false); }
	}
	if (!draft) return <StackNoteView key={itemKey} itemKey={itemKey} stackId={stackId} onEdit={edit}>
		{annotation.explanation ? <StackNoteMarkdown>{annotation.explanation}</StackNoteMarkdown> : children}
		{annotation.notes && <StackNoteMarkdown>{annotation.notes}</StackNoteMarkdown>}
	</StackNoteView>;

	const conflict = draft.previous.explanation !== previous.explanation || draft.previous.notes !== previous.notes;
	return <div className="space-y-2">
		<fieldset disabled={busy} className="min-w-0 space-y-2">
			<textarea ref={textarea} aria-label="Edit text"
				className={inputStyle + " block min-h-32 resize-y font-mono"} value={draft.text} placeholder="Write in Markdown…"
				onChange={e => change({ ...draft, text: e.target.value })} onPaste={e => {
					const image = Array.from(e.clipboardData.files).find(f => f.type.startsWith("image/"));
					if (image) { e.preventDefault(); void upload(image); }
				}} />
			<div className="flex flex-wrap gap-1">
				<input ref={file} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" onChange={e => {
					const image = e.target.files?.[0]; e.target.value = ""; if (image) void upload(image);
				}} />
				<Button type="button" variant="outline" size="sm" onClick={() => file.current?.click()}><ImagePlus />Image</Button>
				<Button type="button" variant="outline" size="sm" onClick={() => setClipForm(!clipForm)}><Video />Video clip</Button>
			</div>
			{clipForm && <ClipForm insert={markdown => { insert(markdown); setClipForm(false); }} cancel={() => setClipForm(false)} />}
			{original && !draft.text.trim() && <p className="text-xs text-muted-foreground">
				Saving a blank edit restores the original explanation.
			</p>}
			{conflict && <div className="space-y-2 rounded border p-2"><p>This text has a newer saved version.</p>
				<StackNoteMarkdown>{text}</StackNoteMarkdown>
				<Button type="button" size="sm" variant="outline" onClick={() => {
					change({ ...draft, previous }); setError("");
				}}>Keep my edit</Button></div>}
			<div className="flex flex-wrap gap-1">
				<Button type="button" size="sm" disabled={!!conflict} onClick={() => void save()}>Save</Button>
				<Button type="button" size="sm" variant="ghost" onClick={() => change()}>Cancel</Button>
			</div>
		</fieldset>
		{busy && <p role="status">Saving…</p>}
		{error && <p role="alert" className="text-destructive">{error}</p>}
	</div>;
}
