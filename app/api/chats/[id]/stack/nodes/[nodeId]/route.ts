import { deleteStackNode } from "@/src/server";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string; nodeId: string }> }) {
	const { id, nodeId } = await context.params;
	return deleteStackNode(id, nodeId);
}
