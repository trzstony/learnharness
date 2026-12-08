import { deleteMaterialDemo } from "@/src/server";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string; jobId: string }> }) {
	const { id, jobId } = await context.params;
	return deleteMaterialDemo(id, jobId);
}
