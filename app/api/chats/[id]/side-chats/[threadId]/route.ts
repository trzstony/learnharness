/**
 * One temporary side conversation. GET reads the open thread and DELETE
 * discards it, including any answer still running.
 */
import { parseSideOpenInput, SideChatInputError } from "@/src/core";
import { sideChats } from "@/src/server";

type Ctx = { params: Promise<{ id: string; threadId: string }> };

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
	const { id, threadId } = await ctx.params;
	let open: boolean;
	try {
		open = parseSideOpenInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof SideChatInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	const result = sideChats.setOpen(id, threadId, open);
	if (result === "unknown-chat") return Response.json({ error: "Unknown chat" }, { status: 404 });
	if (result === "unknown-thread") return Response.json({ error: "Unknown side thread" }, { status: 404 });
	return open ? Response.json({ thread: result }, { headers: { "Cache-Control": "no-store" } }) : new Response(null, { status: 204 });
}

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
	const { id, threadId } = await ctx.params;
	return sideChats.watch(id, threadId);
}

export async function DELETE(_req: Request, ctx: Ctx): Promise<Response> {
	const { id, threadId } = await ctx.params;
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !/^[A-Za-z0-9_-]{1,128}$/.test(threadId)) return new Response(null, { status: 400 });
	sideChats.discard(id, threadId);
	return new Response(null, { status: 204 });
}
