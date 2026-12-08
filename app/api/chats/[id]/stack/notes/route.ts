import { saveStackAnnotation } from "@/src/server";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return saveStackAnnotation((await params).id, request);
}
