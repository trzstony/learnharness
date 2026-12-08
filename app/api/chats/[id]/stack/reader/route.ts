import { materialReaderResponse } from "@/src/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return materialReaderResponse(request, (await params).id);
}
