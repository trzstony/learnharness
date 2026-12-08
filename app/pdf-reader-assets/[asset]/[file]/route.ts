import { pdfReaderAssetResponse } from "@/src/server";

export async function GET(request: Request, { params }: { params: Promise<{ asset: string; file: string }> }) {
	const { asset, file } = await params;
	return pdfReaderAssetResponse(request, asset, file);
}
