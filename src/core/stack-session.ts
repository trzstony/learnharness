import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { healEncodedArguments } from "./argument-heal.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import { ChatInputError } from "./input-events.ts";
import { danglingQuestionOf, type LhMessage } from "./native-messages.ts";
import type { StackStore } from "./ports.ts";
import { buildAnswer, questionDisplayOptions, resolveCorrect, type QuestionAnswerData } from "./question-core.ts";
import { parseQuizInput } from "./tool-parts.ts";
import { hasTeachingStack, type StackAnswerCard } from "./stacks.ts";
export type { StackAnswerCard } from "./stacks.ts";

const id = Type.String({ minLength: 1 });
export const stackQuizFields = {
	nodeId: Type.Optional(id),
	nodeIds: Type.Optional(Type.Array(id, { minItems: 1, uniqueItems: true })),
	passageIds: Type.Array(id, { minItems: 1, uniqueItems: true }),
	testGroup: Type.String({ minLength: 1, maxLength: 100 }),
	testGroupSize: Type.Integer({ minimum: 1 }),
};
const quizBinding = Type.Object(stackQuizFields);
export type StackQuizBinding = Static<typeof quizBinding>;

export interface StackPresentation { nodeId: string; title: string; summary: string; waitForLearner?: boolean }
type QuizEvent = StackQuizBinding & { callId: string; at: number; answer?: QuestionAnswerData; input?: unknown };
export interface StackHistory {
	position: number;
	learner: number;
	presentations: (StackPresentation & { at: number })[];
	materialAnswers: (StackAnswerCard & { at: number })[];
	lastSearch: number;
	retrieved: Map<string, number>;
	tests: Map<string, QuizEvent[]>;
}

export function stackQuizBindingOf(input: unknown): StackQuizBinding | undefined {
	const value = healEncodedArguments(input, quizBinding);
	return Value.Check(quizBinding, value) && Number.isSafeInteger(value.testGroupSize) ? value : undefined;
}

export function stackTestNodes(binding: StackQuizBinding): string[] {
	return [...new Set([...(binding.nodeIds ?? []), ...(binding.nodeId ? [binding.nodeId] : [])])];
}

export function addStackTest(history: StackHistory, quiz: QuizEvent): void {
	const group = history.tests.get(quiz.testGroup) ?? [];
	group.push(quiz);
	history.tests.set(quiz.testGroup, group);
}

export function readStackHistory(messages: readonly LhMessage[]): StackHistory {
	const state: StackHistory = {
		position: 0, learner: -1, presentations: [], materialAnswers: [], lastSearch: -1, retrieved: new Map(), tests: new Map(),
	};
	const results = new Map(messages.flatMap(message => message.role === "toolResult" ? [[message.toolCallId, message] as const] : []));
	messages.forEach(message => {
		const position = state.position++;
		if (message.role === "user") state.learner = position;
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return;
		for (const call of message.content) {
			if (call.type !== "toolCall") continue;
			const at = state.position++;
			const result = results.get(call.id);
			if (result?.isError) continue;
			if (call.name === "quiz" || call.name === "probe") {
				const binding = stackQuizBindingOf(call.arguments);
				if (binding) addStackTest(state, { ...binding, callId: call.id, at, answer: result?.details as QuestionAnswerData | undefined, input: call.arguments });
			}
			if (call.name === "present_node" && result?.details) state.presentations.push({ ...(result.details as unknown as StackPresentation), at });
			if (call.name === "material_answer" && result?.details) state.materialAnswers.push({ ...(result.details as unknown as StackAnswerCard), at });
			if (call.name === "stack_passages" && result?.details) {
				state.lastSearch = at;
				const details = result.details as { passageIds?: string[] };
				details.passageIds?.forEach(id => state.retrieved.set(id, at));
			}
		}
	});
	return state;
}

function serverGrade(input: unknown, callId: string, answer: QuestionAnswerData): QuestionAnswerData {
	const quiz = parseQuizInput(input);
	if (!quiz || !Array.isArray(answer?.answers) || answer.kind !== "quiz") throw new ChatInputError("Invalid stack prediction answer.");
	const multi = quiz.multiSelect === true;
	const display = questionDisplayOptions(quiz.options, "quiz", multi, callId);
	const { indices, error } = resolveCorrect(quiz.correctAnswer, display.options);
	if (error) throw new ChatInputError("This prediction cannot be graded.");
	const values = answer.answers.map(option => option?.value);
	if (values.some(value => !display.options.some(option => option.value === value))
		|| values.length !== new Set(values).size || (!multi && values.length > 1)) {
		throw new ChatInputError("Invalid stack prediction selection.");
	}
	const result = buildAnswer({
		id: callId, kind: "quiz", questionType: quiz.type, question: quiz.question, mode: multi ? "multi-select" : "single-select",
		...display, correctIndices: indices, explanation: quiz.explanation, createdAt: new Date().toISOString(),
	}, {
		values, dontKnow: answer.dontKnow === true, thinking: typeof answer.thinking === "string" ? answer.thinking : undefined,
		readingThinking: typeof answer.readingThinking === "string" ? answer.readingThinking : undefined,
		confidence: Number.isFinite(answer.confidence) ? answer.confidence : undefined,
	});
	return { ...result, ...(answer.images ? { images: answer.images } : {}) };
}

export function gradeStackAnswer(record: ChatRecord, toolCallId: string, answer: QuestionAnswerData): QuestionAnswerData {
	const call = danglingQuestionOf(record.messages);
	if (!hasTeachingStack(record) || call?.toolCallId !== toolCallId || !stackQuizBindingOf(call.input)) return answer;
	return { ...serverGrade(call.input, toolCallId, answer), tool: call.tool };
}

export function awardStackProgress(store: StackStore, record: ChatRecord): void {
	if (!hasTeachingStack(record)) return;
	for (const group of readStackHistory(record.messages).tests.values()) {
		const size = group[0]?.testGroupSize;
		if (group.length !== size || !group.every(quiz => quiz.testGroupSize === size && quiz.answer?.correct === true && !quiz.answer.dismissed)) continue;
		// Recompute from committed options and the learner's selections when replaying durable evidence.
		try {
			if (!group.every(quiz => serverGrade(quiz.input, quiz.callId, quiz.answer!).correct)) continue;
		} catch (error) {
			if (error instanceof ChatInputError) continue;
			throw error;
		}
		const nodeIds = [...new Set(group.flatMap(stackTestNodes))];
		store.light(record.id, nodeIds, {
			at: group.at(-1)!.answer!.answeredAt, chatId: record.id, evidence: group.map(quiz => quiz.callId),
		});
	}
}
