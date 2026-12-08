import { approvedSupplements, supplementConnectionNote, type StackRecord } from "../core/stacks.ts";
import { sideQuestionEngineFor } from "./side-chat.ts";
import { explainStackConnection } from "./stack-connections.ts";
import { stores } from "./stores.ts";

const missingLink = () => Response.json({ error: "This supplementary link is no longer on the map." }, { status: 404 });

export async function supplementConnectionResponse(chatId: string, supplementId: string, nodeId: string, engineFor = sideQuestionEngineFor): Promise<Response> {
	const linkedNode = (stack: StackRecord) => approvedSupplements(stack).find(node => node.id === supplementId && node.relatedNodeIds.includes(nodeId));
	const store = stores.stackStore;
	const stack = store.get(chatId);
	const supplement = stack && linkedNode(stack);
	const snapshot = supplement && store.snapshot(chatId);
	const topic = snapshot?.map.nodes.find(node => node.id === nodeId);
	if (!snapshot || !topic || !supplement) return missingLink();
	const cached = supplementConnectionNote(supplement, topic);
	if (cached) return Response.json({ explanation: cached });

	const callId = stack?.supplementReviews?.find(review => review.nodeId === supplementId)?.callId;
	return explainStackConnection(chatId, { kind: "supplement", from: topic, to: supplement, callId }, snapshot.passages, explanation => {
		// Merge into the latest record. Other links can finish or be approved while this runs.
		const saved = store.update(chatId, current => {
			const node = linkedNode(current);
			if (current.build.status !== "ready" || !node || node.title !== supplement.title || node.summary !== supplement.summary || supplementConnectionNote(node, topic)) return current;
			return { ...current, supplements: current.supplements!.map(item => item.id === supplementId
				? { ...node, connectionNotes: { ...node.connectionNotes, [nodeId]: explanation } } : item) };
		});
		const node = saved?.build.status === "ready" && linkedNode(saved);
		if (!node) return missingLink();
		const note = supplementConnectionNote(node, topic);
		if (!note) return Response.json({ error: "The supplement changed. Try again." }, { status: 409 });
		return Response.json({ explanation: note });
	}, engineFor);
}
