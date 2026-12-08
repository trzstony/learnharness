import { fileResponse, getChat, stores } from "@/src/server";

/**
 * A delivered animation video (the animate job): session-owned files only,
 * resolved by the AnimationStore inside the session's folder. Supports
 * single byte ranges — the video element seeks with them.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
	const { id, file } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const full = stores.animationStore.resolve(id, file);
	if (!full) return Response.json({ error: "Not found" }, { status: 404 });
	return fileResponse(req, full, "video/mp4");
}
