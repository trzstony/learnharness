"use client";

import { StackLabel } from "./stack-label";
import { StackItemEditor } from "./stack-item-editor";
import * as Popper from "@radix-ui/react-popper";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "./ui/button";
import { useInteractionLayer } from "./interaction-layers";
import { parentConnectionNote, stackItemKey, supplementConnectionNote, type StackLink, type StackNode, type SupplementNode } from "@/src/core";
import { stackRequest } from "@/lib/stack-request";

type Endpoints = {
	key: string;
	from: StackNode;
	to: StackNode;
};
type LayerRelationship = Endpoints & { kind: "layer"; links: StackLink[] };
export type Relationship = LayerRelationship | (Endpoints & { kind: "parent" });
export type SupplementRelationship = { kind: "supplement"; key: string; from: StackNode; to: SupplementNode };
type MapRelationship = Relationship | SupplementRelationship;

export function supplementRelationships(supplements: SupplementNode[], nodes: Map<string, StackNode>): SupplementRelationship[] {
	return supplements.flatMap(to => [...new Set(to.relatedNodeIds)].flatMap(id => {
		const from = nodes.get(id);
		return from ? [{ kind: "supplement" as const, key: JSON.stringify(["supplement", id, to.id]), from, to }] : [];
	}));
}

// Both directions share a physical line. Keep each explanation and its original direction.
export function mapRelationships(links: StackLink[], nodes: Map<string, StackNode>): Relationship[] {
	const pairs = new Map<string, LayerRelationship>();
	for (const link of links) {
		const from = nodes.get(link.from), to = nodes.get(link.to);
		if (!from || !to) continue;
		const key = JSON.stringify([link.from, link.to].sort());
		const pair = pairs.get(key);
		if (pair) pair.links.push(link);
		else pairs.set(key, { kind: "layer", key, from, to, links: [link] });
	}
	const relationships: Relationship[] = [...pairs.values()];
	for (const child of nodes.values()) {
		const parent = child.parent && nodes.get(child.parent);
		if (parent) relationships.push({ kind: "parent", key: "parent/" + child.id, from: parent, to: child });
	}
	return relationships;
}

export interface EdgeSelection {
	key: string;
	line: SVGLineElement;
	fraction: number;
}

export interface EdgeProps {
	relationships: Relationship[];
	activeEdge?: string;
	onEdge: (edge: EdgeSelection) => void;
}

type Point = { x: number; y: number };

// Resolve the anchor against the live SVG so rotation, pan and zoom also move the explanation.
function screenPoint(line: SVGLineElement, fraction: number) {
	const point = new DOMPoint(line.x1.baseVal.value + fraction * (line.x2.baseVal.value - line.x1.baseVal.value),
		line.y1.baseVal.value + fraction * (line.y2.baseVal.value - line.y1.baseVal.value));
	return point.matrixTransform(line.getScreenCTM() ?? undefined);
}

export function RelationshipLine({ pair, from, to, active, opacity, stroke = "currentColor", strokeWidth = 1, onEdge }: {
	pair: MapRelationship; from: Point; to: Point; active: boolean; opacity: number; stroke?: string; strokeWidth?: number; onEdge: EdgeProps["onEdge"];
}) {
	const coords = { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
	const dash = { layer: undefined, parent: "3 4", supplement: "6 4" }[pair.kind];
	const label = pair.kind === "supplement" ? `Supplementary connection between ${pair.from.title} and ${pair.to.title}`
		: pair.kind === "parent" ? `Broader topic ${pair.from.title} to detail ${pair.to.title}` : `Connection between ${pair.from.title} and ${pair.to.title}`;
	return <g className="group/edge">
		<line {...coords} aria-hidden="true" stroke={stroke} strokeDasharray={dash}
			opacity={active ? 1 : opacity} strokeWidth={active ? 2.5 : strokeWidth}
			className="group-hover/edge:opacity-100 group-focus-within/edge:opacity-100 group-hover/edge:stroke-2 group-focus-within/edge:stroke-2" vectorEffect="non-scaling-stroke" />
		<line {...coords} role="button" tabIndex={0} aria-haspopup="dialog" aria-expanded={active}
			aria-label={label}
			stroke="transparent" strokeWidth={12} vectorEffect="non-scaling-stroke" className="[pointer-events:stroke] cursor-pointer outline-none"
			onClick={event => {
				const line = event.currentTarget, a = screenPoint(line, 0), b = screenPoint(line, 1);
				const dx = b.x - a.x, dy = b.y - a.y;
				const t = ((event.clientX - a.x) * dx + (event.clientY - a.y) * dy) / (dx * dx + dy * dy || 1);
				onEdge({ key: pair.key, line, fraction: Math.max(0, Math.min(1, t)) });
			}}
			onKeyDown={event => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				onEdge({ key: pair.key, line: event.currentTarget, fraction: 0.5 });
			}} />
	</g>;
}

function MissingConnectionNote({ stackId, kind, fromId, toId, onReady }: {
	stackId: string; kind: "supplement" | "parent"; fromId: string; toId: string; onReady: (value: string) => void;
}) {
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		const abort = new AbortController();
		void stackRequest<{ explanation: string }>(`/api/chats/${encodeURIComponent(stackId)}/stack/connections`, {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify(kind === "parent" ? { parentId: fromId, childId: toId } : { supplementId: toId, nodeId: fromId }), signal: abort.signal,
		}).then(result => { if (!abort.signal.aborted) onReady(result.explanation); })
			.catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); });
		return () => abort.abort();
	}, [stackId, kind, fromId, toId, attempt, onReady]);
	if (error) return <div><p role="alert">{error}</p><Button type="button" size="sm" variant="outline"
		onClick={() => { setError(""); setAttempt(value => value + 1); }}>Retry</Button></div>;
	return <p role="status" className="text-muted-foreground">Explaining this connection…</p>;
}

export function RelationshipDetails({ stackId, pair, edge, onClose, onNode }: {
	stackId: string; pair: MapRelationship; edge: EdgeSelection; onClose: () => void; onNode: (node: StackNode | SupplementNode) => void;
}) {
	const root = useRef<HTMLDivElement>(null);
	const [loaded, setLoaded] = useState<string>();
	const close = () => { onClose(); edge.line.focus({ preventScroll: true }); };
	useInteractionLayer({ kind: "popup", enabled: true, rootRef: root, onClose: () => { close(); return "closed"; } });
	const anchor = useMemo(() => ({ current: { contextElement: edge.line, getBoundingClientRect: () => {
		const p = screenPoint(edge.line, edge.fraction);
		return new DOMRect(p.x, p.y, 0, 0);
	} } }), [edge]);
	useEffect(() => {
		root.current?.focus({ preventScroll: true });
		const outside = (event: Event) => {
			if (!(event.target instanceof Node) || event.target === edge.line || root.current?.contains(event.target)) return;
			const viewport = event.target instanceof Element && event.target.closest<HTMLElement>("[data-selection-viewport]")?.dataset.selectionViewport;
			if (viewport && root.current?.contains(document.getElementById(viewport))) return;
			onClose();
		};
		// Scrolling the supplement list or resizing it can remove this anchor.
		const viewport = edge.line.closest<HTMLElement>('[role="group"]');
		const observer = new MutationObserver(() => {
			if (!edge.line.isConnected) { onClose(); viewport?.focus({ preventScroll: true }); }
		});
		if (viewport) observer.observe(viewport, { childList: true, subtree: true });
		document.addEventListener("pointerdown", outside, true);
		document.addEventListener("focusin", outside);
		return () => {
			observer.disconnect();
			document.removeEventListener("pointerdown", outside, true);
			document.removeEventListener("focusin", outside);
		};
	}, [edge, onClose]);
	const endpoint = (node: StackNode | SupplementNode) => <button type="button" className="text-left font-medium underline decoration-border underline-offset-4 hover:decoration-current"
		onClick={() => { onClose(); onNode(node); }}><StackLabel>{node.title}</StackLabel></button>;
	const explanation = (pair.kind === "supplement" ? supplementConnectionNote(pair.to, pair.from) : pair.kind === "parent" ? parentConnectionNote(pair.from, pair.to) : undefined) ?? loaded;
	return <Popper.Root>
		<Popper.Anchor virtualRef={anchor} />
		<Popper.Content ref={root} role="dialog" aria-label="Connection details" tabIndex={-1} sideOffset={7} collisionPadding={8}
			collisionBoundary={edge.line.closest('[role="group"]')} updatePositionStrategy="always"
			className="z-50 w-96 max-w-[calc(100vw-2rem)] space-y-2 overflow-y-auto rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-lg outline-none"
			style={{ maxHeight: "var(--radix-popper-available-height)" }}>
			{pair.kind !== "layer" ? <>
				<dl className="space-y-1.5">
					<div><dt className="text-xs text-muted-foreground">{pair.kind === "parent" ? "Broader topic" : "Main stack"} · L{pair.from.layer}</dt><dd>{endpoint(pair.from)}</dd></div>
					<div><dt className="text-xs text-muted-foreground">{pair.kind === "parent" ? `Detail · L${pair.to.layer}` : "Supplementary material"}</dt><dd>{endpoint(pair.to)}</dd></div>
				</dl>
				<StackItemEditor itemKey={stackItemKey[pair.kind](pair.from.id, pair.to.id)} original={explanation}>
					{explanation ? <p><StackLabel>{explanation}</StackLabel></p>
						: <MissingConnectionNote stackId={stackId} kind={pair.kind} fromId={pair.from.id} toId={pair.to.id} onReady={setLoaded} />}
				</StackItemEditor>
			</> : pair.links.map(link => {
				const forward = link.from === pair.from.id;
				return <div key={JSON.stringify(link)} className="space-y-1">
					<div>{endpoint(forward ? pair.from : pair.to)} → {endpoint(forward ? pair.to : pair.from)}</div>
					<StackItemEditor itemKey={stackItemKey.layer(link)} original={link.label}>
						<p><StackLabel>{link.label}</StackLabel></p>
					</StackItemEditor>
				</div>;
			})}
			<Button type="button" variant="ghost" size="sm" onClick={close}>Close</Button>
		</Popper.Content>
	</Popper.Root>;
}
