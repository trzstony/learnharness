import { Type } from "typebox";
import { Value } from "typebox/value";
import type { AskToolInput } from "./question-core.ts";
import type { StackSource } from "./stacks.ts";

export const learningIntentionSchema = Type.Object({
	question: Type.String({ minLength: 1 }),
	outcome: Type.String({ minLength: 1 }),
});

export function parseLearningIntention(input: unknown) {
	if (!Value.Check(learningIntentionSchema, input)) return undefined;
	const question = input.question.trim();
	const outcome = input.outcome.trim();
	return question && outcome ? { question, outcome } : undefined;
}

const candidate = Type.Object({
	id: Type.String(), title: Type.String(), url: Type.String(), kind: Type.String(), why: Type.String(),
});
const proposeSourcesSchema = Type.Object({ candidates: Type.Array(candidate, { minItems: 1, maxItems: 3 }) });

export function sourceCandidates(input: unknown): StackSource[] | undefined {
	if (!Value.Check(proposeSourcesSchema, input) || !input.candidates.every(candidate => /^https?:\/\//i.test(candidate.url))) return undefined;
	return input.candidates;
}
export function sourceQuestion(input: unknown): AskToolInput | undefined {
	const sources = sourceCandidates(input);
	return sources && {
		question: "Which sources should we use?",
		options: sources.map(source => ({ label: source.title, description: `${source.kind} · ${source.why}`, value: source.id })),
		multiSelect: true,
	};
}
