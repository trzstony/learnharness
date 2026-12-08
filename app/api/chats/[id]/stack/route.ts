import { getChat, retryStackWork, stores, syncStackWork } from "@/src/server";
import { stackReference } from "@/src/core";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	const record = getChat(id);
	const stack = record ? syncStackWork(record) : null;
	if (!stack) return Response.json({ error: "Stack not found." }, { status: 404 });
	const snapshot = stores.stackStore.snapshot(id);
	const nodeId = new URL(request.url).searchParams.get("node");
	if (nodeId) {
		const node = snapshot?.map.nodes.find(node => node.id === nodeId);
		if (!node || !snapshot) return Response.json({ error: "Node not found." }, { status: 404 });
		const ids = new Set(node.passages);
		const titles = new Map(stack.sources.map(source => [source.id, source.title]));
		return Response.json({ passages: snapshot.passages.filter(passage => ids.has(passage.id))
			.map(passage => stackReference(passage, titles.get(passage.sourceId) ?? "Material")) });
	}
	const ids = new Set(snapshot?.map.orphanPassages);
	const orphans = snapshot?.passages.filter(passage => ids.has(passage.id))
		.map(({ id, sourceId, locator }) => ({ id, sourceId, locator }));
	return Response.json({ stack, map: snapshot?.map, progress: snapshot?.progress, orphans });
}

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	const record = getChat(id);
	const stack = record && retryStackWork(record);
	if (!stack) return Response.json({ error: "Stack not found." }, { status: 404 });
	if (stack.build.status === "ready") return new Response(null, { status: 204 });
	if (stack.build.status !== "building" && stack.build.status !== "scouting") {
		return Response.json({ error: "This reference cannot be retried." }, { status: 409 });
	}
	return new Response(null, { status: 202 });
}
