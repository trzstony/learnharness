import { buildSubagentSteer, isSelectionVisualJob, projectView, readyDemoResult, readyVisualResult, type JobRecord, type LhViewMessage } from "@/src/core";

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}

/** Show finished demos and figures with the same identity as their eventual delivery. */
export function withReadyArtifacts(messages: LhViewMessage[], jobs: readonly JobRecord[]): LhViewMessage[] {
	const ready = jobs.flatMap(job => {
		if (isSelectionVisualJob(job)) return [];
		const result = readyDemoResult(job) ?? readyVisualResult(job);
		return result ? [{ job, result }] : [];
	});
	if (!ready.length) return messages;
	const messageIds = new Set(messages.map(message => message.id));
	const pending = ready.filter(({ job }) => !messageIds.has(`steer_${job.id}`));
	if (!pending.length) return messages;
	const dispatches = new Map(messages.flatMap(message => message.parts.flatMap(part =>
		(part.type === "tool-visual" || part.type === "tool-demo") && part.state === "output-available"
			? [[part.toolCallId, part.type] as const] : [],
	)));
	const previews = projectView(pending.flatMap(({ job, result }) =>
		dispatches.get(job.toolCallId) === `tool-${job.kind}` ? [buildSubagentSteer(job, result)] : [],
	));
	return previews.length ? [...messages, ...previews] : messages;
}
