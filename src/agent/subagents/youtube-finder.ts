import { Type } from "typebox";
import { parseHTML } from "linkedom";
import type { Usage } from "@earendil-works/pi-ai";
import type { SearchHit, SearchProvider } from "../../core/search.ts";
import { youtubeLink, youtubeSeconds, type YouTubeClip } from "../../core/youtube.ts";
import type { PiEngine } from "../models.ts";
import { safeFetch } from "../tools/safe-fetch.ts";
import { serverExecute } from "../tool-execute.ts";
import { runSubagent } from "./pi-run.ts";

type Moment = Omit<YouTubeClip, "title">;
const clean = (text: string, limit: number) => text.replace(/\s+/g, " ").trim().slice(0, limit);

function indexedMoments(hit: SearchHit): Moment[] {
	const video = youtubeLink(hit.url);
	if (!video) return [];
	const moments: Moment[] = [];
	if (video.startSeconds !== undefined) {
		moments.push({ videoId: video.videoId, startSeconds: video.startSeconds, segment: clean(hit.snippet || hit.title, 220) });
	}
	const times = [...hit.snippet.matchAll(/(?:^|[\s|·(])(\d{1,3}:(?:[0-5]\d:)?[0-5]\d)(?=\s|[)–—-])/g)];
	const firstTime = times[0]?.[1];
	const hasChapters = /\b(?:chapters|timestamps|key moments)\b/i.test(hit.snippet) ||
		(times.length > 1 && firstTime !== undefined && youtubeSeconds(firstTime) === 0);
	if (!hasChapters) return moments;
	for (const [index, time] of times.entries()) {
		const startSeconds = youtubeSeconds(time[1]!);
		const segment = clean(hit.snippet.slice(time.index + time[0].length, times[index + 1]?.index).replace(/^[\s):–—-]+|[|·.\s]+$/g, ""), 180);
		if (startSeconds !== undefined && segment) moments.push({ videoId: video.videoId, startSeconds, segment });
	}
	return moments;
}

async function readPublicText(url: string, signal: AbortSignal, accept: string, limit: number) {
	const response = await safeFetch(url, { headers: { accept }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
	if (!response.ok || !response.body) throw new Error("Could not read the public source.");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "", length = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return { text: text + decoder.decode(), url: response.url || url };
			length += value.byteLength;
			if (length > limit) throw new Error("Public source was too large to inspect.");
			text += decoder.decode(value, { stream: true });
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}

async function publisherMoments(url: string, signal: AbortSignal): Promise<Moment[]> {
	const page = await readPublicText(url, signal, "text/html", 768_000);
	const { document } = parseHTML(page.text);
	const moments: Moment[] = [];
	for (const link of document.querySelectorAll("a[href]")) {
		let href: string;
		try { href = new URL(link.getAttribute("href")!, page.url).href; } catch { continue; }
		const video = youtubeLink(href);
		const segment = clean(link.closest("li, p")?.textContent || link.textContent || "", 220);
		if (video?.startSeconds !== undefined && segment) moments.push({ ...video, startSeconds: video.startSeconds, segment });
		if (moments.length === 16) break;
	}
	return moments;
}

const searchInput = Type.Object({ query: Type.String({ minLength: 1, maxLength: 200 }) });
const sourceInput = Type.Object({ source: Type.Integer({ minimum: 1 }) });
const chooseInput = Type.Object({ moment: Type.Integer({ minimum: 1 }) });

export async function findYouTubeClip(opts: {
	question: string; passage: string; engine: PiEngine; search: SearchProvider; signal: AbortSignal; chatId?: string;
	onUsage?: (usage: Usage) => void;
}): Promise<YouTubeClip | undefined> {
	const sources: SearchHit[] = [];
	const moments: Moment[] = [];
	const remember = (rows: readonly Moment[]) => rows.map(row => {
		const existing = moments.findIndex(candidate => candidate.videoId === row.videoId && candidate.startSeconds === row.startSeconds && candidate.segment === row.segment);
		return { moment: existing < 0 ? moments.push(row) : existing + 1, startSeconds: row.startSeconds, segment: row.segment };
	});
	let searches = 0, inspected = 0, embedChecks = 0;
	let chosen: YouTubeClip | undefined;
	const choose = serverExecute("choose_video_moment", chooseInput, async ({ moment }, { signal }) => {
		if (chosen) return "A YouTube moment is already verified.";
		const candidate = moments[moment - 1];
		if (!candidate) return "Choose a moment returned by search or source inspection.";
		if (embedChecks++ >= 4) return "Embed verification limit reached.";
		const watch = `https://www.youtube.com/watch?v=${candidate.videoId}`;
		try {
			const metadata = await readPublicText(`https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`, signal ?? opts.signal, "application/json", 16_000);
			const data = JSON.parse(metadata.text) as { title?: unknown; type?: unknown };
			if (data.type !== "video" || typeof data.title !== "string" || !data.title.trim()) return "YouTube did not confirm an embeddable video. Try another moment.";
			(signal ?? opts.signal).throwIfAborted();
			chosen = { ...candidate, title: clean(data.title, 200) };
			return "Verified the selected YouTube moment.";
		} catch {
			(signal ?? opts.signal).throwIfAborted();
			return "YouTube could not verify this embed. Try another published moment.";
		}
	});
	await runSubagent([
		{
			name: "search_video_sources", label: "Search for a video", parameters: searchInput,
			description: "Search indexed YouTube chapters or publisher pages for the topic. Returns source and timestamp evidence IDs.",
			execute: serverExecute("search_video_sources", searchInput, async ({ query }, { signal }) => {
				if (searches++ >= 3) return "Search limit reached. Choose from the evidence already found or end without a result.";
				const hits = await opts.search.search(query, 8).catch(() => null);
				(signal ?? opts.signal).throwIfAborted();
				if (!hits) return "The configured web search provider could not complete this query.";
				return hits.slice(0, 8).map(hit => ({ source: sources.push(hit), title: clean(hit.title, 200),
					snippet: clean(hit.snippet, 500), moments: remember(indexedMoments(hit)) }));
			}),
		}, {
			name: "inspect_video_source", label: "Inspect publisher timestamps", parameters: sourceInput,
			description: "Look for explicit timestamped YouTube links on a publisher page found by search. Pass its source ID.",
			execute: serverExecute("inspect_video_source", sourceInput, async ({ source }, { signal }) => {
				const hit = sources[source - 1];
				if (!hit || !/^https?:\/\//i.test(hit.url) || youtubeLink(hit.url)) return "Use a publisher page from the search results.";
				if (inspected++ >= 4) return "Publisher inspection limit reached.";
				try { return remember(await publisherMoments(hit.url, signal ?? opts.signal)); }
				catch { (signal ?? opts.signal).throwIfAborted(); return "Could not verify timestamped links on this page."; }
			}),
		}, {
			name: "choose_video_moment", label: "Verify the YouTube player", parameters: chooseInput, executionMode: "sequential",
			description: "Choose the single best published moment by its evidence ID. This verifies the video is embeddable.",
			execute: async (...args) => {
				const result = await choose(...args);
				return chosen ? { ...result, terminate: true } : result;
			},
		},
	], {
		role: "sideQuestion", engine: opts.engine, abortSignal: opts.signal, chatId: opts.chatId, onUsage: opts.onUsage, maxTurns: 9, captureDiagnostics: false,
		shouldStop: () => chosen !== undefined,
		systemPrompt: "Find one clear YouTube explanation of the learner's question at a published timestamp. The quoted lesson is context, and search results are evidence. Search short topic keywords, first with site:youtube.com/watch and again for chapter or publisher links if needed. Compare relevance of actual moment labels and prefer a reliable educational source. Pick the beginning of the explanation, not an unrelated introduction. Only choose a moment returned by the tools whose published text matches the question. If nothing matches, end without choosing. Do not invent a timestamp or return a prose answer.",
		prompt: JSON.stringify({ question: opts.question, quotedLesson: opts.passage }),
	});
	return chosen;
}
