"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function StackBuildFailure({ chatId, reason, onRetry }: { chatId: string; reason?: string; onRetry?(): void }) {
	const [retrying, setRetrying] = useState(false);
	const [retryError, setRetryError] = useState("");
	const retry = async () => {
		setRetrying(true);
		setRetryError("");
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}/stack`, { method: "POST" });
			if (!response.ok) {
				const body = await response.json().catch(() => null);
				throw new Error(body?.error || "Could not retry the reference.");
			}
			onRetry?.();
		} catch (error) {
			setRetryError(error instanceof Error ? error.message : "Could not retry the reference.");
			setRetrying(false);
		}
	};
	return <div className="flex flex-wrap items-center gap-2 text-sm">
		<p role="alert">{retryError || reason || "Could not prepare the lesson reference."}</p>
		<Button variant="outline" size="sm" disabled={retrying} onClick={() => void retry()}>
			{retrying ? "Retrying…" : "Retry reference"}
		</Button>
	</div>;
}
