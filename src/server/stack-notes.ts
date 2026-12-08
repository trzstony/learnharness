import { FormBodyLimitError, readBoundedFormData } from "../../lib/bounded-form-data.ts";
import { detectSupportedImageMimeType } from "../agent/image-processing/mime.mjs";
import { emit } from "../core/events.ts";
import { approvedSupplements, hasStackItem, parentConnectionNote, stackItemKey, supplementConnectionNote, STACK_NOTE_IMAGE_LIMIT, type StackMap, type StackRecord } from "../core/stacks.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";
import { stores } from "./stores.ts";

const error = (message: string, status: number) => Response.json({ error: message }, { status });

function savedMapItem(key: string, stack: StackRecord, map: StackMap) {
	const node = map.nodes.find(node => stackItemKey.node(node.id) === key);
	if (node) return { title: node.title, text: node.summary };
	const supplements = approvedSupplements(stack);
	const supplementary = supplements.find(node => stackItemKey.supplementNode(node.id) === key);
	if (supplementary) return { title: supplementary.title, text: supplementary.summary };
	const link = map.links.find(link => stackItemKey.layer(link) === key);
	const child = map.nodes.find(node => node.parent && stackItemKey.parent(node.parent, node.id) === key);
	const supplement = supplements.find(node => node.relatedNodeIds.some(id => stackItemKey.supplement(id, node.id) === key));
	const fromId = link?.from ?? child?.parent ?? supplement?.relatedNodeIds.find(id => stackItemKey.supplement(id, supplement.id) === key);
	const from = map.nodes.find(node => node.id === fromId);
	const to = child ?? supplement ?? map.nodes.find(node => node.id === link?.to);
	if (!from || !to) return;
	return { title: `${from.title} → ${to.title}`,
		text: link?.label ?? (child ? parentConnectionNote(from, child) : supplement && supplementConnectionNote(supplement, from)) };
}

export function stackNoteContext(id: string, key: string): string | undefined {
	const { stackStore: store } = stores;
	const stack = store.get(id), map = store.map(id);
	if (!stack || !map) return;
	const item = savedMapItem(key, stack, map);
	if (!item) return;
	const annotation = stack.annotations?.[key];
	return [item.title, annotation?.explanation || item.text, annotation?.notes].filter(Boolean).join("\n\n");
}

export async function saveStackAnnotation(id: string, request: Request) {
	let input;
	try { input = await readBoundedJson(request, 2 * 1024 * 1024); }
	catch (cause) { return cause instanceof CustomBodyLimitError ? error("This edit is too large.", 413) : error("Invalid edit.", 400); }
	if (!input || typeof input !== "object") return error("Invalid edit.", 400);
	const { key, value, previous } = input as Record<string, unknown>;
	if (typeof key !== "string" || typeof value !== "string" || !previous || typeof previous !== "object") return error("Invalid edit.", 400);
	const { explanation, notes } = previous as Record<string, unknown>;
	if ((explanation !== null && typeof explanation !== "string") || (notes !== null && typeof notes !== "string")) {
		return error("Invalid edit.", 400);
	}
	const store = stores.stackStore;
	const stack = store.get(id), map = store.map(id);
	if (!stack || !map || !hasStackItem(key, stack, map)) return error("This item is no longer on the map.", 404);
	const current = stack.annotations?.[key] ?? {};
	const nextValue = value.trim() ? value : undefined;
	if (!current.notes && current.explanation === nextValue) return Response.json(current);
	if ((current.explanation ?? null) !== explanation || (current.notes ?? null) !== notes) return Response.json({
		error: "This text changed in another window.", annotation: current,
	}, { status: 409 });
	const annotation = nextValue ? { explanation: nextValue } : {};
	store.update(id, record => {
		const annotations = { ...record.annotations };
		if (nextValue) annotations[key] = annotation;
		else delete annotations[key];
		return { ...record, annotations };
	});
	emit("record-changed", { chatId: id });
	return Response.json(annotation);
}

export async function uploadStackNoteImage(id: string, request: Request) {
	let form;
	try { form = await readBoundedFormData(request, STACK_NOTE_IMAGE_LIMIT + 64 * 1024, request.signal); }
	catch (cause) { return cause instanceof FormBodyLimitError ? error("Images can be up to 12 MiB.", 413) : error("Could not read the image.", 400); }
	const file = form.get("file");
	if (!(file instanceof File)) return error("Choose an image file.", 400);
	if (file.size > STACK_NOTE_IMAGE_LIMIT) return error("Images can be up to 12 MiB.", 413);
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!detectSupportedImageMimeType(bytes)) return error("Choose a PNG, JPEG, GIF, WebP, or BMP image.", 415);
	if (!stores.stackStore.get(id)) return error("Stack not found.", 404);
	const name = stores.stackStore.saveNoteImage(id, bytes);
	return Response.json({ url: `/api/chats/${encodeURIComponent(id)}/stack/notes/images/${name}` });
}

export function stackNoteImage(id: string, name: string) {
	const bytes = stores.stackStore.readNoteImage(id, name);
	const type = bytes && detectSupportedImageMimeType(bytes);
	if (!bytes || !type) return error("Image not found.", 404);
	return new Response(new Uint8Array(bytes), { headers: {
		"Content-Type": type, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": "default-src 'none'",
	} });
}
