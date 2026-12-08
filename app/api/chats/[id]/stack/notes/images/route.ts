import { uploadStackNoteImage } from "@/src/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return uploadStackNoteImage((await params).id, request);
}
