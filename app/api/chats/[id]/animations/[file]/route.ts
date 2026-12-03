import * as fs from "node:fs";
import { Readable } from "node:stream";
import { getChat, stores } from "@/src/server";

/**
 * A delivered animation video (the animate job): session-owned files only,
 * resolved by the AnimationStore inside the session's folder. Supports
 * single byte ranges — the video element seeks with them.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
	const { id, file } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const full = stores.animationStore.resolve(id, file);
	if (!full) return Response.json({ error: "Not found" }, { status: 404 });
	const size = fs.statSync(full).size;
	const headers: Record<string, string> = {
		"Content-Type": "video/mp4",
		"Accept-Ranges": "bytes",
		"Cache-Control": "private, no-store",
	};
	const range = parseRange(req.headers.get("range"), size);
	if (range === "unsatisfiable") {
		return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
	}
	if (range) {
		const { start, end } = range;
		const body = Readable.toWeb(fs.createReadStream(full, { start, end })) as ReadableStream<Uint8Array>;
		return new Response(body, {
			status: 206,
			headers: { ...headers, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}` },
		});
	}
	const body = Readable.toWeb(fs.createReadStream(full)) as ReadableStream<Uint8Array>;
	return new Response(body, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
}

/** One `bytes=a-b` range (suffix and open-ended forms included); null = whole file. */
function parseRange(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
	if (!header) return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match || (match[1] === "" && match[2] === "")) return null;
	let start: number;
	let end: number;
	if (match[1] === "") {
		const suffix = Number(match[2]);
		if (suffix === 0) return "unsatisfiable";
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else {
		start = Number(match[1]);
		end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
	}
	if (start >= size || start > end) return "unsatisfiable";
	return { start, end };
}
