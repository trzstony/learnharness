import { stackSupplementResponse } from "@/src/server";

type Context = { params: Promise<{ id: string; callId: string }> };

function proposalIndex(request: Request) {
	const value = new URL(request.url).searchParams.get("index") ?? "0";
	return /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;
}

export async function GET(request: Request, context: Context) {
	const { id, callId } = await context.params;
	return stackSupplementResponse(id, callId, proposalIndex(request));
}

export async function PUT(request: Request, context: Context) {
	const { id, callId } = await context.params;
	const review: unknown = await request.json().catch(() => null);
	return stackSupplementResponse(id, callId, proposalIndex(request), review);
}
