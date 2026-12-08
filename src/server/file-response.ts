import { open } from "node:fs/promises";
import { Readable } from "node:stream";

/** Stream a known, authorized file. PDF.js and the video player both seek
 * through the original file with single byte-range requests. */
export async function fileResponse(request: Request, path: string, contentType: string, cache = "private, no-store") {
	const file = await open(/* turbopackIgnore: true */ path, "r").catch((cause: NodeJS.ErrnoException) => {
		if (cause.code === "ENOENT") return null;
		throw cause;
	});
	if (!file) return new Response(null, { status: 404 });
	let streaming = false;
	try {
		const { size } = await file.stat();
		const headers: Record<string, string> = {
			"Content-Type": contentType, "Cache-Control": cache, "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
		};
		const range = parseRange(request.headers.get("range"), size);
		if (range === "unsatisfiable") {
			return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
		}
		if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
		headers["Content-Length"] = String(range ? range.end - range.start + 1 : size);
		const init = { status: range ? 206 : 200, headers };
		if (request.method === "HEAD" || size === 0) return new Response(null, init);
		const stream = file.createReadStream(range ?? {});
		streaming = true;
		return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, init);
	} finally {
		if (!streaming) await file.close();
	}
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
