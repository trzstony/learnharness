import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { hasStackItem, parentConnectionNote, type StackEvidence, type StackFile, type StackMap, type StackNode, type StackPassage, type StackProgress, type StackRecord } from "../core/stacks.ts";
import type { StackStore } from "../core/ports.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const root = path.join(/* turbopackIgnore: true */ PATHS.data, "stacks");
const validId = (id: string) => /^[A-Za-z0-9_-]+$/.test(id);

function withoutRemovedNodes(map: StackMap, removedIds: readonly string[] = []): StackMap {
	if (!removedIds.length) return map;
	const removed = new Set(removedIds);
	const nodes = map.nodes.filter(node => !removed.has(node.id)).map(node => {
		if (!node.parent || !removed.has(node.parent)) return node;
		const { parentConnection: _oldConnection, ...detached } = node;
		return { ...detached, parent: null };
	});
	const covered = new Set(nodes.flatMap(node => node.passages));
	return { ...map, nodes, links: map.links.filter(link => !removed.has(link.from) && !removed.has(link.to)),
		orphanPassages: [...new Set([...map.orphanPassages, ...map.nodes.filter(node => removed.has(node.id))
			.flatMap(node => node.passages).filter(id => !covered.has(id))])] };
}

export function createStackStore(directory = root): StackStore {
	function slot(id: string, ...parts: string[]) {
		if (!validId(id)) throw new Error("Invalid stack ID");
		return path.join(/* turbopackIgnore: true */ directory, id, ...parts);
	}
	function read<T>(file: string): T | null {
		try { return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as T; }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}
	function write(file: string, data: unknown) {
		writeFileAtomicSync(file, JSON.stringify(data, null, "\t"));
	}
	function get(id: string) {
		const stack = validId(id) ? read<StackRecord>(slot(id, "stack.json")) : null;
		return stack?.version === 1 ? stack : null;
	}
	function update(id: string, apply: (stack: StackRecord) => StackRecord) {
		const current = get(id);
		if (!current) return null;
		const next = apply(current);
		if (current !== next) write(slot(id, "stack.json"), next);
		return next;
	}
	function sourceFile(id: string, sourceId: string) {
		if (!validId(sourceId)) throw new Error("Invalid source ID");
		return slot(id, "sources", sourceId);
	}
	function writeBytes(target: string, bytes: Uint8Array) {
		const temporary = `${target}.${randomUUID()}.tmp`;
		try {
			fs.writeFileSync(/* turbopackIgnore: true */ temporary, bytes);
			fs.renameSync(temporary, target);
		} finally {
			fs.rmSync(temporary, { force: true });
		}
	}
	function saveSources(id: string, files: StackFile[]) {
		fs.mkdirSync(slot(id, "sources"), { recursive: true });
		for (const file of files) writeBytes(sourceFile(id, file.source.id), file.bytes);
	}
	function saveNoteImage(id: string, bytes: Uint8Array) {
		if (!get(id)) throw new Error("Stack no longer exists.");
		const name = createHash("sha256").update(bytes).digest("hex");
		fs.mkdirSync(slot(id, "note-images"), { recursive: true });
		const file = slot(id, "note-images", name);
		if (!fs.existsSync(file)) writeBytes(file, bytes);
		return name;
	}
	function readNoteImage(id: string, name: string) {
		if (!validId(id) || !/^[a-f0-9]{64}$/.test(name)) return null;
		try { return fs.readFileSync(/* turbopackIgnore: true */ slot(id, "note-images", name)); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}
	function create(id: string, files: StackFile[]) {
		const stack: StackRecord = {
			version: 1, source: files.length ? "material" : "framework",
			sources: files.map(file => file.source), build: { status: files.length ? "building" : "waiting" },
		};
		saveSources(id, files);
		write(slot(id, "progress.json"), { version: 1, lit: {} });
		write(slot(id, "stack.json"), stack);
		return stack;
	}
	function progress(id: string, stack = get(id)): StackProgress {
		const stored = read<StackProgress>(slot(id, "progress.json")) ?? { version: 1, lit: {} };
		for (const removed of stack?.removedNodeIds ?? []) delete stored.lit[removed];
		return stored;
	}
	function publishedMap(id: string, stack: StackRecord | null) {
		const map = stack?.build.status === "ready" ? read<StackMap>(slot(id, "map.json")) : null;
		return map?.version === 1 ? map : null;
	}
	function readyMap(id: string, stack = get(id)) {
		const map = publishedMap(id, stack);
		return map && withoutRemovedNodes(map, stack?.removedNodeIds);
	}
	function saveParentConnection(id: string, parent: StackNode, child: StackNode, explanation: string) {
		// Reread before writing so simultaneous explanations for siblings merge.
		const stack = get(id);
		if (stack?.removedNodeIds?.some(id => id === parent.id || id === child.id)) return null;
		const map = publishedMap(id, stack);
		const from = map?.nodes.find(n => n.id === parent.id), to = map?.nodes.find(n => n.id === child.id);
		if (!map || !from || !to || to.parent !== from.id || to.layer !== from.layer + 1) return null;
		const existing = parentConnectionNote(from, to);
		if (existing) return existing;
		if (from.title !== parent.title || from.summary !== parent.summary || to.title !== child.title || to.summary !== child.summary) return null;
		const note = parentConnectionNote(from, to, explanation);
		if (!note) return null;
		to.parentConnection = note;
		write(slot(id, "map.json"), map);
		return note;
	}
	function snapshot(id: string) {
		const stack = get(id);
		const map = readyMap(id, stack);
		if (!stack || !map) return null;
		const passages = fs.readFileSync(/* turbopackIgnore: true */ slot(id, "passages.jsonl"), "utf8")
			.trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line) as StackPassage);
		return { stack, map, passages, progress: progress(id, stack) };
	}
	function publish(id: string, map: StackMap, passages: StackPassage[]) {
		if (get(id)?.build.status !== "building") return false;
		write(slot(id, "map.json"), map);
		writeFileAtomicSync(slot(id, "passages.jsonl"), passages.map(passage => JSON.stringify(passage)).join("\n") + "\n");
		update(id, stack => ({ ...stack, build: { status: "ready" } }));
		return true;
	}
	function light(id: string, nodeIds: string[], evidence: StackEvidence) {
		const map = readyMap(id);
		if (!map) return;
		const existing = progress(id);
		const nodes = new Set(map.nodes.map(node => node.id));
		const added = nodeIds.filter(nodeId => nodes.has(nodeId) && !Object.hasOwn(existing.lit, nodeId));
		if (!added.length) return;
		for (const nodeId of added) existing.lit[nodeId] = evidence;
		write(slot(id, "progress.json"), existing);
	}
	function deleteNode(id: string, nodeId: string): boolean {
		const stack = get(id);
		const map = readyMap(id, stack);
		if (!stack || !map) return false;
		const main = map.nodes.some(node => node.id === nodeId);
		if (!main && !stack.supplements?.some(node => node.id === nodeId)) return true;
		const next = { ...stack };
		if (main) next.removedNodeIds = [...(stack.removedNodeIds ?? []), nodeId];
		if (stack.supplements) next.supplements = stack.supplements.filter(node => node.id !== nodeId).map(node => {
			if (!main) return node;
			if (!("relatedNodeIds" in node)) {
				if (node.parentId !== nodeId) return node;
				const { parentId: _removedParent, ...content } = node;
				return { ...content, relatedNodeIds: [] };
			}
			if (!node.relatedNodeIds.includes(nodeId)) return node;
			const notes = { ...node.connectionNotes };
			delete notes[nodeId];
			return { ...node, relatedNodeIds: node.relatedNodeIds.filter(id => id !== nodeId), connectionNotes: notes };
		});
		if (!main && stack.supplementReviews) next.supplementReviews = stack.supplementReviews.map(review =>
			review.nodeId === nodeId ? { ...review, nodeId: null, removed: true } : review);
		if (stack.annotations) {
			const nextMap = main ? withoutRemovedNodes(map, [nodeId]) : map;
			next.annotations = Object.fromEntries(Object.entries(stack.annotations).filter(([key]) =>
				!hasStackItem(key, stack, map) || hasStackItem(key, next, nextMap)));
		}
		// One atomic write commits the deletion and removes its annotations and supplement links.
		write(slot(id, "stack.json"), next);
		return true;
	}
	return {
		create, get, update, saveSources, saveNoteImage, readNoteImage, snapshot, map: readyMap, saveParentConnection, progress, publish, light, deleteNode,
		resolveSource: (id, sourceId) => validId(sourceId) && get(id)?.sources.some(source => source.id === sourceId)
			? sourceFile(id, sourceId) : null,
		readSource: (id, sourceId) => fs.readFileSync(/* turbopackIgnore: true */ sourceFile(id, sourceId)),
		delete: id => fs.rmSync(slot(id), { recursive: true, force: true }),
	};
}
export const stackStore = createStackStore();
