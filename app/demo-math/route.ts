import { demoMathRuntime } from "@/src/server";

export async function GET(): Promise<Response> {
	return new Response(await demoMathRuntime(), { headers: {
		"Content-Type": "text/plain; charset=utf-8",
		"Cache-Control": "private, max-age=3600",
		"X-Content-Type-Options": "nosniff",
	} });
}
