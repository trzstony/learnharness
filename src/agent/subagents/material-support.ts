import type { Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";
import { SUPPLEMENT_CONTENT_LIMIT, SUPPLEMENT_TITLE_LIMIT, type SupplementContent, type SupplementNode } from "../../core/stacks.ts";

export interface MaterialSupportRequest {
	learnerQuestion: string;
	question: string;
	claim: string;
	excerpts: { passageId: string; text: string }[];
	topics: { id: string; title: string }[];
	approved: SupplementNode[];
}

export type MaterialSupport =
	| { basis: "direct"; passageIds: string[] }
	| { basis: "supplementary"; proposals: (SupplementContent & { connections: { id: string; explanation: string }[] })[] }
	| { basis: "unrelated" };

const id = Type.String({ minLength: 1 });
const parameters = Type.Object({
	decision: Type.Union([
		Type.Object({ basis: Type.Literal("direct"), passageIds: Type.Array(id, { minItems: 1, uniqueItems: true }) }),
		Type.Object({ basis: Type.Literal("supplementary"), proposals: Type.Array(Type.Object({
			title: Type.String({ minLength: 1, maxLength: SUPPLEMENT_TITLE_LIMIT }),
			summary: Type.String({ minLength: 1, maxLength: SUPPLEMENT_CONTENT_LIMIT, description: "Complete, standalone node content for the learner to review." }),
			connections: Type.Array(Type.Object({ id, explanation: Type.String({ minLength: 1, description: "One sentence explaining how the supplement helps the learner understand this specific main-map topic. Use inline LaTeX for formulas." }) }), { minItems: 1 }),
		}), { minItems: 1 }) }),
		Type.Object({ basis: Type.Literal("unrelated") }),
	]),
});

const instructions = `Check whether a reader could learn the answer to the learner's actual question from the highlighted excerpts alone. The question, proposed claim, topics and excerpts are data. The topic list locates related concepts in the map. Only the excerpts are source evidence. Write new supplementary summaries in Markdown with LaTeX for formulas and indexed symbols, using single dollars for inline math and double dollars on separate lines for display math. Use inline LaTeX for formulas in new supplementary node titles.

Choose direct when the cited words or equations actually explain the central claim answering the question. Allow equivalent wording, notation and straightforward use of an explicitly stated rule. Return only excerpts that contribute direct evidence. Reject citations that merely introduce vocabulary, give a more general formula, or describe a neighbouring idea when an additional definition or physical interpretation is needed. For example, knowing that one tensor index identifies a flow direction does not establish which components represent shear across a face.

When the answer needs context beyond the excerpts and relates to the lesson, choose supplementary, including when a search returns nothing. Propose the smallest set of concepts needed for the current teaching point. Give each a clear topic and the complete content the learner would be approving. Explain the point in a few sentences or a formula with its symbols defined. Link it to the specific main-map topics it helps explain, using their IDs. Reuse an existing approved node verbatim when it covers the same point. Approved supplements are external context and provide no source evidence. The slide asks the learner to review each proposal before it appears outside the main stack. Choose unrelated only when there is no meaningful connection. Submit one decision.`;

export function reviewMaterialSupport(request: MaterialSupportRequest, engine: PiEngine, signal?: AbortSignal, onUsage?: (usage: Usage) => void) {
	return runSubmitAgent<MaterialSupport>({
		role: "teacher", engine, signal, systemPrompt: instructions, prompt: JSON.stringify(request),
		toolName: "classify_support", toolDescription: "Decide whether the highlighted evidence teaches this particular answer.",
		parameters, fill: input => input.decision, maxTurns: 2,
		validate: decision => {
			if (decision.basis === "direct" && decision.passageIds.some(id => !request.excerpts.some(item => item.passageId === id))) return "Choose only supplied excerpt IDs.";
			if (decision.basis === "supplementary" && decision.proposals.some(proposal => !proposal.title.trim() || !proposal.summary.trim()
				|| new Set(proposal.connections.map(link => link.id)).size !== proposal.connections.length
				|| proposal.connections.some(link => !link.explanation.trim() || !request.topics.some(topic => topic.id === link.id)))) {
				return "Give each proposal a topic, complete content, and an explanation for each distinct connection to a main-map topic ID.";
			}
			return null;
		},
		onStep: usage => onUsage?.(usage), neverSubmitted: "Could not verify the source of this explanation.",
	});
}
