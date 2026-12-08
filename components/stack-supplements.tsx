"use client";

import { StackLabel, plainLabelTooltip } from "./stack-label";
import { useState, type CSSProperties } from "react";
import type { SupplementNode } from "@/src/core";
import type { ProjectedPoint } from "./stack-projection";
import { RelationshipLine, type EdgeProps, type SupplementRelationship } from "./stack-relationship";

export interface DiagramSize { width: number; height: number }
interface Point { x: number; y: number }

export function SupplementMarker({ node, point, width, color, selected, dimmed, showLabel, onSelect }: {
	node: SupplementNode; point: ProjectedPoint; width: number; color: string; selected: boolean;
	dimmed: boolean; showLabel: boolean; onSelect: (id: string) => void;
}) {
	const diameter = 15 * point.perspective;
	const target = Math.max(28, diameter + 8);
	const labelPosition = point.x < 78 ? "left-0" : width - point.x < 78 ? "right-0" : "left-1/2 -translate-x-1/2";
	return <button type="button" data-supplement-node={node.id} aria-label={`${node.title}, supplementary material`}
		aria-pressed={selected} title={plainLabelTooltip(`${node.title} · Supplementary material`)} onClick={() => onSelect(node.id)}
		style={{ left: point.x, top: point.y, width: target, height: target, "--marker-color": color, "--marker-size": `${diameter}px` } as CSSProperties}
		className={`group absolute flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full hover:z-10 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring ${dimmed ? "opacity-40 hover:opacity-100 focus-visible:opacity-100" : ""}`}>
		<span aria-hidden="true" style={{ scale: "var(--stack-marker-scale, 1)",
			background: "radial-gradient(circle at 32% 27%, color-mix(in oklab, var(--marker-color) 40%, white), var(--marker-color) 48%, color-mix(in oklab, var(--marker-color) 47%, var(--card)))" }}
			className="size-[var(--marker-size)] shrink-0 rounded-full outline outline-offset-2 outline-[var(--marker-color)] group-hover:outline-2 group-aria-pressed:outline-2" />
		<span aria-hidden="true" style={{ top: "calc(50% + var(--marker-size) * var(--stack-marker-scale, 1) / 2 + 6px)", scale: "var(--stack-marker-scale, 1)" }}
			className={`absolute ${labelPosition} w-max max-w-36 group-hover:max-w-64 group-focus-visible:max-w-64 origin-top truncate rounded bg-card/90 px-1 text-[11px] font-medium leading-tight ${showLabel ? "" : "hidden group-hover:block group-focus-visible:block"}`}><StackLabel>{node.title}</StackLabel></span>
	</button>;
}

export function layerDiagramSize(size: DiagramSize, hasSupplements: boolean): DiagramSize {
	if (!hasSupplements) return size;
	return size.width >= 520
		? { width: size.width - Math.min(196, Math.round(size.width * 0.27)), height: size.height }
		: { width: size.width, height: Math.max(1, size.height - 100) };
}

/** The flat layer view lists the supplements connected to this layer. */
export function LayerSupplementNodes({ size, main, nodes, links, points, selected, onSelect, activeEdge, onEdge }: {
	size: DiagramSize; main: DiagramSize; nodes: SupplementNode[]; points: Map<string, Point>;
	links: SupplementRelationship[];
	selected: string | null; onSelect: (id: string) => void;
} & Pick<EdgeProps, "activeEdge" | "onEdge">) {
	const [scroll, setScroll] = useState(0);
	const side = main.width < size.width;
	const header = 28, slot = side ? 46 : 136;
	const visibleLength = side ? size.height - header : size.width;
	const length = Math.max(visibleLength, nodes.length * slot);
	const inset = (length - nodes.length * slot) / 2;
	const scrollPosition = Math.min(scroll, length - visibleLength);
	const centerOf = (index: number) => inset + (index + 0.5) * slot;
	const centers = new Map(nodes.map((node, i) => [node.id, centerOf(i) - scrollPosition]));
	return <>
		<svg width={size.width} height={size.height} className="pointer-events-none absolute inset-0 text-primary">
			{links.map(pair => {
				const from = points.get(pair.from.id), at = centers.get(pair.to.id);
				if (at === undefined || at < 0 || at > visibleLength || !from || from.x < 0 || from.x > main.width || from.y < 0 || from.y > main.height) return null;
				const to = side ? { x: main.width + 13, y: header + at } : { x: at, y: main.height + header + 12 };
				const highlighted = selected === pair.to.id || selected === pair.from.id;
				return <RelationshipLine key={pair.key} pair={pair} from={from} to={to} active={activeEdge === pair.key}
					strokeWidth={highlighted ? 2 : 1.25} opacity={highlighted ? 0.9 : selected ? 0.23 : 0.48} onEdge={onEdge} />;
			})}
		</svg>
		<section aria-label="Supplementary nodes" data-supplement-rail="" className={`absolute ${side ? "border-l" : "border-t"} border-border/70`}
			style={side ? { left: main.width, top: 0, right: 0, bottom: 0 } : { left: 0, top: main.height, right: 0, bottom: 0 }}>
			<h4 className="absolute left-2 top-1 rounded bg-card px-1 text-xs font-medium text-muted-foreground">Supplementary material</h4>
			<div className={`absolute inset-x-0 bottom-0 overscroll-contain ${side ? "overflow-y-auto overflow-x-hidden" : "overflow-x-auto overflow-y-hidden"}`}
				style={{ top: header }} onScroll={event => setScroll(side ? event.currentTarget.scrollTop : event.currentTarget.scrollLeft)}
				onWheel={event => { if (!side && length > visibleLength && Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY; }}>
				<div className="relative" style={side ? { height: length } : { width: length, height: "100%" }}>
					{nodes.map((node, index) => <button key={node.id} type="button" title={plainLabelTooltip(node.title)}
						aria-label={`${node.title}, supplementary material`} aria-pressed={selected === node.id}
						onClick={() => onSelect(node.id)}
						className={`group absolute rounded-md px-2 text-xs hover:bg-muted/65 focus-visible:outline-2 focus-visible:-outline-offset-2 aria-pressed:bg-muted ${side ? "text-left" : "text-center"}`}
						style={side ? { top: centerOf(index) - slot / 2, height: slot, left: 0, right: 0 }
							: { left: centerOf(index) - slot / 2, width: slot, top: 0, bottom: 0 }}>
						<span aria-hidden="true" className={`absolute z-10 size-2.5 rounded-full border-2 border-primary bg-card group-aria-pressed:bg-primary ${side ? "left-2 top-1/2 -translate-y-1/2" : "left-1/2 top-[7px] -translate-x-1/2"}`} />
						<span className={`line-clamp-2 leading-tight ${side ? "ml-5" : "mt-4"}`}><StackLabel>{node.title}</StackLabel></span>
					</button>)}
				</div>
			</div>
		</section>
	</>;
}
