import { fileResponse, getChat, stores } from "@/src/server";

/** PDF.js opens the stored document by ID. No client path or remote URL is resolved. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; sourceId: string }> }) {
	const { id, sourceId } = await params;
	const path = getChat(id) && stores.stackStore.resolveSource(id, sourceId);
	if (!path) return new Response(null, { status: 404 });
	return fileResponse(request, path, "application/octet-stream", "private, no-store, no-transform");
}
