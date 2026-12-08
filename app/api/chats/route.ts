import { compactionInFlight, isTurnRunning, listChats, readOpeningStackFiles, readSettingsRecord, stores, syncStackWork, removeRetiredSessions } from "@/src/server";
import type { ChatListItem } from "@/src/core";

export async function GET() {
	const retired = await removeRetiredSessions();
	const chats: ChatListItem[] = listChats().filter(chat => !retired.has(chat.id)).map(chat => ({
		...chat, busy: isTurnRunning(chat.id), compacting: compactionInFlight(chat.id),
	}));
	return Response.json({ chats });
}

export async function POST(request: Request) {
	const body = await request.json().catch(() => null) as { title?: unknown; kind?: unknown } | null;
	if (body?.kind !== undefined && body.kind !== "teach") return Response.json({ error: "Only teaching sessions can be created." }, { status: 400 });
	const text = typeof body?.title === "string" ? body.title : "";
	let files;
	try { files = await readOpeningStackFiles(text, request.signal); }
	catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Could not read the attachments." }, { status: 400 }); }
	const record = stores.chatStore.createStackChat();
	try {
		stores.stackStore.create(record.id, files);
		const strong = readSettingsRecord()?.models?.strong;
		if (strong?.model) stores.chatStore.saveSettings(record.id, { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel });
		syncStackWork(record);
	} catch (error) {
		stores.stackStore.delete(record.id);
		stores.chatStore.deleteChat(record.id);
		console.error(`[chat ${record.id}] stack creation failed:`, error);
		return Response.json({ error: "Could not create the teaching session." }, { status: 500 });
	}
	return Response.json({ id: record.id, title: record.title });
}
