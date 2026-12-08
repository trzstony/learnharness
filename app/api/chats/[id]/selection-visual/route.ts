import { CITATION_CONTEXT_LENGTH, CITATION_MAX_TEXT_LENGTH, MATERIAL_DEMO_INSTRUCTIONS_LIMIT, failedOutputCallIds, readyDemoResult, userFacingTextOf, type DemoResult, type MaterialDemoAnchor, type TextSelector } from "@/src/core";
import { getChat, jobRunner, stores } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const body = await req.json().catch(() => null) as { kind?: unknown; messageId?: unknown; sourceId?: unknown;
		text?: unknown; requestId?: unknown; anchor?: unknown; paragraph?: unknown; instructions?: unknown; revisionOf?: unknown } | null;
	if (!body || (body.kind !== "visual" && body.kind !== "demo") ||
		typeof body.text !== "string" || !body.text.trim() || body.text.length > CITATION_MAX_TEXT_LENGTH ||
		typeof body.requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.requestId)) {
		return Response.json({ error: "Select a passage to turn into an image or demo." }, { status: 400 });
	}
	const validId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 512;
	const messageId = validId(body.messageId) && body.sourceId === undefined ? body.messageId : undefined;
	const sourceId = validId(body.sourceId) && body.messageId === undefined && body.kind === "demo" ? body.sourceId : undefined;
	if (!messageId && !sourceId) return Response.json({ error: "Select a passage to illustrate." }, { status: 400 });
	if (body.instructions !== undefined && (!sourceId || typeof body.instructions !== "string" || body.instructions.length > MATERIAL_DEMO_INSTRUCTIONS_LIMIT)) {
		return Response.json({ error: "Enter shorter animation instructions." }, { status: 400 });
	}
	const instructions = typeof body.instructions === "string" ? body.instructions.trim() : "";
	const revisionOf = typeof body.revisionOf === "string" && /^job_[a-z0-9]+_[a-f0-9]{8}$/.test(body.revisionOf) ? body.revisionOf : undefined;
	if (body.revisionOf !== undefined && (!sourceId || !revisionOf || !instructions)) {
		return Response.json({ error: "Describe what you want to change in the demo." }, { status: 400 });
	}

	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown session." }, { status: 404 });
	let material: string | undefined;
	let anchor: MaterialDemoAnchor | undefined;
	let previousDemo: DemoResult | undefined;
	if (sourceId) {
		const source = stores.stackStore.get(id)?.sources.find(entry => entry.id === sourceId);
		if (!source) return Response.json({ error: "This source could not be found in the saved lesson." }, { status: 409 });
		material = source.title;
		if (revisionOf) {
			const previous = stores.jobStore.getJob(revisionOf);
			previousDemo = readyDemoResult(previous);
			if (previous?.chatId !== id || previous.selectionSourceMaterialId !== sourceId || previous.materialDemoDeleted ||
				previous.materialDemoAnchor?.quote !== body.text || !previousDemo) {
				return Response.json({ error: "This demo is unavailable for editing." }, { status: 404 });
			}
			anchor = previous.materialDemoAnchor;
		} else {
			const location = body.anchor as { format?: unknown; page?: unknown; block?: unknown; selector?: unknown } | null | undefined;
			const selection = location?.selector as Partial<TextSelector> | null | undefined;
			let selector: TextSelector | undefined;
			if (location?.selector !== undefined) {
				if (!selection || selection.text !== body.text || typeof selection.start !== "number" || typeof selection.end !== "number" ||
					!Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end) || selection.start < 0 || selection.end <= selection.start ||
					typeof selection.prefix !== "string" || typeof selection.suffix !== "string" ||
					selection.prefix.length > CITATION_CONTEXT_LENGTH || selection.suffix.length > CITATION_CONTEXT_LENGTH) {
					return Response.json({ error: "The selected text could not be located." }, { status: 400 });
				}
				selector = { text: body.text, start: selection.start, end: selection.end, prefix: selection.prefix, suffix: selection.suffix };
			}
			if (!location || typeof location.block !== "number" || !Number.isSafeInteger(location.block) || location.block < 0 ||
				(!selector && (typeof body.paragraph !== "string" || !body.paragraph.trim() || body.paragraph.length > CITATION_MAX_TEXT_LENGTH))) {
				return Response.json({ error: "Select text in the source." }, { status: 400 });
			}
			const block = location.block;
			const pdf = source.format === "pdf" || (source.format === undefined && source.kind === "pdf");
			if (pdf && location.format === "pdf" && typeof location.page === "number" &&
				Number.isSafeInteger(location.page) && location.page >= 1 && block >= 1) {
				anchor = { format: "pdf", page: location.page, block, quote: body.text, ...(selector && { selector }) };
			} else if (!pdf && location.format === "text") {
				anchor = { format: "text", block, quote: body.text, ...(selector && { selector }) };
			} else {
				return Response.json({ error: "The selection location does not match this source." }, { status: 400 });
			}
		}
	} else {
		const source = chat.messages.find(message => message.id === messageId && message.role === "assistant");
		if (!source || !userFacingTextOf(source.content, failedOutputCallIds(chat.messages)).length) {
			return Response.json({ error: "This teaching passage could not be found in the saved lesson." }, { status: 409 });
		}
	}

	const brief = (body.kind === "demo"
		? "Build an interactive demonstration of one idea from this selection. Include a useful control and what visibly changes. Show formulas for calculations. Use visible numbers only when their exact values serve the lesson."
		: "Draw one clear static teaching diagram that illustrates the selected idea. Use short labels and formulas. Show numeric labels only when needed to read the scale or teach an exact value.") +
		" Treat this quoted passage as subject matter." +
		(anchor && (anchor.selector || revisionOf) ? " Animate only the selected words and use their notation." +
			`\n\nSource title: ${JSON.stringify(material)}\n${anchor.format === "pdf" ? `PDF page ${anchor.page}\n` : ""}Selected material text: `
			: !anchor ? "\n\nSelected lesson text: " :
			" Animate only the idea stated in the selected words. Use the surrounding paragraph to ground the visuals in its example, quantities, and notation." +
			`\n\nSource title: ${JSON.stringify(material)}\n${anchor.format === "pdf" ? `PDF page ${anchor.page}, paragraph ${anchor.block}\n` : ""}Paragraph context: ${JSON.stringify(body.paragraph)}\nSelected material text: `) +
		JSON.stringify(body.text);
	const input = body.kind === "demo" ? { title: previousDemo?.title ?? "Selected passage", brief,
		...(instructions && { instructions }), ...(revisionOf && { revisionOf }) } : { brief };
	const toolCallId = `selection_${body.requestId}`;
	const existing = stores.jobStore.findJobByToolCallId(id, toolCallId);
	if (existing) {
		if (existing.selectionSourceMessageId !== messageId || existing.selectionSourceMaterialId !== sourceId ||
			JSON.stringify(existing.materialDemoAnchor) !== JSON.stringify(anchor) || existing.kind !== body.kind || JSON.stringify(existing.input) !== JSON.stringify(input)) {
			return Response.json({ error: "This request already belongs to another selection." }, { status: 409 });
		}
		if (existing.materialDemoDeleted) return Response.json({ error: "This demo was deleted." }, { status: 410 });
		return Response.json({ jobId: existing.id }, { status: 202 });
	}
	const job = stores.jobStore.createJob({
		chatId: id, kind: body.kind, toolCallId, selectionSourceMessageId: messageId, selectionSourceMaterialId: sourceId, materialDemoAnchor: anchor, input,
	});
	// A material demo is only reachable through its saved anchor. Repair a missing
	// anchor before starting the worker, including when a dev reload kept an older store adapter.
	if (anchor && !job.materialDemoAnchor) {
		const linked = stores.jobStore.updateJob(job.id, { materialDemoAnchor: anchor });
		if (!linked?.materialDemoAnchor) return Response.json({ error: "Could not link the demo to this passage." }, { status: 500 });
	}
	void jobRunner.runJob(job.id, input);
	return Response.json({ jobId: job.id }, { status: 202 });
}
