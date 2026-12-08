import { youtubeLink, youtubeSeconds } from "./youtube.ts";

export interface VideoClip {
	url: string;
	start: number;
	end: number;
	provider: "youtube" | "vimeo" | "file";
	embed?: string;
}

export function formatClipTime(seconds: number) {
	return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

export function clipTimes(input: string) {
	let url: URL;
	try { url = new URL(input); } catch { return; }
	if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
	const fragment = new URLSearchParams(url.hash.slice(1));
	const times = fragment.get("t")?.split(",");
	const start = times?.[0] ?? url.searchParams.get("start") ?? url.searchParams.get("t") ?? "";
	const end = times?.[1] ?? fragment.get("end") ?? url.searchParams.get("end") ?? "";
	return { url, start, end };
}

/** A clip is ordinary Markdown link data, portable along with the rest of the note. */
export function videoClip(input: string, range?: { start: string; end: string }): VideoClip | undefined {
	const parsed = clipTimes(input);
	if (!parsed) return;
	const { url } = parsed;
	const start = youtubeSeconds((range ?? parsed).start.trim() || "0"), end = youtubeSeconds((range ?? parsed).end.trim());
	if (start === undefined || end === undefined || end <= start) return;
	const youtube = youtubeLink(url.href);
	if (youtube) {
		const id = youtube.videoId;
		return { provider: "youtube", start, end, url: "https://www.youtube.com/watch?v=" + id + "&t=" + start + "s&end=" + end,
			embed: "https://www.youtube-nocookie.com/embed/" + id + "?playsinline=1&autoplay=1&controls=0&disablekb=1&start=" + start + "&end=" + end };
	}
	const vimeo = ["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(url.hostname)
		&& /^\/(?:video\/)?(\d+)(?:\/([a-zA-Z0-9]+))?\/?$/.exec(url.pathname);
	if (vimeo) {
		const token = vimeo[2] || url.searchParams.get("h");
		const embed = new URL("https://player.vimeo.com/video/" + vimeo[1]);
		if (token) embed.searchParams.set("h", token);
		embed.searchParams.set("autoplay", "1");
		embed.searchParams.set("controls", "0");
		url.hash = embed.hash = "t=" + start + "s&end=" + end + "s";
		return { provider: "vimeo", url: url.href, embed: embed.href, start, end };
	}
	// On ordinary web pages, start/end query parameters can describe anything.
	// A media fragment or an explicit insertion identifies an extensionless video.
	if (!range && !new URLSearchParams(url.hash.slice(1)).has("t") && !/\.(mp4|m4v|webm|og[gv]|mov|m3u8)$/i.test(url.pathname)) return;
	url.hash = "t=" + start + "," + end;
	return { provider: "file", url: url.href, start, end };
}
