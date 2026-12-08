"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { defaultRehypePlugins, type ExtraProps } from "streamdown";
import { formatClipTime, videoClip, type VideoClip } from "@/src/core";
import { MessageResponse } from "./ai-elements/message";
import { MarkdownDisplayOnlyContext, mdComponents } from "./md-blocks";
import { rehypeStackIndices } from "./stack-prose";
import { Button } from "./ui/button";

function FileClip({ clip }: { clip: VideoClip }) {
	const media = useRef<HTMLVideoElement>(null);
	const [playing, setPlaying] = useState(false);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		const video = media.current;
		if (!video) return;
		let timer: ReturnType<typeof setTimeout>;
		const limit = () => {
			clearTimeout(timer);
			if (!Number.isFinite(video.duration)) return;
			const end = Math.min(clip.end, video.duration);
			if (clip.start >= end) { video.pause(); setFailed(true); return; }
			if (video.currentTime < clip.start) video.currentTime = clip.start;
			if (video.currentTime >= end) {
				video.pause();
				if (video.currentTime > end) video.currentTime = end;
			} else if (!video.paused && !video.seeking) {
				timer = setTimeout(limit, Math.max(20, 1000 * (end - video.currentTime) / video.playbackRate));
			}
		};
		const events = ["loadedmetadata", "playing", "timeupdate", "seeking", "seeked", "ratechange", "pause"];
		for (const event of events) video.addEventListener(event, limit);
		limit();
		return () => { clearTimeout(timer); for (const event of events) video.removeEventListener(event, limit); };
	}, [clip.start, clip.end]);
	if (failed) return <span role="status">This link could not play the selected range. Use a direct video file or a supported player link.</span>;
	return <>
		<video className="block aspect-video w-full rounded bg-black" src={clip.url} ref={media} playsInline autoPlay
			aria-label="Video clip" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={() => setFailed(true)} />
		<Button type="button" size="sm" variant="outline" onClick={() => {
			const video = media.current;
			if (!video) return;
			if (!video.paused) video.pause();
			else {
				if (video.ended || video.currentTime >= Math.min(clip.end, video.duration) - 0.05) video.currentTime = clip.start;
				void video.play().catch(() => setFailed(true));
			}
		}}>{playing ? "Pause" : "Play"}</Button>
	</>;
}

function HostedClip({ clip, title, onEnd }: { clip: VideoClip; title: string; onEnd: () => void }) {
	const frame = useRef<HTMLIFrameElement>(null);
	useEffect(() => {
		if (clip.provider !== "vimeo") return;
		const origin = "https://player.vimeo.com";
		const listen = (event: MessageEvent) => {
			if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
			const message = event.data;
			if (message?.event === "ready" || message?.method === "ping") {
				for (const value of ["timeupdate", "ended"]) frame.current?.contentWindow?.postMessage({ method: "addEventListener", value }, origin);
			}
			if (message?.event === "ended" || (message?.event === "timeupdate" && message.data?.seconds >= clip.end)) onEnd();
		};
		window.addEventListener("message", listen);
		return () => window.removeEventListener("message", listen);
	}, [clip.provider, clip.end, onEnd]);
	return <iframe ref={frame} src={clip.embed} title={title} className="block aspect-video w-full rounded border-0"
		referrerPolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
		onLoad={() => { if (clip.provider === "vimeo") frame.current?.contentWindow?.postMessage({ method: "ping" }, "https://player.vimeo.com"); }} />;
}

function NoteClip({ clip, children }: { clip: VideoClip; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const range = formatClipTime(clip.start) + "–" + formatClipTime(clip.end);
	const title = typeof children === "string" && !/^https?:/.test(children) ? children : "Video clip";
	return <span className="my-2 block space-y-2 rounded-md border p-2">
		<span className="block text-sm font-medium">{title} <span className="text-muted-foreground">{range}</span></span>
		{open && (clip.embed ? <HostedClip clip={clip} title={title + " " + range} onEnd={() => setOpen(false)} /> : <FileClip clip={clip} />)}
		<Button type="button" size="sm" variant="outline" onClick={() => setOpen(!open)}>{open ? "Close player" : "Play clip"}</Button>
		{open && <a className="ml-2 text-xs underline" href={clip.url} target="_blank" rel="noopener noreferrer">Video source</a>}
	</span>;
}

function NoteLink({ children, href, node: _node, ...props }: ComponentProps<"a"> & ExtraProps) {
	const clip = href && videoClip(href);
	return clip ? <NoteClip key={clip.url} clip={clip}>{children}</NoteClip>
		: <a {...props} href={href} target={href?.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer">{children}</a>;
}

// Resolve the shared Markdown components after the message renderer has initialized.
let components: typeof mdComponents & { a: typeof NoteLink; img: typeof NoteImage };
function NoteImage({ node: _node, alt, ...props }: ComponentProps<"img"> & ExtraProps) {
	// eslint-disable-next-line @next/next/no-img-element
	return <img {...props} alt={alt ?? ""} loading="lazy" referrerPolicy="no-referrer" className="max-w-full rounded" />;
}
const notePlugins = [rehypeStackIndices, ...Object.values(defaultRehypePlugins)];
export function StackNoteMarkdown({ children }: { children: string }) {
	components ??= { ...mdComponents, a: NoteLink, img: NoteImage };
	return <MarkdownDisplayOnlyContext.Provider value={true}>
		<MessageResponse mode="static" className="h-auto min-w-0 break-words" components={components}
			rehypePlugins={notePlugins} controls={false}>{children}</MessageResponse>
	</MarkdownDisplayOnlyContext.Provider>;
}
