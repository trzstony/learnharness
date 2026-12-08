import { stackNoteImage } from "@/src/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; name: string }> }) {
	const { id, name } = await params;
	return stackNoteImage(id, name);
}
