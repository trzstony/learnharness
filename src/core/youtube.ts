export interface YouTubeClip {
	videoId: string;
	title: string;
	startSeconds: number;
	segment: string;
}

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

/** The time formats used by YouTube share links and chapter labels. */
export function youtubeSeconds(value: string): number | undefined {
	let seconds: number;
	if (/^\d+$/.test(value)) seconds = Number(value);
	else if (/^\d{1,3}(?::[0-5]\d){1,2}$/.test(value)) {
		seconds = value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
	} else {
		const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
		if (!units || !value) return;
		seconds = Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
	}
	if (Number.isSafeInteger(seconds) && seconds <= 86_400) return seconds;
}

export function youtubeLink(input: string): { videoId: string; startSeconds?: number } | undefined {
	let url: URL;
	try { url = new URL(input); } catch { return; }
	if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.port) return;
	let videoId: string | null | undefined;
	if (url.hostname === "youtu.be") videoId = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
	else if (["youtube.com", "www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com"].includes(url.hostname)) {
		videoId = url.pathname === "/watch" ? url.searchParams.get("v") : /^\/(?:embed|shorts|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
	}
	if (!videoId || !videoIdPattern.test(videoId)) return;
	const time = url.searchParams.get("t") ?? url.searchParams.get("start") ?? new URLSearchParams(url.hash.slice(1)).get("t");
	return { videoId, ...(time !== null ? { startSeconds: youtubeSeconds(time) } : {}) };
}

export function youtubeClipUrls(clip: YouTubeClip): { embed: string; watch: string } | undefined {
	const { videoId, startSeconds } = clip;
	if (typeof videoId !== "string" || !videoIdPattern.test(videoId) || !Number.isSafeInteger(startSeconds) || startSeconds < 0 || startSeconds > 86_400) return;
	return {
		embed: `https://www.youtube-nocookie.com/embed/${videoId}?start=${startSeconds}&playsinline=1&autoplay=1`,
		watch: `https://www.youtube.com/watch?v=${videoId}&t=${startSeconds}s`,
	};
}
