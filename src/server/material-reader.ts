import path from "node:path";
import { createRequire } from "node:module";
import { materialTextFormat, materialTextWindow } from "../agent/subagents/material-text.ts";
import type { MaterialReaderView } from "../core/stacks.ts";
import { fileResponse } from "./file-response.ts";
import { stores } from "./stores.ts";

export async function materialReaderResponse(request: Request, id: string) {
	const input = await request.json().catch(() => null);
	if (!input || typeof input.passageId !== "string" || (input.cue !== undefined && typeof input.cue !== "string")
		|| (input.related !== undefined && (!Array.isArray(input.related) || !input.related.every((id: unknown) => typeof id === "string")))
		|| (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 240))
		|| (input.matchIndex !== undefined && (!Number.isSafeInteger(input.matchIndex) || input.matchIndex < 0))
		|| (input.cursor !== undefined && (!Number.isSafeInteger(input.cursor) || input.cursor < 0))) {
		return Response.json({ error: "Invalid source reference." }, { status: 400 });
	}
	const snapshot = stores.stackStore.snapshot(id);
	const passage = snapshot?.passages.find(p => p.id === input.passageId);
	const source = snapshot?.stack.sources.find(s => s.id === passage?.sourceId);
	if (!passage || !source || !stores.stackStore.resolveSource(id, source.id)) {
		return Response.json({ error: "This source reference is unavailable." }, { status: 404 });
	}
	const range = input.excerpt;
	const ids = new Set<string>(input.related);
	ids.delete(passage.id);
	const related = ids.size && passage.anchor ? snapshot!.passages.filter(p => ids.has(p.id) && p.sourceId === source.id && p.anchor &&
		("pages" in passage.locator && "pages" in p.locator ? p.locator.pages[0] === passage.locator.pages[0] && p.locator.pages[1] === passage.locator.pages[1]
			: "headings" in passage.locator && "headings" in p.locator && JSON.stringify(p.locator.headings) === JSON.stringify(passage.locator.headings))) : [];
	const quote = Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger)
		&& range[0] >= 0 && range[1] > range[0] && range[1] <= passage.text.length ? passage.text.slice(range[0], range[1]) : "";
	let view: MaterialReaderView;
	if ("pages" in passage.locator) {
		const [page, lastPage] = passage.locator.pages;
		view = { format: "pdf", page, ...(lastPage !== page && { lastPage }),
			paragraph: passage.anchor?.paragraph, passageText: passage.text, ...(quote && { quote }),
			...(related.length && { related: related.map(p => ({ paragraph: p.anchor!.paragraph, text: p.text })) }) };
	} else {
		let bytes;
		try { bytes = stores.stackStore.readSource(id, source.id); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			return Response.json({ error: "The saved source file is missing." }, { status: 404 });
		}
		view = materialTextWindow(new TextDecoder().decode(bytes), materialTextFormat(source), passage, quote,
			(input.cue ?? "").slice(0, 2000), input.cursor, input.matchIndex, input.query?.trim(), related);
	}
	return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
}

// PDF.js requests these runtime assets by URL, including on an offline desktop.
// Keep the public names confined to the installed PDF.js package.
const pdfAssets: Record<string, [RegExp, string]> = {
	build: [/^pdf\.worker\.min\.mjs$/, "text/javascript"],
	cmaps: [/^[\w-]+\.bcmap$/, "application/octet-stream"],
	standard_fonts: [/^[\w.-]+\.(?:pfb|ttf)$/, "application/octet-stream"],
	wasm: [/^(?:(?:jbig2|openjpeg|qcms_bg)\.wasm|(?:jbig2|openjpeg)_nowasm_fallback\.js)$/, "application/wasm"],
	iccs: [/^[\w-]+\.icc$/, "application/octet-stream"],
};
export async function pdfReaderAssetResponse(request: Request, asset: string, file: string) {
	const entry = Object.hasOwn(pdfAssets, asset) ? pdfAssets[asset] : undefined;
	if (!entry || !entry[0].test(file)) return new Response(null, { status: 404 });
	const require = createRequire(path.join(/* turbopackIgnore: true */ process.cwd(), "package.json"));
	const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
	const versioned = new URL(request.url).searchParams.get("v") === require("pdfjs-dist/package.json").version;
	return fileResponse(request, path.join(/* turbopackIgnore: true */ root, asset, file),
		file.endsWith(".js") ? "text/javascript" : entry[1],
		versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate");
}
