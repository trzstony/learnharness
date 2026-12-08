import { parentConnectionResponse, supplementConnectionResponse } from "@/src/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const input = await request.json().catch(() => null);
	const { id } = await params;
	if (typeof input?.parentId === "string" && typeof input?.childId === "string") {
		return parentConnectionResponse(id, input.parentId, input.childId);
	}
	if (typeof input?.supplementId === "string" && typeof input?.nodeId === "string") {
		return supplementConnectionResponse(id, input.supplementId, input.nodeId);
	}
	return Response.json({ error: "Choose a dashed link on the map." }, { status: 400 });
}
