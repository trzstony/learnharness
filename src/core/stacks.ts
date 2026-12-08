import type { MaterialMatch } from "./material-matching.ts";

export type StackMode = "active" | "passive";

export function hasTeachingStack(record: { stack?: true; stackMode?: StackMode }): boolean {
	return record.stack === true || record.stackMode !== undefined;
}

export interface LearningIntention { question: string; outcome: string }
export interface StackSource {
	id: string;
	title: string;
	kind: string;
	format?: "pdf" | "markdown" | "text";
	path?: string;
	url?: string;
	why?: string;
}
export interface StackFile {
	source: StackSource;
	bytes: Uint8Array;
}
export const SUPPLEMENT_TITLE_LIMIT = 120;
export const SUPPLEMENT_CONTENT_LIMIT = 1600;
export interface SupplementContent {
	title: string;
	summary: string;
}
export interface SupplementProposal extends SupplementContent { relatedNodes: { id: string; title: string; explanation?: string }[] }
export interface SupplementNode extends SupplementContent { id: string; relatedNodeIds: string[]; connectionNotes?: Record<string, string> }
export interface LegacySupplement extends SupplementContent { parentId: string }
export type SupplementReview = { decision: "approve"; title: string; summary: string } | { decision: "decline" };
export type SupplementStatus = { state: "pending" | "available" | "declined" | "removed" } | { state: "added"; node: SupplementNode };
export interface StackRecord {
	version: 1;
	annotations?: Record<string, StackAnnotation>;
	/** Main-stack nodes removed by the learner from the published map. */
	removedNodeIds?: string[];
	source: "material" | "framework";
	intention?: LearningIntention;
	sources: StackSource[];
	/** Only topics explicitly added by the learner. */
	supplements?: (SupplementNode | (LegacySupplement & { id: string }))[];
	/** Index refers to the proposal's position on the saved slide. */
	supplementReviews?: { callId: string; index: number; nodeId: string | null; removed?: true }[];
	candidates?: StackSource[];
	scoutAttempt?: string;
	scoutHint?: string;
	build: { status: "waiting" | "scouting" | "approval" | "building" | "ready" | "failed"; stage?: string; error?: string };
}

export const STACK_BYTE_LIMIT = 200 * 1024 * 1024;
export const STACK_PAGE_LIMIT = 1500;

export type PassageLocator = ({ pages: [number, number] } | { headings: string[] }) & { url?: string };
export interface StackPassage {
	id: string;
	sourceId: string;
	text: string;
	locator: PassageLocator;
	/** Paragraph on the physical PDF page, or in the text document. Text offsets use the original UTF-16 string. */
	anchor?: { paragraph: number; offsets?: [number, number] };
}

export interface StackReference extends Omit<StackPassage, "text"> {
	material: string;
	/** Exact supporting words within an older, coarser stored passage. */
	excerpt?: [number, number];
}

export interface StackAnswerCard {
	question: string;
	fromMaterial: boolean;
	passages: StackReference[];
	supplements?: SupplementProposal[];
	/** Earlier slides recorded a single connected topic. */
	supplement?: LegacySupplement & { parentTitle: string };
	unverified?: true;
}

export function slideSupplementProposals(card: StackAnswerCard): SupplementProposal[] {
	if (card.fromMaterial) return [];
	if (card.supplements) return card.supplements;
	const old = card.supplement;
	return old ? [{ title: old.title, summary: old.summary, relatedNodes: [{ id: old.parentId, title: old.parentTitle }] }] : [];
}

export function requestsSupplementReview(result: { toolName: string; isError?: boolean; details?: unknown }): boolean {
	const card = result.details as Partial<StackAnswerCard> | undefined;
	return result.toolName === "material_answer" && !result.isError && card?.fromMaterial === false && !!card.supplements?.length;
}

export function stackReference(passage: StackPassage, material: string): StackReference {
	const { id, sourceId, locator, anchor } = passage;
	return { id, sourceId, locator, material, ...(anchor && { anchor }) };
}

export type MaterialReaderView =
	| { format: "pdf"; page: number; lastPage?: number; paragraph?: number; passageText: string; quote?: string; related?: { paragraph: number; text: string }[] }
	| { format: "markdown" | "text"; content: string; start?: number; highlight?: [number, number]; highlights?: [number, number][]; precision: MaterialMatch["precision"]; matchIndex: number; matchCount: number;
		previous?: number; next?: number; definitions?: string };

export interface StackLayer { index: number; name: string; story: string }
export interface StackReason { serves: "intention" | "framework"; explanation: string }
export interface StackNode {
	id: string;
	layer: number;
	parent: string | null;
	parentConnection?: string;
	title: string;
	summary: string;
	topic: string;
	passages: string[];
	why?: StackReason;
}
export interface StackLink { from: string; to: string; label: string; layer: number }
export interface StackAnnotation {
	/** The learner's edited text, including any notes. */
	explanation?: string;
	/** Older saves kept personal notes in a separate field. */
	notes?: string;
}
export const stackItemKey = {
	node: (id: string) => JSON.stringify(["node", id]),
	supplementNode: (id: string) => JSON.stringify(["supplementNode", id]),
	parent: (parent: string, child: string) => JSON.stringify(["parent", parent, child]),
	supplement: (topic: string, supplement: string) => JSON.stringify(["supplement", topic, supplement]),
	layer: (link: StackLink) => JSON.stringify(["layer", link.from, link.to, link.label]),
};

export function hasStackItem(key: string, stack: StackRecord, map: StackMap): boolean {
	return map.nodes.some(n => key === stackItemKey.node(n.id) || (n.parent && key === stackItemKey.parent(n.parent, n.id)))
		|| map.links.some(link => key === stackItemKey.layer(link))
		|| approvedSupplements(stack).some(s => key === stackItemKey.supplementNode(s.id)
			|| s.relatedNodeIds.some(id => key === stackItemKey.supplement(id, s.id)));
}
export const STACK_NOTE_IMAGE_LIMIT = 12 * 1024 * 1024;
export interface StackAuditFlag { layer: number; reason: string }
export interface StackMap {
	version: 1;
	lessonTitle?: string;
	layers: StackLayer[];
	nodes: StackNode[];
	links: StackLink[];
	auditFlags: StackAuditFlag[];
	orphanPassages: string[];
}
export interface StackEvidence { at: string; chatId: string; evidence: string[] }
export interface StackProgress { version: 1; lit: Record<string, StackEvidence> }
export interface StackSnapshot {
	stack: StackRecord;
	map: StackMap;
	passages: StackPassage[];
	progress: StackProgress;
}

export function passageLocation(locator: PassageLocator): string {
	if ("headings" in locator) return locator.headings.join(" › ") || "Document";
	const [start, end] = locator.pages;
	return start === end ? `Page ${start}` : `Pages ${start}–${end}`;
}

export function stackNodeOrder(map: StackMap): StackNode[] {
	const order: StackNode[] = [];
	for (const { index } of map.layers) {
		const layer = map.nodes.filter(node => node.layer === index);
		if (index === 0) order.push(...layer);
		else {
			const parents = order.filter(node => node.layer === index - 1);
			order.push(...parents.flatMap(parent => layer.filter(node => node.parent === parent.id)),
				...layer.filter(node => node.parent === null));
		}
	}
	return order;
}

export function approvedSupplements(stack: StackRecord): SupplementNode[] {
	return (stack.supplements ?? []).map(item => "relatedNodeIds" in item ? item
		: { id: item.id, title: item.title, summary: item.summary, relatedNodeIds: [item.parentId] });
}

/** A saved node summary on its own does not explain a connection. */
function connectionNote(from: SupplementContent, to: SupplementContent, text: string | undefined) {
	const note = text?.trim();
	if (!note) return undefined;
	const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
	const normalized = normalize(note);
	return normalized !== normalize(from.summary) && normalized !== normalize(to.summary) ? note : undefined;
}

export function supplementConnectionNote(supplement: SupplementNode, topic: StackNode, text = supplement.connectionNotes?.[topic.id]) {
	return connectionNote(topic, supplement, text);
}

export function parentConnectionNote(parent: StackNode, child: StackNode, text = child.parentConnection) {
	return child.parent === parent.id ? connectionNote(parent, child, text) : undefined;
}

export function frameworkComplete(snapshot: StackSnapshot): boolean {
	const targets = snapshot.map.nodes.filter(node => node.why?.serves === "intention");
	return snapshot.stack.source === "framework" && targets.length > 0
		&& targets.every(node => Object.hasOwn(snapshot.progress.lit, node.id));
}
