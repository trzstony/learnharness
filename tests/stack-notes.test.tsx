import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseHTML } from "linkedom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StackNoteMarkdown } from "../components/stack-note-markdown.tsx";
import { StackProse } from "../components/stack-prose.tsx";
import { approvedSupplements, stackItemKey, stackNodeOrder, type StackMap, type StackNode } from "../src/core/stacks.ts";
import { videoClip } from "../src/core/video-clip.ts";

(globalThis as Record<string, unknown>).React = React;
const directory = mkdtempSync(join(tmpdir(), "lh-map-notes-"));
process.env.LH_DATA_DIR = directory;
after(() => rmSync(directory, { recursive: true, force: true }));
const { stores } = await import("../src/server/stores.ts");
const { saveStackAnnotation, stackNoteContext, uploadStackNoteImage, stackNoteImage } = await import("../src/server/stack-notes.ts");
const { createStackStore } = await import("../src/store/stacks.ts");

test("bounded clip URLs round-trip provider timestamps and keep direct file query strings", () => {
	const yt = videoClip("https://youtu.be/M7lc1UVf-VE?t=1m3s", { start: "1:03", end: "2:10" })!;
	assert.deepEqual(videoClip(yt.url), yt);
	assert.equal(yt.start, 63);
	assert.equal(new URL(yt.embed!).searchParams.get("end"), "130");
	const vimeo = videoClip("https://vimeo.com/12345/abcdef#t=1m&end=1m5s")!;
	assert.equal(new URL(vimeo.embed!).searchParams.get("h"), "abcdef");
	assert.equal(vimeo.end, 65);
	const file = videoClip("https://media.test/file?id=3#t=12,28")!;
	assert.equal(file.url, "https://media.test/file?id=3#t=12,28");
	assert.equal(file.provider, "file");
	for (const url of ["https://youtu.be/M7lc1UVf-VE?t=3", "https://media.test/file#t=4,3",
		"https://example.org/report?start=2&end=8", "https://media.test/file#t=20,oops", "javascript:alert(1)#t=2,3"]) assert.equal(videoClip(url), undefined);
});

test("personal Markdown renders tables, math, images and linked clips, preserving code and ordinary links", () => {
	const sample = ["| **Topic** | Value |", "| --- | --- |", "| $x^2$ | [Read](https://example.org) |",
		"", "![Diagram](/api/chats/sample/stack/notes/images/hash)", "", "![Plot](https://images.example.org/plot.jpg)",
		"", "[Excerpt](https://youtu.be/M7lc1UVf-VE?start=62&end=79)", "",
		"\u0060[Example](https://example.org/video.mp4#t=4,8)\u0060"].join("\n");
	const { document } = parseHTML(renderToStaticMarkup(<StackNoteMarkdown>{sample}</StackNoteMarkdown>));
	assert.equal(document.querySelectorAll("table tbody tr").length, 1);
	assert.ok(document.querySelector(".katex"));
	assert.equal(document.querySelector('a')?.getAttribute("href"), "https://example.org/");
	assert.equal(document.querySelectorAll("img").length, 2);
	assert.match(document.toString(), /1:02–1:19/);
	assert.equal(Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Play clip").length, 1);
	assert.match(document.querySelector("code")!.textContent!, /Example/);
	assert.doesNotMatch(renderToStaticMarkup(<StackProse>{"![Plot](https://images.example.org/plot.jpg)"}</StackProse>), /<img /);
});

test("map edits merge legacy notes across reloads and handle conflicts, retries, and images", async () => {
	const store = stores.stackStore, id = "existing";
	const node: StackNode = { id: "a", title: "A", summary: "Original A", parent: null, layer: 0, passages: [], topic: "a" };
	const child = { ...node, id: "c", parent: "a", layer: 1 };
	const map: StackMap = { version: 1, nodes: [node, { ...node, id: "b", title: "B" }, child], layers: [],
		links: [{ from: "a", to: "b", label: "drives", layer: 0 }, { from: "b", to: "a", label: "requires", layer: 0 }],
		auditFlags: [], orphanPassages: [] };
	store.create(id, []);
	store.update(id, s => ({ ...s, build: { status: "building" }, supplements: [{ id: "s", parentId: "a", title: "S", summary: "Extra" }] }));
	store.publish(id, map, []);
	const empty = { explanation: null, notes: null };
	const note = (key: string, value: string, previous: { explanation: string | null; notes: string | null } = empty) => saveStackAnnotation(id,
		new Request("http://localhost", { method: "PUT", body: JSON.stringify({ key, value, previous }) }));
	const keys = [stackItemKey.node("a"), stackItemKey.supplementNode("s"), stackItemKey.parent("a", "c"),
		stackItemKey.supplement("a", "s"), ...map.links.map(stackItemKey.layer)];
	const original = (key: string) => ({ explanation: "Update " + key, notes: "![Diagram](/diagram.png)\n\n[Watch](https://youtu.be/M7lc1UVf-VE?t=20&end=35)" });
	const merged = (key: string) => original(key).explanation + "\n\n" + original(key).notes;
	assert.equal(stackNoteContext(id, keys[0]!), "A\n\nOriginal A");
	assert.equal(stackNoteContext(id, keys[1]!), "S\n\nExtra");
	assert.equal(stackNoteContext(id, keys[4]!), "A → B\n\ndrives");
	assert.equal(stackNoteContext(id, stackItemKey.supplement("b", "s")), undefined);
	assert.equal(stackNoteContext("another-stack", keys[0]!), undefined);
	store.update(id, s => ({ ...s, annotations: Object.fromEntries(keys.map(key => [key, original(key)])) }));
	for (const key of keys) {
		assert.ok(stackNoteContext(id, key)?.endsWith(merged(key)), "Ask uses the effective explanation and older appended notes");
		const stale = await note(key, merged(key), { explanation: original(key).explanation, notes: null });
		assert.equal(stale.status, 409);
		assert.deepEqual((await stale.json()).annotation, original(key));
		assert.ok((await note(key, merged(key), original(key))).ok);
		assert.ok((await note(key, merged(key), original(key))).ok);
	}
	const reopened = createStackStore(join(directory, "stacks")).snapshot(id)!;
	assert.equal(reopened.map.nodes[0]?.summary, "Original A");
	for (const key of keys) assert.deepEqual(reopened.stack.annotations?.[key], { explanation: merged(key) });
	const key = keys[0]!;
	assert.equal((await note(key, "Concurrent edit")).status, 409);
	assert.ok((await note(key, "", { explanation: merged(key), notes: null })).ok);
	assert.equal(store.get(id)?.annotations?.[key], undefined);
	assert.equal((await note(stackItemKey.supplement("b", "s"), "?")).status, 404);
	const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6JZYAAAAASUVORK5CYII=", "base64");
	const upload = (data: Uint8Array<ArrayBuffer>) => {
		const body = new FormData();
		body.append("file", new Blob([data], { type: "image/png" }), "diagram.png");
		return uploadStackNoteImage(id, new Request("http://localhost", { method: "POST", body }));
	};
	assert.equal((await upload(new TextEncoder().encode("<html>"))).status, 415);
	const { url } = await (await upload(new Uint8Array(bytes))).json();
	assert.equal((await (await upload(new Uint8Array(bytes))).json()).url, url);
	const name = url.split("/").pop();
	const image = stackNoteImage(id, name);
	assert.equal(image.headers.get("Content-Type"), "image/png");
	assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
	assert.equal(stackNoteImage("another", name).status, 404);
	store.delete(id);
	assert.equal(stackNoteImage(id, name).status, 404);
});

test("deleting one main node preserves children, source passages, and unrelated notes", () => {
	const id = "delete-one", store = stores.stackStore;
	const root: StackNode = { id: "root", title: "Root", summary: "Original", parent: null, layer: 0, passages: ["own", "shared"], topic: "root" };
	const child = { ...root, id: "child", title: "Child", parent: root.id, parentConnection: "Old relationship", layer: 1, passages: ["shared"] };
	const grandchild = { ...child, id: "grandchild", parent: child.id, layer: 2 };
	const peer = { ...root, id: "peer", topic: "peer", passages: [] };
	const link = { from: root.id, to: peer.id, layer: 0, label: "An edge" };
	const passages = ["own", "shared"].map(id => ({ id, sourceId: "book", text: id, locator: { headings: [] } }));
	store.create(id, [{ source: { id: "book", title: "Book", kind: "file" }, bytes: Buffer.from("Saved source") }]);
	store.publish(id, { version: 1, layers: [0, 1, 2].map(index => ({ index, name: String(index), story: "" })),
		nodes: [root, peer, child, grandchild], links: [link], auditFlags: [], orphanPassages: [] }, passages);
	const retained = stackItemKey.node(child.id);
	store.update(id, stack => ({ ...stack, supplements: [{ id: "legacy", title: "Legacy", summary: "Summary", parentId: root.id },
		{ id: "supp", title: "Supplement", summary: "Summary", relatedNodeIds: [root.id, peer.id], connectionNotes: { root: "Remove", peer: "Keep" } }],
		annotations: Object.fromEntries([stackItemKey.node(root.id), stackItemKey.parent(root.id, child.id), stackItemKey.layer(link),
			stackItemKey.supplement(root.id, "supp"), retained].map(key => [key, { explanation: key }])) }));
	const evidence = { at: "2026-12-08", chatId: id, evidence: [] };
	store.light(id, [root.id, child.id], evidence);
	assert.equal(store.deleteNode(id, root.id), true);
	assert.equal(store.deleteNode(id, root.id), true);
	assert.equal(store.saveParentConnection(id, root, child, "Stale update"), null);
	store.light(id, [root.id], evidence);
	const reopened = createStackStore(join(directory, "stacks")).snapshot(id)!;
	assert.deepEqual(stackNodeOrder(reopened.map).map(node => node.id), [peer.id, child.id, grandchild.id]);
	assert.equal(reopened.map.nodes.find(node => node.id === child.id)?.parent, null);
	assert.equal(reopened.map.nodes.find(node => node.id === child.id)?.parentConnection, undefined);
	assert.deepEqual(reopened.map.links, []);
	assert.deepEqual(reopened.map.orphanPassages, ["own"]);
	assert.deepEqual(reopened.passages, passages);
	assert.deepEqual(reopened.progress.lit, { child: evidence });
	assert.deepEqual(reopened.stack.annotations, { [retained]: { explanation: retained } });
	assert.deepEqual(approvedSupplements(reopened.stack).map(node => [node.id, node.relatedNodeIds, node.connectionNotes]),
		[["legacy", [], undefined], ["supp", [peer.id], { peer: "Keep" }]]);
});
