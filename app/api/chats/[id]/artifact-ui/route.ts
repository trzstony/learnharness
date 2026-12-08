/**
 * Persist artifact brightness without starting an agent turn. A ready demo
 * or figure can receive a preference before its transcript message arrives.
 */
import { readyDemoResult, readyVisualResult, setSteerUiInverted, type SteerDetails } from "@/src/core";
import { getChat, stores } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const body = (await req.json().catch(() => null)) as { input?: unknown } | null;
	// The answer turn can save the steer while the request body is arriving.
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });

	const input = body?.input as { messageId?: unknown; inverted?: unknown } | null | undefined;
	if (
		!input ||
		typeof input !== "object" ||
		typeof input.messageId !== "string" ||
		typeof input.inverted !== "boolean"
	) {
		return Response.json({ error: "input must be { messageId: string, inverted: boolean }" }, { status: 400 });
	}

	const target = chat.messages.find(m => m.id === input.messageId && m.role === "custom" && m.customType === "subagent-steer");
	const kind = (target as { details?: Partial<SteerDetails> } | undefined)?.details?.kind;
	const jobId = /^steer_([A-Za-z0-9_-]+)$/.exec(input.messageId)?.[1];
	const job = jobId ? stores.jobStore.getJob(jobId) : null;
	const readyJob = job?.chatId === id && (kind === undefined || kind === job.kind) &&
		(readyDemoResult(job) || readyVisualResult(job)) ? job : undefined;
	if (kind !== "demo" && kind !== "visual" && !readyJob) {
		return Response.json({ error: "No demo or figure with that message id" }, { status: 400 });
	}

	if (readyJob) {
		stores.jobStore.updateJob(readyJob.id, { figureInverted: input.inverted, updatedAt: readyJob.updatedAt });
	}
	if (kind === "demo" || kind === "visual") {
		const messages = setSteerUiInverted(chat.messages, input.messageId, input.inverted);
		stores.chatStore.saveMessages(id, messages);
	}
	return Response.json({ ok: true });
}
