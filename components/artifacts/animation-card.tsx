"use client";

import { useContext, useRef, useState } from "react";
import { RotateCcwIcon } from "lucide-react";
import { ChatActionsContext } from "@/components/chat";
import { DispatchCard } from "@/components/artifacts/dispatch-card";
import { JobsContext } from "@/components/jobs-context";
import { isAnimationFileName, type AnimateResult, type ArtifactPartProps } from "@/src/core";

/**
 * Animation artifact (the animate job, teaching stage 2026-11-30).
 *
 * DISPLAY IS DECOUPLED FROM DELIVERY (owner, 2026-12-01): the teacher learns
 * of a finished job only when its steer is delivered, and delivery waits
 * out an open question (the model's tool-call/result ordering needs it).
 * The learner must not wait with it — the clip is usually what the check
 * is about. So the dispatch card itself plays the video as soon as the job
 * record holds a rendered result; until then it shows the live status. The
 * delivered steer later renders only a failure note (never a second copy).
 */
export function AnimateCard({ part }: ArtifactPartProps) {
	const jobs = useContext(JobsContext);
	if (part.state !== "output-available") return null;
	const job = jobs.find((j) => j.toolCallId === part.toolCallId);
	const result = job?.status === "done" ? (job.result as AnimateResult | undefined) : undefined;
	if (result && typeof result.video === "string" && isAnimationFileName(result.video)) {
		return <AnimationOutputCard output={result} />;
	}
	return <DispatchCard toolCallId={part.toolCallId} kind="animate" />;
}

/** The delivered steer's card: the video already plays at the dispatch
 *  (AnimateCard), so a success renders nothing here; failures keep their
 *  note. */
export function AnimationSteerCard({ output }: { output: unknown }) {
	const result = output as AnimateResult | undefined;
	if (result && typeof result.video === "string" && isAnimationFileName(result.video)) return null;
	return <AnimationOutputCard output={output} />;
}

/** The session-scoped URL of a delivered video. */
export function animationUrl(chatId: string, file: string): string {
	return `/api/chats/${encodeURIComponent(chatId)}/animations/${encodeURIComponent(file)}`;
}

export function AnimationOutputCard({ output }: { output: unknown }) {
	const actions = useContext(ChatActionsContext);
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const [ended, setEnded] = useState(false);
	const result = output as AnimateResult | undefined;
	if (!result || typeof result.video !== "string" || typeof result.title !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				Animation completed, but the result could not be displayed.
			</div>
		);
	}
	if (result.video.length === 0 || !isAnimationFileName(result.video)) {
		return (
			<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="animation-card-failed">
				<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Animation
					<span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>
				</div>
				<p className="mt-2 text-sm text-muted-foreground">{result.notes ?? "The animation could not be made."}</p>
			</div>
		);
	}
	if (!actions) return null;
	const replay = () => {
		const video = videoRef.current;
		if (!video) return;
		video.currentTime = 0;
		setEnded(false);
		void video.play().catch(() => undefined);
	};
	return (
		<figure data-testid="animation-card" data-animation-figure="" className="relative my-2 w-full overflow-hidden rounded-lg bg-black">
			<video
				ref={videoRef}
				src={animationUrl(actions.chatId, result.video)}
				aria-label={result.title}
				className="block aspect-video w-full bg-black"
				autoPlay
				muted
				playsInline
				preload="auto"
				controls
				onPlay={() => setEnded(false)}
				onEnded={() => setEnded(true)}
			/>
			{ended && (
				<button
					type="button"
					data-testid="animation-replay"
					onClick={replay}
					className="absolute right-3 top-3 flex cursor-pointer items-center gap-1.5 rounded-full border border-white/25 bg-black/70 px-2.5 py-1 font-ui text-xs font-medium uppercase tracking-wide text-white/80 transition-colors hover:border-white/60 hover:text-white"
				>
					<RotateCcwIcon className="size-3.5" aria-hidden />
					Replay
				</button>
			)}
			<figcaption className="sr-only">{result.title}</figcaption>
		</figure>
	);
}
