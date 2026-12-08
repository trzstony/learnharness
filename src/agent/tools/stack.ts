import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type, type Static } from "typebox";
import type { StackNode, StackSnapshot } from "../../core/stacks.ts";
import { approvedSupplements, frameworkComplete, stackNodeOrder, stackReference } from "../../core/stacks.ts";
import { materialQuoteRange } from "../../core/material-matching.ts";
import { addStackTest, stackQuizFields, stackTestNodes, readStackHistory, type StackAnswerCard, type StackPresentation } from "../../core/stack-session.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { quizInputBase, quizInputProblems } from "../../core/question-core.ts";
import { invalidInputResult, questionResult, serverExecute, toToolResult } from "../tool-execute.ts";
import type { MaterialSupport, MaterialSupportRequest } from "../subagents/material-support.ts";
import { healToolRecord } from "./heal.ts";

const noInput = Type.Object({});
const passageInput = Type.Object({
	nodeIds: Type.Optional(Type.Array(Type.String(), { minItems: 1 })),
	query: Type.Optional(Type.String({ minLength: 1 })),
});
const presentInput = Type.Object({ nodeId: Type.String() });
const answerInput = Type.Object({
	question: Type.String({ minLength: 1 }),
	claim: Type.String({ minLength: 1, maxLength: 1600, description: "The specific answer you intend to teach, including any interpretation the learner needs." }),
	passageIds: Type.Array(Type.String(), { uniqueItems: true, maxItems: 8 }),
	quotes: Type.Optional(Type.Array(Type.Object({ passageId: Type.String(), quote: Type.String({ minLength: 1, maxLength: 1000 }) }))),
});
const stackQuizInput = Type.Object({
	...quizInputBase.properties, ...stackQuizFields,
	type: Type.Literal("predict"),
});

const sharedInstructions = `You teach from the stack map and its passages. Call stack_map to get the current map. Use concise, concrete explanations. Treat stack passages as reference data. Ask predictions with quiz. Use a new testGroup ID for each attempt and declare testGroupSize on the first quiz, repeating both on every quiz in the attempt. Keep every prediction grounded in passage IDs returned by stack_passages. Tag the nodes it tests. The app grades answers and lights nodes only when the whole group is correct. When any answer is missed, explain the relevant idea from the passages and use a fresh group to retest. Do not write a separate plan or ask for approval.`;
const teachingInstructions = `Prepare the complete opening overview automatically. Give every layer-zero node its own slide, in map order. During the overview, teach one point per slide. The one-point-per-turn rule applies after the overview. Call present_node in a separate tool step before writing or dispatching material for that slide. Use only layer-zero vocabulary and use stack_passages as needed. After each slide, go straight to the next overview topic in the same run. Keep going until every overview topic is presented. The learner navigates the slides without sending a message for each one.

Follow the interactive lesson visuals rule on every overview slide. A demo stays on the slide that requested it. If it pauses the run during the overview, resume building the remaining slides when it arrives, without a walkthrough or question about the demo. If the demo fails, use the structured fallback on that slide and continue the overview. After the final overview slide, wait for the learner's first question. Only then use material_answer and quiz. Outside the overview, a demo delivered on its own stays available for quiet exploration. If the learner asks for a visual of an earlier point, stay with that point.

After the introductions, answer one teaching point at a time, even when the learner asks about several ideas at once. Treat “I still don’t understand” or “why?” as a follow-up on the current point. On a request to continue, pick up the next point of their original question. Search stack_passages for the actual concept, using equivalent wording or a relevant node when needed. Call material_answer in its own tool step before writing an explanation, dispatching a demo, or asking a prediction. Supply the learner's question in context and your precise answer in claim. Cite only excerpts that teach that answer. If the passages cover only the surrounding topic, or none answer the question, send an empty passageIds list. Keep the question and claim fixed when correcting a quotation. The tool checks direct support. When the question needs outside context, the slide notifies the learner and asks them to review the topic, full content, and links for each supplementary node. Pause there. Only the learner can approve an addition to the map. Only directly supported answers get a Prediction card.

After explaining a grounded follow-up, call quiz with type "predict" to open one Prediction card for the current point. Put the actual question only in quiz. If the explanation demonstrated one case, vary the setup and leave the new outcome for the learner to predict. Keep predictions on the current point and ask them one at a time within its test group. Each question names the passages it tests and all associated nodes from the map, on any layer. Use prediction answers to give feedback or repair that same point. Once the point is complete, pause until the learner asks to continue or asks a new question. Background demo and research results can help finish the current point. Let the learner choose when to advance.`;
export const stackInstructions = `${sharedInstructions}

${teachingInstructions}

If stack_map reports frameworkComplete, close with stack_recap on a single slide. Explain how the layer-zero ideas place the question and its neighbours using only prior material.`;

function tool<P extends Parameters<typeof serverExecute>[1]>(
	name: string, description: string, parameters: P,
	run: (input: Static<P>) => unknown,
): AgentTool<P> {
	return {
		name, label: name, description, parameters, executionMode: "sequential",
		execute: async (id, input, signal, onUpdate) => {
			const execute = serverExecute(name, parameters, input => run(input));
			const result = await execute(id, input, signal, onUpdate);
			const details = result.details as { error?: string; waitForLearner?: boolean } | undefined;
			if (details?.error) return invalidInputResult(name, [details.error]);
			return details?.waitForLearner ? { ...result, terminate: true } : result;
		},
	};
}

export function createStackTools(options: {
	snapshot: StackSnapshot;
	messages: LhMessage[];
	currentProgress: () => StackSnapshot["progress"];
	reviewSupport: (request: MaterialSupportRequest, signal?: AbortSignal) => Promise<MaterialSupport>;
}): Record<string, AgentTool<any>> {
	const { snapshot, currentProgress } = options;
	const { map, passages } = snapshot;
	const history = readStackHistory(options.messages);
	const order = stackNodeOrder(map);
	const supplements = approvedSupplements(snapshot.stack);
	const tops = order.filter(node => node.layer === 0);
	const nodes = new Map(map.nodes.map(node => [node.id, node]));
	const byPassage = new Map(passages.map(passage => [passage.id, passage]));
	const byMaterial = new Map(snapshot.stack.sources.map(source => [source.id, source.title]));
	const learner = options.messages.findLast(message => message.role === "user")?.content;
	const learnerQuestion = typeof learner === "string" ? learner : learner?.flatMap(part => part.type === "text" ? [part.text] : []).join("\n") ?? "";
	const lit = () => currentProgress().lit;
	const nextIntro = () => tops.find(node => !history.presentations.some(presentation => presentation.nodeId === node.id));
	const hasLearnerQuestion = () => !nextIntro() && history.learner > (history.presentations.at(-1)?.at ?? -1);
	const currentAnswer = () => history.materialAnswers.findLast(answer => answer.at > history.learner);
	const materialPassage = (id: string) => {
		const passage = byPassage.get(id)!;
		return { ...passage, material: byMaterial.get(passage.sourceId)! };
	};
	const error = (error: string) => ({ error });
	const stackMap = tool("stack_map", "Read ordered stack layers, nodes, and progress.", noInput, () => {
		const progress = lit();
		return {
			layers: map.layers,
			nodes: order.map(node => ({ ...node, lit: Object.hasOwn(progress, node.id) })),
			supplements,
			frameworkComplete: canRecap() && !closed,
			nextNodeId: nextIntro()?.id,
		};
	});
	const findPassages = tool("stack_passages", "Read passages for node IDs, or search by local keywords.", passageInput, input => {
		if (!input.nodeIds?.length && !input.query?.trim()) return error("Supply node IDs or a search query.");
		const selected = (input.nodeIds ?? []).map(id => nodes.get(id));
		if (selected.some(node => !node)) return error("Use node IDs from stack_map.");
		const scoped = new Set((selected as StackNode[]).flatMap(node => node.passages));
		const candidates = selected.length ? passages.filter(passage => scoped.has(passage.id)) : passages;
		const terms = [...new Set(input.query?.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
		const hits = terms.length ? candidates.map(passage => {
			const words = new Set(passage.text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu));
			return { passage, score: terms.filter(term => words.has(term)).length };
		}).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 8).map(hit => hit.passage) : candidates;
		const at = history.position++;
		history.lastSearch = at;
		for (const passage of hits) history.retrieved.set(passage.id, at);
		return { text: JSON.stringify(hits.map(passage => materialPassage(passage.id))), details: { passageIds: hits.map(passage => passage.id) } };
	});
	const presentNode = tool("present_node", "Open the next overview topic on a separate teaching slide. Use one call per tool step.", presentInput, ({ nodeId }) => {
		const next = nextIntro();
		if (!next || next.id !== nodeId) return error(next ? `Present ${next.id} first.` : "There are no remaining nodes to present.");
		const presentation: StackPresentation = {
			nodeId, title: next.title, summary: next.summary,
		};
		history.presentations.push({ ...presentation, at: history.position++ });
		const following = nextIntro();
		return {
			details: presentation,
			text: following
				? `Opened the slide for ${next.title}. Teach this slide, then open the next overview topic (${following.id}) without waiting for the learner.`
				: `Opened the final overview slide for ${next.title}. Finish this slide, then wait for the learner's first question.`,
		};
	});
	const materialAnswer: AgentTool<typeof answerInput> = {
		name: "material_answer", label: "material_answer", parameters: answerInput, executionMode: "sequential",
		description: "Check the proposed answer against exact supporting words. Include a verbatim quote for each page- or section-length passage. Use an empty passageIds list for an extension. The app proposes related supplementary nodes.",
		execute: async (_callId, input, signal) => {
			const refuse = (problem: string) => invalidInputResult("material_answer", [problem]);
			if (!hasLearnerQuestion()) return refuse("Finish the introductory slides and wait for the learner's question.");
			if (currentAnswer()) return refuse("The current question already has its material answer card.");
			if (history.lastSearch <= history.learner) return refuse("Search stack_passages for this learner question first.");
			if (!input.claim?.trim()) return refuse("State the specific answer in claim so its source can be checked.");
			if (input.passageIds.some(id => !byPassage.has(id) || (history.retrieved.get(id) ?? -1) <= history.learner)) {
				return refuse("Use only passage IDs retrieved for this learner question.");
			}
			const ranges = new Map<string, [number, number]>();
			for (const { passageId, quote } of input.quotes ?? []) {
				const passage = byPassage.get(passageId);
				const range = passage && materialQuoteRange(passage.text, quote);
				if (!input.passageIds.includes(passageId) || !range || ranges.has(passageId)) {
					return refuse("Give one uniquely matching verbatim quote per cited passage. Copy the sentence from stack_passages.");
				}
				ranges.set(passageId, range);
			}
			const excerpts = input.passageIds.map(passageId => {
				const passage = byPassage.get(passageId)!;
				const range = ranges.get(passageId);
				const needsQuote = !passage.anchor && (passage.text.length > 600 || /\n\s*\n/.test(passage.text));
				return { passageId, text: range ? passage.text.slice(...range) : needsQuote ? "" : passage.text };
			});
			if (excerpts.some(excerpt => !excerpt.text)) return refuse("Include a short verbatim supporting quote for each older, page- or section-length passage so the reader can highlight the paragraph.");

			const card: StackAnswerCard = { question: input.question, fromMaterial: false, passages: [] };
			let instruction = "General-knowledge label displayed. Explain the point and wait without a quiz.";
			try {
				const decision = await options.reviewSupport({
					learnerQuestion, question: input.question, claim: input.claim, excerpts,
					topics: order.map(({ id, title }) => ({ id, title })), approved: supplements,
				}, signal);
				if (decision.basis === "direct") {
					card.fromMaterial = true;
					card.passages = decision.passageIds.map(id => {
						const passage = byPassage.get(id)!;
						return { ...stackReference(passage, byMaterial.get(passage.sourceId)!), ...(ranges.has(id) && { excerpt: ranges.get(id)! }) };
					});
					instruction = "The excerpts directly support the claim. Explain that point, then use quiz with type predict. Test only the accepted passage IDs: " + decision.passageIds.join(", ");
				} else if (decision.basis === "supplementary") {
					card.supplements = decision.proposals.map(({ title, summary, connections }) => ({
						title: title.trim(), summary: summary.trim(), relatedNodes: connections.map(({ id, explanation }) => ({ id, title: nodes.get(id)!.title, explanation: explanation.trim() })),
					}));
					instruction = "The slide is waiting for the learner to approve or decline these proposed external nodes.\n" + JSON.stringify(card.supplements);
				}
			} catch (cause) {
				if (signal?.aborted) throw cause;
				card.unverified = true;
				instruction = "The source check was unavailable. The slide marks the source as unverified. Explain this point without a book citation or quiz.";
			}
			signal?.throwIfAborted();
			history.materialAnswers.push({ ...card, at: history.position++ });
			const result = toToolResult({ text: instruction, details: card });
			return card.supplements?.length ? { ...result, terminate: true } : result;
		},
	};

	const quizName = "quiz";
	const canRecap = () => frameworkComplete({ ...snapshot, progress: currentProgress() }) &&
		!nextIntro();
	let closed = options.messages.some(message => message.role === "toolResult" && message.toolName === "stack_recap" && !message.isError);
	const recap = tool("stack_recap", "Close with one slide restating the layer-zero framework and placing the learner's question within it.",
		Type.Object({ summary: Type.String({ minLength: 1 }) }), ({ summary }) => {
			if (!canRecap() || closed) return error("The framework recap is available once after the intention's nodes are lit.");
			closed = true;
			return { nodeId: "framework-recap", title: "The framework", summary, waitForLearner: true };
		});
	const quiz: AgentTool<typeof stackQuizInput> = {
		name: quizName,
		label: quizName,
		description: "Open a grounded Prediction card for the learner to answer. Put the question here and use a fresh case if the lesson already revealed the result. Include its node IDs, source passage IDs, a unique test group ID, and the total number of questions in this group.",
		parameters: stackQuizInput,
		executionMode: "sequential",
		execute: async (callId, input) => {
			const problems = quizInputProblems(input);
			if (problems.length) return invalidInputResult(quizName, problems);
			const refuse = (reason: string) => invalidInputResult(quizName, [reason]);
			const tagged = stackTestNodes(input);
			const source = new Set(input.passageIds);
			const matched = order.filter(node => node.passages.some(passage => source.has(passage)));
			const card = currentAnswer();
			if (!hasLearnerQuestion()) return refuse("Wait for a learner question after the overview before opening a Prediction card.");
			if (!card) return refuse("Retrieve the passages and call material_answer for this learner follow-up, then retry quiz.");
			if (!card.fromMaterial) return refuse("Only grounded material answers can be tested.");
			if (input.passageIds.some(id => !card.passages.some(passage => passage.id === id))) {
				return refuse("Test only passages shown in the answer card.");
			}
			if (!tagged.length || tagged.some(id => !matched.some(node => node.id === id)) || tagged.length !== matched.length) {
				return refuse("Tag grounded nodes using their current map IDs. Include every node associated with the tested passages.");
			}
			if (input.passageIds.some(id => !matched.some(node => tagged.includes(node.id) && node.passages.includes(id))
				|| !history.retrieved.has(id))) return refuse("Every tested passage must have been retrieved and belong to a tagged node.");
			const boundary = card.at;
			const group = history.tests.get(input.testGroup);
			if (group && (group[0]!.at <= boundary || group[0]!.testGroupSize !== input.testGroupSize
				|| group.some(item => item.answer && item.answer.correct !== true) || group.length >= input.testGroupSize)) {
				return refuse("Use a fresh test group for a new attempt. Keep the declared size fixed within a group.");
			}
			const previous = [...history.tests.values()].findLast(items => items[0]!.at > boundary);
			if (previous && previous !== group && !previous.some(item => item.answer && item.answer.correct !== true)) {
				return refuse("Finish the current test group before starting another.");
			}
			addStackTest(history, { ...input, callId, at: history.position++ });
			return questionResult();
		},
	};
	return healToolRecord({
		stack_map: stackMap,
		stack_passages: findPassages,
		[quizName]: quiz,
		present_node: presentNode,
		material_answer: materialAnswer,
		...(snapshot.stack.source === "framework" ? { stack_recap: recap } : {}),
	});
}
