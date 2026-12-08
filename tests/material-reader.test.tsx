import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { materialTextBlocks, materialTextWindow } from "../src/agent/subagents/material-text.ts";
import { openPdfBytes } from "../src/agent/subagents/pdf-ops.ts";
import { matchMaterialParagraphs, materialSelection, searchMaterialParagraphs } from "../src/core/material-matching.ts";
import { pdfParagraphs } from "../src/core/pdf-text.ts";
import { stackReference, type StackPassage, type StackMap } from "../src/core/stacks.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const dir = mkdtempSync(join(tmpdir(), "lh-material-reader-"));
process.env.LH_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { GET: file } = await import("../app/api/chats/[id]/stack/sources/[sourceId]/route.ts");
const { POST: reader } = await import("../app/api/chats/[id]/stack/reader/route.ts");
const { GET: asset } = await import("../app/pdf-reader-assets/[asset]/[file]/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { MaterialMarkdown } = await import("../components/material-reader-markdown.tsx");
const { StackMaterialCard } = await import("../components/stack-stage.tsx");
(globalThis as Record<string, unknown>).React = React;

const map: StackMap = { version: 1, layers: [], nodes: [], links: [], auditFlags: [], orphanPassages: [] };
const request = (passageId: string) => new Request("http://localhost/reader", { method: "POST", body: JSON.stringify({ passageId }) });

test("the offline PDF worker is versioned and the library route only serves reader assets", async () => {
	const { version } = createRequire(import.meta.url)("pdfjs-dist/package.json");
	const get = (group: string, file: string) => asset(new Request(`http://localhost/pdf-reader-assets/${group}/${file}?v=${version}`,
		{ headers: { Range: "bytes=0-79" } }), { params: Promise.resolve({ asset: group, file }) });
	const worker = await get("build", "pdf.worker.min.mjs");
	assert.equal(worker.status, 206);
	assert.equal(worker.headers.get("Content-Type"), "text/javascript");
	assert.match(worker.headers.get("Cache-Control")!, /immutable/);
	assert.equal((await worker.arrayBuffer()).byteLength, 80);
	assert.equal((await get("build", "package.json")).status, 404);
	assert.equal((await get("wasm", "../package.json")).status, 404);
});

test("both a current and a historical citation can open the original session-owned PDF using byte ranges", async () => {
	const bytes = tinyPdf([{ rotation: 90, runs: [
		{ text: "First paragraph in this book.", x: 30, y: 700 },
		{ text: "Continuation on another line.", x: 30, y: 687 },
		{ text: "A second paragraph after the gap.", x: 30, y: 580 },
	] }]);
	const { doc, task } = await openPdfBytes(bytes.slice());
	let blocks;
	try { blocks = pdfParagraphs((await (await doc.getPage(1)).getTextContent()).items); }
	finally { await task.destroy(); }
	assert.equal(blocks.length, 2);
	assert.deepEqual(blocks.map(p => p.text), ["First paragraph in this book.\nContinuation on another line.", "A second paragraph after the gap."]);
	assert.ok(blocks[0]!.items.every(i => !blocks[1]!.items.includes(i)));
	const { id } = stores.chatStore.createStackChat();
	const source = { id: "book", title: "Book", kind: "Scholarly article (PDF)", url: "https://example.org/paper" };
	stores.stackStore.create(id, [{ source, bytes }]);
	const old: StackPassage = { id: "legacy", sourceId: "book", text: blocks.map(b => b.text).join("\n\n"), locator: { pages: [1, 1] } };
	const current = { ...old, id: "new", text: blocks[1]!.text, anchor: { paragraph: 2 } };
	stores.stackStore.publish(id, map, [old, current]);
	const params = Promise.resolve({ id });
	assert.deepEqual(await (await reader(request(current.id), { params })).json(), { format: "pdf", page: 1, paragraph: 2, passageText: current.text });
	assert.equal((await (await reader(request(old.id), { params })).json()).passageText, old.text);
	const read = (sourceId: string, range?: string) => file(new Request("http://localhost/file", { headers: range ? { Range: range } : {} }),
		{ params: Promise.resolve({ id, sourceId }) });
	assert.deepEqual(new Uint8Array(await (await read("book")).arrayBuffer()), bytes);
	const range = await read("book", "bytes=2-17");
	assert.equal(range.status, 206);
	assert.equal(range.headers.get("Content-Range"), `bytes 2-17/${bytes.length}`);
	assert.deepEqual(new Uint8Array(await range.arrayBuffer()), bytes.slice(2, 18));
	assert.equal((await read("book", "bytes=999999-")).status, 416);
	assert.equal((await read("../stack.json")).status, 404);
	assert.equal((await read("undeclared")).status, 404);
	assert.equal((await reader(request("absent"), { params })).status, 404);
});

test("old page citations distinguish source quotations from suggestions and allow browsing the saved extent", () => {
	const texts = ["The frame travels along a geodesic.", "Two freely falling objects can gradually drift apart."];
	const evidence = texts.join("\n\n");
	assert.deepEqual(matchMaterialParagraphs(texts, evidence, "", "Why can two freely falling objects can gradually drift apart?"), { indices: [1], precision: "suggested" });
	assert.deepEqual(matchMaterialParagraphs(texts, evidence, "along a geodesic"), { indices: [0], precision: "paragraph" });
	assert.deepEqual(matchMaterialParagraphs(texts, evidence), { indices: [0, 1], precision: "passage" });
	assert.deepEqual(matchMaterialParagraphs([...texts, texts[1]!], evidence, texts[1]!), { indices: [1], precision: "paragraph" });
	assert.deepEqual(matchMaterialParagraphs([texts[1]!, texts[1]!], texts[1]!, texts[1]!), { indices: [0, 1], precision: "suggested" });
	assert.deepEqual(matchMaterialParagraphs(texts, "An unrelated passage.", texts[0]), { indices: [], precision: "location" });
});

test("a paraphrase ranks the original paragraph within its cited chunk even if the rest of the page is a better lexical match", () => {
	const blocks = ["Chapter nine", "The components record energy and the flow of momentum across the chosen face.",
		"Curvature is measured with clocks and freely falling test masses.", "Momentum components and energy flux in a tensor."];
	const evidence = "## Chapter nine\n\nThe components record energy and the flow of mo-\n\n### mentum across the chosen face.\n\n" + blocks[2];
	const result = matchMaterialParagraphs(blocks, evidence, "", "How does a tensor encode momentum flux?\nA component tells us about energy transported across a face.");
	assert.equal(result.precision, "suggested");
	assert.equal(result.indices[0], 1);
	assert.ok(!result.indices.includes(3));
	assert.deepEqual(materialSelection(result, 0).indices, [1]);
	assert.deepEqual(matchMaterialParagraphs(["The source has a ligature in its ﬁeld.", "The second line continues the idea."],
		"The source has a ligature in its field.\nThe second line continues the idea.", "its field. The second line"), { indices: [0, 1], precision: "excerpt" });
	assert.deepEqual(materialSelection({ indices: [0, 1], precision: "excerpt" }), { indices: [0, 1], index: 0, count: 1 });
	assert.deepEqual(searchMaterialParagraphs(["Transfer of mo\u00ad\nmentum.", "How momentum changes."], "momentum"), { indices: [0, 1], precision: "search" });
});

test("old Markdown and text citations keep every supporting block highlighted while navigating and searching", () => {
	const a = "A tensor records the flow of energy across a face.", b = "Spatial entries track momentum through that face.";
	for (const format of ["markdown", "text"] as const) {
		const intro = format === "markdown" ? "# Notes\n\n" : "";
		const content = intro + [a, b, "A separate paragraph about clocks."].join("\n\n");
		const p: StackPassage = { id: "p", sourceId: "s", text: a + "\n\n" + b, locator: { headings: format === "markdown" ? ["Notes"] : [] } };
		const first = materialTextWindow(content, format, p, "", "Energy and momentum\nWhat crosses the face?");
		const next = materialTextWindow(content, format, p, "", "Energy and momentum\nWhat crosses the face?", undefined, 1);
		assert.equal(first.precision, "suggested");
		assert.equal(first.matchCount, 2);
		assert.equal(next.matchIndex, 1);
		assert.deepEqual(new Set([first, next].map(v => v.content.slice(...v.highlight!))), new Set([a, b]));
		assert.deepEqual(first.highlights?.map(range => first.content.slice(...range)), [a, b]);
		assert.deepEqual(next.highlights, first.highlights);
		if (format === "markdown") {
			const { document } = parseHTML(renderToStaticMarkup(<MaterialMarkdown view={next} />));
			assert.equal(document.querySelectorAll("[data-material-highlight]").length, 2);
			assert.equal(document.querySelector("[data-material-active]")?.textContent, b);
		}
		const searched = materialTextWindow(content, format, p, "", "", undefined, 0, "clocks");
		assert.equal(searched.precision, "search");
		assert.equal(searched.content.slice(...searched.highlight!), "clocks");
		const missed = materialTextWindow(content, format, p, "", "", undefined, 0, "an absent phrase");
		assert.equal(missed.matchCount, 0);
		assert.equal(missed.highlight, undefined);
	}
});

test("a section title locates its explanatory paragraphs and equations without painting intervening or unrelated material", () => {
	const blocks = ["Thermal Expansion", "Expansion changes the length of a solid according to the relation",
		"L = L₀ + ΔL (7)", "Here the length change depends on temperature.", "The lab closes on Sundays.",
		"Expansion experiments measure the change in length across a range of temperatures.", "Light Scattering", "A lens directs light into a beam."];
	const cue = "Thermal expansion\nHow does a change in temperature change the length of a solid?";
	const full = matchMaterialParagraphs(blocks, blocks.slice(0, 6).join("\n\n"), "", cue);
	assert.equal(full.precision, "suggested");
	assert.deepEqual(full.indices, [1, 2, 3, 5]);
	for (const i of [0, 1, 2]) {
		const selected = materialSelection(full, i);
		assert.deepEqual(selected.indices, full.indices);
		assert.equal(selected.focus, [1, 3, 5][i]);
	}
	const heading = matchMaterialParagraphs(blocks, blocks[0]!, blocks[0], cue, 0);
	assert.deepEqual(heading.indices, full.indices);
	const exact = matchMaterialParagraphs(blocks, blocks.slice(0, 6).join("\n\n"), "length of a solid");
	assert.deepEqual(exact, { indices: [1, 2], precision: "excerpt" });
	const narrow = matchMaterialParagraphs(blocks, blocks[5]!, "", cue);
	assert.deepEqual(narrow, { indices: [5], precision: "paragraph" });
});

test("saved PDF anchors retain their physical numbering and highlight verified co-citations and attached equations together", async () => {
	const bytes = tinyPdf([{ runs: [
		{ text: "The pressure law", x: 170, y: 720, size: 15 },
		{ text: "Pressure comes from force across a surface.", x: 30, y: 680 },
		{ text: "x", x: 144, y: 649 }, { text: "(7)", x: 350, y: 649 },
		{ text: "A separate paragraph about a chemical sample.", x: 30, y: 585 },
		{ text: "Reducing the area raises the pressure.", x: 30, y: 552 },
	] }]);
	const { doc, task } = await openPdfBytes(bytes);
	try {
		const blocks = pdfParagraphs((await (await doc.getPage(1)).getTextContent()).items);
		assert.deepEqual(blocks.map(b => b.kind), ["heading", "body", "equation", "body", "body"]);
		const band = blocks[2]!.equationBounds!;
		assert.ok(band[0] < 140 && band[2] > 350 && band[1] < 649 && band[3] > 649);
		const primary = matchMaterialParagraphs(blocks, blocks[4]!.text, "", "", 4, [
			{ paragraph: 2, text: blocks[1]!.text }, { paragraph: 4, text: "A sentence absent from this page." },
		]);
		assert.equal(primary.precision, "paragraph");
		assert.deepEqual(primary.indices, [1, 2, 4]);
		assert.equal(materialSelection(primary).focus, 4);
		assert.equal(materialSelection(primary, 1).focus, 1);
		const heading = matchMaterialParagraphs(blocks, blocks[0]!.text, "", "The Pressure Law", 0);
		assert.ok(heading.indices.includes(1) && heading.indices.includes(2) && !heading.indices.includes(0));
	} finally { await task.destroy(); }
});

test("same-section references open together, keep the clicked paragraph in focus, and stay inside the original source", async () => {
	const { id } = stores.chatStore.createStackChat();
	const texts = ["First source paragraph.", "Uncited aside.", "Another source paragraph."];
	const content = texts.join("\n\n");
	const sources = ["a", "b"].map(id => ({ source: { id, title: id + ".txt", kind: "text" }, bytes: Buffer.from(content) }));
	stores.stackStore.create(id, sources);
	const passages: StackPassage[] = [0, 2, 1].map((i, n) => ({ id: "p" + i, sourceId: n === 2 ? "b" : "a", text: texts[i]!,
		locator: { headings: [] }, anchor: { paragraph: i + 1, offsets: [content.indexOf(texts[i]!), content.indexOf(texts[i]!) + texts[i]!.length] } }));
	stores.stackStore.publish(id, map, passages);
	const open = (matchIndex: number) => reader(new Request("http://localhost/reader", { method: "POST",
		body: JSON.stringify({ passageId: "p2", related: ["p0", "p1"], matchIndex }) }), { params: Promise.resolve({ id }) }).then(r => r.json());
	const first = await open(0), next = await open(1);
	assert.equal(first.matchCount, 2);
	assert.deepEqual(first.highlights.map(([a, b]: number[]) => content.slice(a, b)), [texts[0], texts[2]]);
	assert.equal(content.slice(...first.highlight), texts[2]);
	assert.deepEqual(next.highlights, first.highlights);
	assert.equal(content.slice(...next.highlight), texts[0]);
});

test("reopening a saved text reference through the reader route can select a match across document windows", async () => {
	const { id } = stores.chatStore.createStackChat();
	const first = "A calibrated clock measures proper time.";
	const last = "This clock follows a different path.";
	const text = [first, "context ".repeat(4500), last].join("\n\n");
	stores.stackStore.create(id, [{ source: { id: "s", title: "Reading.txt", kind: "text" }, bytes: Buffer.from(text) }]);
	stores.stackStore.publish(id, map, [{ id: "p", sourceId: "s", text: first, locator: { headings: [] } }]);
	const open = (extra: Record<string, unknown>) => reader(new Request("http://localhost/reader", { method: "POST",
		body: JSON.stringify({ passageId: "p", ...extra }) }), { params: Promise.resolve({ id }) });
	const result = await (await open({ query: "clock", matchIndex: 1 })).json();
	assert.equal(result.matchIndex, 1);
	assert.equal(result.matchCount, 2);
	assert.equal(result.content.slice(...result.highlight), "clock");
	assert.ok(result.content.includes(last) && !result.content.includes(first));
	assert.equal((await open({ matchIndex: -1 })).status, 400);
	assert.equal((await open({ query: 7 })).status, 400);
	assert.equal((await (await open({})).json()).precision, "paragraph");
});

test("Markdown preserves tables, equations, and resolved links and highlights the second copy in its actual section", () => {
	const md = "# First\r\n\r\nSame words in both sections.\r\n\r\n## Second\r\n\r\nSame words in both sections.\r\n\r\n| x | y |\r\n| --- | --- |\r\n| 2 | 4 |\r\n\r\n$$\r\ny = x^2\r\n$$\r\n\r\nRead [the derivation][ref].\r\n\r\n[ref]: https://example.org/math\r\n";
	const blocks = materialTextBlocks(md, "markdown");
	const table = blocks.find(b => md.slice(b.start, b.end).startsWith("|"))!;
	const p: StackPassage = { id: "p", sourceId: "m", text: md.slice(table.start, table.end), locator: { headings: table.headings }, anchor: { paragraph: 3, offsets: [table.start, table.end] } };
	const view = materialTextWindow(md, "markdown", p, "", "");
	const { document } = parseHTML(renderToStaticMarkup(<MaterialMarkdown view={view} />));
	assert.ok(document.querySelector("[data-material-highlight] table"));
	assert.equal(document.querySelectorAll("table").length, 1);
	assert.ok(document.querySelector("math, .katex"));
	assert.ok(document.querySelector('a[href="https://example.org/math"]'));
	const old = { ...p, anchor: undefined, text: "Same words in both sections." };
	const recovered = materialTextWindow(md, "markdown", old, "", "");
	assert.equal(recovered.highlight?.[0], md.lastIndexOf(old.text));
});

test("plain text retains original line breaks, indentation and off-screen context across reading windows", () => {
	const para = "    This line keeps its indent.\r\n\tNext line.";
	const text = "First.\r\n\r\n" + "word ".repeat(6000) + "\r\n\r\n" + para;
	const start = text.indexOf(para);
	const p: StackPassage = { id: "p", sourceId: "t", text: para, locator: { headings: [] }, anchor: { paragraph: 3, offsets: [start, start + para.length] } };
	const view = materialTextWindow(text, "text", p, "", "");
	assert.equal(view.content.slice(...view.highlight!), para);
	assert.ok(view.previous !== undefined);
	const previous = materialTextWindow(text, "text", p, "", "", view.previous);
	assert.ok(previous.content.endsWith(" "));
	assert.equal(previous.next, text.lastIndexOf(view.content));
	assert.ok(previous.next !== undefined);
	assert.equal(previous.highlight, undefined);
	const broad = materialTextWindow("First.\n\nSecond.", "text", { ...p, anchor: undefined, text: "First.\n\nSecond." }, "", "");
	assert.equal(broad.precision, "passage");
	const markup = renderToStaticMarkup(<StackMaterialCard chatId="chat" callId="source-card" card={{ question: "?", fromMaterial: true, passages: [{ ...stackReference(p, "Notes.txt"), ...{text: para} }] }} />);
	assert.match(markup, /Open Notes.txt, Document/);
	assert.ok(!markup.includes(para));
});
