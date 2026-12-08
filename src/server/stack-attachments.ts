import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { IMPORT_EXTENSIONS } from "../../lib/notes-import-limits.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { resolveSourcePath, walkFiles, WALK_TIMEOUT_MS } from "../agent/tools/fs-shared.ts";
import { parseFilePaths } from "../core/file-paths.ts";
import { STACK_BYTE_LIMIT, STACK_PAGE_LIMIT, type StackFile } from "../core/stacks.ts";

function openingPaths(text: string): string[] {
	return [...new Set(parseFilePaths(text).flatMap(part => part.kind === "path" ? [part.path] : []))];
}

function statAttachment(file: string, title: string) {
	try { return statSync(/* turbopackIgnore: true */ file); }
	catch { throw new Error(`Could not find or access ${title}. Choose it again from the attachment picker.`); }
}

function readFiles(paths: Map<string, string>): StackFile[] {
	let size = 0;
	const files: StackFile[] = [];
	for (const [file, name] of paths) {
		const title = basename(name);
		const info = statAttachment(file, title);
		if (!info.isFile() || !IMPORT_EXTENSIONS.test(name)) throw new Error(`Use a PDF, Markdown, or text file for ${title}.`);
		if (size + info.size > STACK_BYTE_LIMIT) throw new Error("Stack attachments exceed 200 MB in total.");
		let bytes: Buffer;
		try { bytes = readFileSync(/* turbopackIgnore: true */ file); }
		catch { throw new Error(`Could not read ${title}. Check that the file is still available and readable.`); }
		size += bytes.byteLength;
		if (size > STACK_BYTE_LIMIT) throw new Error("Stack attachments exceed 200 MB in total.");
		const kind = /\.pdf$/i.test(name) || bytes.subarray(0, 5).toString() === "%PDF-" ? "pdf"
			: /\.(?:md|markdown)$/i.test(name) ? "markdown" : "text";
		if (!bytes.length || (kind !== "pdf" && bytes.subarray(0, 8192).includes(0))) {
			throw new Error(`${title} is empty or could not be read as text.`);
		}
		files.push({ source: { id: `source_${randomUUID()}`, title, path: name, kind }, bytes });
	}
	return files;
}

/** Restore attachments from old messages when opening an existing record. */
export function readLegacyStackFiles(text: string): StackFile[] {
	return readFiles(new Map(openingPaths(text).map(path => [resolveSourcePath(path), path])));
}

export async function readOpeningStackFiles(text: string, signal?: AbortSignal): Promise<StackFile[]> {
	const paths = new Map<string, string>();
	const deadline = Date.now() + WALK_TIMEOUT_MS;
	for (const path of openingPaths(text)) {
		signal?.throwIfAborted();
		const file = resolveSourcePath(path);
		const title = basename(path);
		if (!statAttachment(file, title).isDirectory()) {
			paths.set(file, path);
			continue;
		}
		const documents: string[] = [];
		const scan = await walkFiles(file, candidate => {
			if (IMPORT_EXTENSIONS.test(candidate)) documents.push(candidate);
			return false;
		}, signal, { deadline, includeHidden: false });
		signal?.throwIfAborted();
		if (scan.timedOut) throw new Error(`Scanning ${title} took too long. Choose a smaller folder or select the files directly.`);
		if (!documents.length) throw new Error(`No supported documents in ${title}. Choose a folder containing PDFs, Markdown, or text files.`);
		for (const document of documents.sort()) {
			const resolved = resolveSourcePath(document);
			if (!paths.has(resolved)) paths.set(resolved, document);
		}
	}

	const files = readFiles(paths);
	let pages = 0;
	for (const { source, bytes } of files) {
		if (source.kind !== "pdf") continue;
		if (typeof Promise.withResolvers !== "function" || typeof process.getBuiltinModule !== "function") {
			throw new Error("This Node version cannot read PDFs. Launch LearnHarness with npm run desktop:dev or use Node 24 or newer.");
		}
		try {
			const { doc, task } = await openPdfBytes(new Uint8Array(bytes), signal);
			try { pages += doc.numPages; }
			finally { await task.destroy(); }
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof Error && error.name === "PasswordException") {
				throw new Error(`${source.title} is password-protected. Attach an unlocked copy.`);
			}
			throw new Error(`Could not open ${source.title} as a PDF. Check that it opens in a PDF viewer and attach it again.`);
		}
		if (pages > STACK_PAGE_LIMIT) {
			throw new Error("This selection exceeds 1,500 PDF pages. Choose a smaller folder or select fewer files.");
		}
	}
	signal?.throwIfAborted();
	return files;
}
