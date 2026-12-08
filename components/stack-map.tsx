"use client";

import { StackLabel, plainLabelTooltip } from "./stack-label";
import { forceCollide, forceLink, forceSimulation, forceX, forceY, type SimulationLinkDatum } from "d3-force";
import { select as selectElement } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import { RotateCcwIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { HostDialog } from "@/components/host-dialog";
import { InteractionLayerOwner, useInteractionLayer } from "@/components/interaction-layers";
import { ZOOM_MAX } from "@/components/pan-zoom";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { MaterialReferences } from "./material-references";
import { StackProse } from "./stack-prose";
import { StackNodeSearch } from "./stack-node-search";
import { StackEditors, StackItemEditor } from "./stack-item-editor";
import { layerDiagramSize, LayerSupplementNodes, SupplementMarker } from "./stack-supplements";
import { mapRelationships, supplementRelationships, RelationshipDetails, RelationshipLine, type SupplementRelationship, type EdgeProps, type EdgeSelection } from "./stack-relationship";
import { stackRequest } from "@/lib/stack-request";
import { StackBuildFailure } from "@/components/stack-build-failure";
import { fitStackProjection, initialStackOrientation, layoutStackPlanes, layoutStackSupplements, splitStackConnection, stackLayerHeight,
	stackMarkerRadius, stackPaintOrder, stackProjection, type ProjectedPoint, type StackOrientation, type StackWorldPoint } from "@/components/stack-projection";
import { approvedSupplements, stackItemKey, stackNodeOrder, type StackAnnotation, type StackRecord, type StackLink, type StackMap, type StackNode, type StackReference, type StackProgress, type SupplementNode } from "@/src/core";

export interface StackDetail {
	stack: StackRecord;
	map?: StackMap;
	progress?: StackProgress;
}

const topicColors = ["#596cf5", "#109b94", "#c77b15", "#e45142", "#a35ee8", "#d94f92", "#549e37", "#2494cd", "#91850c"];
const readableLabelsAtFit = 15;
type Point = { x: number; y: number };
type LayoutNode = Point & { id: string; anchor: Point };

function layoutLayers(layers: StackNode[][], links: StackLink[]): Map<string, Point>[] {
	const center = { x: 450, y: 290 };
	const topics = layers[0] ?? [];
	const anchors = new Map(topics.map((topic, index) => {
		const angle = 2 * Math.PI * index / topics.length - Math.PI / 2;
		return [topic.id, { x: center.x + 270 * Math.cos(angle), y: center.y + 165 * Math.sin(angle) }];
	}));
	const layouts = layers.map((layer, index) => {
		const nodes: LayoutNode[] = layer.map((node, ordinal) => {
			const anchor = anchors.get(node.topic) ?? center;
			const angle = ordinal * Math.PI * (3 - Math.sqrt(5));
			const radius = 9 * Math.sqrt(ordinal);
			return { id: node.id, anchor, x: anchor.x + radius * Math.cos(angle), y: anchor.y + radius * Math.sin(angle) };
		});
		const byId = new Map(nodes.map(node => [node.id, node]));
		const connections = links.filter(link => link.layer === index && byId.has(link.from) && byId.has(link.to)
			&& byId.get(link.from)?.anchor === byId.get(link.to)?.anchor)
			.map(link => ({ source: link.from, target: link.to }));
		const spacing = Math.min(53, 430 / Math.sqrt(layer.length));
		forceSimulation<LayoutNode, SimulationLinkDatum<LayoutNode>>(nodes).stop()
			.force("topic-x", forceX<LayoutNode>(node => node.anchor.x).strength(0.2))
			.force("topic-y", forceY<LayoutNode>(node => node.anchor.y).strength(0.2))
			.force("spacing", forceCollide<LayoutNode>(spacing).iterations(3))
			.force("connections", forceLink<LayoutNode, SimulationLinkDatum<LayoutNode>>(connections)
				.id(node => node.id).distance(2 * spacing).strength(0.12))
			.tick(90);
		return nodes;
	});
	// Fit every layer against the same bounds so topics stay aligned through the stack.
	const points = layouts.flat();
	const halfWidth = Math.max(center.x, ...points.map(point => Math.abs(point.x - center.x)));
	const halfHeight = Math.max(center.y, ...points.map(point => Math.abs(point.y - center.y)));
	return layouts.map(nodes => new Map(nodes.map(node => [node.id, {
		x: 50 + 43 * (node.x - center.x) / halfWidth,
		y: 50 + 43 * (node.y - center.y) / halfHeight,
	}])));
}

type MapViewportProps = { searchSelection: number } & ({ stack: true; children: (orientation: StackOrientation) => ReactNode }
	| { stack: false; nodeCount: number; children: ReactNode });

function MapViewport(props: MapViewportProps) {
	const stack = props.stack;
	const nodeCount = props.stack ? 0 : props.nodeCount;
	const helpId = useId();
	const viewport = useRef<HTMLDivElement>(null);
	const scene = useRef<HTMLDivElement>(null);
	const camera = useRef<ZoomBehavior<HTMLDivElement, unknown>>(null);
	const [orientation, setOrientation] = useState(initialStackOrientation);
	const drag = useRef<{ x: number; y: number; orientation: StackOrientation } | null>(null);
	useEffect(() => {
		const element = viewport.current!;
		const surface = selectElement<HTMLDivElement, unknown>(element);
		const labelZoom = Math.sqrt(nodeCount / readableLabelsAtFit);
		const behavior = zoom<HTMLDivElement, unknown>().scaleExtent([1, ZOOM_MAX]);
		const constrain = behavior.constrain();
		behavior.constrain((transform, extent) => constrain(transform, extent, extent))
			.filter(event => !(event.target as Element).closest("[data-supplement-rail]") && (event.type === "wheel" || event.type.startsWith("touch") || (
				event.type === "mousedown" && event.button === 0 && (!stack || event.shiftKey)
				&& !(event.target as Element).closest("button,[role=button]")
			)))
			.on("zoom", ({ transform }) => {
				if (!scene.current) return;
				scene.current.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})`;
				if (stack) {
					element.toggleAttribute("data-spread", transform.k > 1.2);
					scene.current.style.setProperty("--stack-marker-scale", String(1 / Math.sqrt(transform.k)));
				} else {
					element.toggleAttribute("data-spread", transform.k >= labelZoom);
					scene.current.style.setProperty("--label-scale", String(1 / transform.k));
				}
			});
		camera.current = behavior;
		surface.call(behavior).on("dblclick.zoom", null);
		return () => { surface.on(".zoom", null); camera.current = null; };
	}, [stack, nodeCount]);
	useEffect(() => {
		if (props.searchSelection && camera.current && viewport.current) {
			selectElement<HTMLDivElement, unknown>(viewport.current).call(camera.current.transform, zoomIdentity);
		}
	}, [props.searchSelection]);
	return <div ref={viewport} role="group" aria-label={stack ? "3D stack map" : "Layer map"} aria-describedby={helpId}
		tabIndex={0} className={`group/map cursor-grab touch-none overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 active:cursor-grabbing ${stack ? "absolute inset-0" : "relative h-[26rem]"}`}
		onKeyDown={event => {
			if (event.target !== event.currentTarget || !camera.current || !["+", "=", "-"].includes(event.key)) return;
			event.preventDefault();
			selectElement<HTMLDivElement, unknown>(event.currentTarget).call(camera.current.scaleBy, event.key === "-" ? 1 / 1.25 : 1.25);
		}}
		onPointerDown={event => {
			if (!stack || event.pointerType === "touch" || event.button !== 0 || event.shiftKey || (event.target as Element).closest("button,[role=button],[data-supplement-rail]")) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			drag.current = { x: event.clientX, y: event.clientY, orientation };
		}}
		onPointerMove={event => {
			const previous = drag.current;
			if (!previous) return;
			setOrientation({
				yaw: previous.orientation.yaw + (event.clientX - previous.x) * 0.008,
				pitch: Math.max(0.05, Math.min(1.4, previous.orientation.pitch + (event.clientY - previous.y) * 0.006)),
			});
		}}
		onLostPointerCapture={() => { drag.current = null; }}>
		<span id={helpId} className="sr-only">Scroll, pinch, or press plus and minus to zoom. {stack ? "Drag to rotate or Shift-drag to pan." : "Drag to pan."}</span>
		<div ref={scene} className="absolute inset-0 origin-top-left">{props.stack ? props.children(orientation) : props.children}</div>
	</div>;
}

function nodeAppearance(node: StackNode, colors: Map<string, string>, lit: StackProgress["lit"], chatId?: string) {
	const evidence = Object.hasOwn(lit, node.id) ? lit[node.id] : undefined;
	const isNew = chatId !== undefined && evidence?.chatId === chatId;
	const topic = colors.get(node.topic) ?? "var(--muted-foreground)";
	return {
		isNew,
		color: evidence ? topic : `color-mix(in oklab, ${topic} 63%, var(--muted-foreground))`,
		label: `${node.title}, ${isNew ? "lit in this session" : evidence ? "lit" : "unlit"}`,
	};
}

function useDiagramSize() {
	const ref = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ width: 0, height: 0 });
	useEffect(() => {
		const element = ref.current!;
		const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		measure();
		return () => observer.disconnect();
	}, []);
	return { ref, size };
}

interface SupplementMapProps {
	supplements: SupplementNode[];
	supplementLinks: SupplementRelationship[];
	selected: string | null;
	onSelectSupplement: (id: string) => void;
}

function ProjectedStack({ map, nodes, positions, orientation, colors, lit, current, chatId, onSelect, supplements, supplementLinks, selected, onSelectSupplement, relationships, activeEdge, onEdge }: {
	map: StackMap;
	nodes: StackNode[];
	positions: Map<string, StackWorldPoint>;
	orientation: StackOrientation;
	colors: Map<string, string>;
	lit: StackProgress["lit"];
	current?: StackNode;
	chatId: string;
	onSelect: (node: StackNode) => void;
} & SupplementMapProps & EdgeProps) {
	const { ref, size } = useDiagramSize();
	const count = map.layers.length;
	const outside = useMemo(() => layoutStackSupplements(supplements, positions), [supplements, positions]);
	const byId = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes]);
	const related = useMemo(() => {
		const supplement = supplements.find(node => node.id === selected);
		if (supplement) return new Set(supplement.relatedNodeIds);
		if (!current) return null;
		const ids = new Set([current.id]);
		for (const node of nodes) if (node.parent && ids.has(node.parent)) ids.add(node.id);
		for (let parent = current.parent; parent && !ids.has(parent); parent = byId.get(parent)?.parent ?? null) ids.add(parent);
		return ids;
	}, [nodes, byId, current, supplements, selected]);
	if (!size.width || !size.height) return <div ref={ref} className="absolute inset-0" />;
	const fit = fitStackProjection(size.width, size.height, count, [...outside.values()], orientation);
	const projection = stackProjection(orientation, fit, count);
	const projected = nodes.flatMap(node => {
		const position = positions.get(node.id);
		return position ? [{ node, point: projection.world(position) }] : [];
	});
	const pointById = new Map(projected.map(({ node, point }) => [node.id, point]));
	const line = (from: ProjectedPoint, to: ProjectedPoint) => ({ x1: from.x, y1: from.y, x2: to.x, y2: to.y });
	const scene: { height: number; depth: number; element: ReactNode }[] = map.layers.map(layer => {
		const corners = projection.corners(layer.index);
		const left = corners.reduce((a, b) => a.x < b.x ? a : b);
		const onLayer = projected.filter(({ node }) => node.layer === layer.index)
			.sort((a, b) => b.point.depth - a.point.depth);
		const element = <Fragment key={layer.index}>
			<svg width={size.width} height={size.height} className="pointer-events-none absolute inset-0 text-foreground">
				<polygon points={corners.map(point => `${point.x},${point.y}`).join(" ")} fill="var(--card)" fillOpacity={0.62}
					stroke="currentColor" strokeOpacity={0.16} />
				<polygon points={corners.map(point => `${point.x},${point.y}`).join(" ")} fill="currentColor" fillOpacity={0.03} />
				<text x={left.x + 6} y={left.y + 4} className="fill-muted-foreground text-[11px] font-semibold">
					L{layer.index}{size.width >= 520 && ` · ${layer.name}`}
				</text>
				{relationships.filter(pair => pair.to.layer === layer.index).map(pair => {
					const from = pointById.get(pair.from.id), to = pointById.get(pair.to.id);
					if (!from || !to) return null;
					const props = { pair, from, to, active: activeEdge === pair.key, onEdge };
					if (pair.kind === "parent") {
						const highlighted = related?.has(pair.from.id) && related.has(pair.to.id);
						return <RelationshipLine key={pair.key} {...props} stroke={highlighted ? colors.get(pair.to.topic) : undefined}
							strokeWidth={highlighted ? 1.5 : 1} opacity={highlighted ? 0.8 : related ? 0.05 : 0.2} />;
					}
					const highlighted = current && (pair.from.id === current.id || pair.to.id === current.id);
					return <RelationshipLine key={pair.key} {...props} opacity={highlighted ? 0.75 : related ? 0.09 : 0.22} />;
				})}
			</svg>
			{onLayer.map(({ node, point }) => {
				const appearance = nodeAppearance(node, colors, lit, chatId);
				const diameter = 2 * stackMarkerRadius(node.layer, point.perspective);
				const targetSize = Math.max(20, diameter);
				const style = { left: point.x, top: point.y, "--marker-color": appearance.color, "--marker-size": `${diameter}px`, width: targetSize, height: targetSize } as CSSProperties;
				const dimmed = related && !related.has(node.id);
				const showLabel = node.layer === 0 || current?.id === node.id || (related?.has(node.id) && (!current || node.layer <= current.layer + 1));
				return <button key={node.id} type="button" onClick={() => onSelect(node)} style={style} aria-label={appearance.label}
					aria-pressed={current?.id === node.id} title={plainLabelTooltip(node.title)}
					className="group absolute flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full hover:z-10 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring">
					<span aria-hidden="true" style={{ scale: "var(--stack-marker-scale, 1)" }}
						className={`pointer-events-none size-[var(--marker-size)] shrink-0 rounded-full bg-[var(--marker-color)] group-hover:outline-2 group-aria-pressed:outline-2 group-hover:outline-foreground group-aria-pressed:outline-foreground ${dimmed ? "opacity-25 group-hover:opacity-100 group-focus-visible:opacity-100" : ""} ${appearance.isNew ? "ring-1 ring-ring ring-offset-1 ring-offset-background" : ""}`} />
					<span aria-hidden="true" style={{ bottom: "calc(50% + var(--marker-size) * var(--stack-marker-scale, 1) / 2 + 4px)", scale: "var(--stack-marker-scale, 1)" }}
						className={`pointer-events-none absolute left-1/2 w-max max-w-36 group-hover:max-w-64 group-focus-visible:max-w-64 origin-bottom -translate-x-1/2 truncate rounded bg-card/90 px-1 text-[11px] font-medium leading-tight ${showLabel ? "block" : "hidden group-hover:block group-focus-visible:block"} ${!current && node.layer === 1 ? "group-data-[spread]/map:block" : ""} ${dimmed ? "opacity-40 group-hover:opacity-100 group-focus-visible:opacity-100" : ""}`}><StackLabel>{node.title}</StackLabel></span>
				</button>;
			})}
		</Fragment>;
		return { height: stackLayerHeight(layer.index, count), depth: 0, element };
	});
	const topicColor = (id: string) => colors.get(byId.get(id)?.topic ?? "") ?? "var(--muted-foreground)";
	// Each link has one continuous hit target behind the scene; its visible
	// segments still pass in front of and behind the individual planes.
	const supplementTargets: ReactNode[] = [];
	for (const pair of supplementLinks) {
		const source = positions.get(pair.from.id), position = outside.get(pair.to.id);
		if (!source || !position) continue;
		const active = activeEdge === pair.key;
		const highlighted = active || selected === pair.to.id || selected === pair.from.id;
		const stroke = topicColor(pair.from.id);
		supplementTargets.push(<RelationshipLine key={pair.key} pair={pair} from={projection.world(source)} to={projection.world(position)}
			active={active} opacity={0} stroke={stroke} onEdge={onEdge} />);
		for (const [i, [from, to]] of splitStackConnection(source, position, count).entries()) {
			const a = projection.world(from), b = projection.world(to);
			scene.push({ height: (from.y + to.y) / 2, depth: (a.depth + b.depth) / 2, element:
				<svg key={pair.key + i} aria-hidden="true" width={size.width} height={size.height} className="pointer-events-none absolute inset-0">
					<line data-supplement-link={pair.to.id} data-material-node={pair.from.id} {...line(a, b)}
						stroke={stroke} strokeDasharray="6 4" strokeWidth={highlighted ? 2 : 1.4}
						opacity={highlighted ? 0.95 : selected ? 0.24 : 0.7} vectorEffect="non-scaling-stroke" />
				</svg> });
		}
	}
	for (const node of supplements) {
		const position = outside.get(node.id);
		if (!position) continue;
		const point = projection.world(position);
		const isSelected = selected === node.id;
		const connected = selected !== null && node.relatedNodeIds.includes(selected);
		scene.push({ height: position.y, depth: point.depth, element:
			<SupplementMarker key={node.id} node={node} point={point} width={size.width} color={topicColor(node.relatedNodeIds[0] ?? "")}
				selected={isSelected} dimmed={!!selected && !isSelected && !connected}
				showLabel={supplements.length <= 8 || isSelected || connected} onSelect={onSelectSupplement} /> });
	}
	return <div ref={ref} className="absolute inset-0">
		{supplementTargets.length > 0 && <svg width={size.width} height={size.height} className="pointer-events-none absolute inset-0">{supplementTargets}</svg>}
		{stackPaintOrder(orientation, scene).map(item => item.element)}
	</div>;
}

function LayerDiagram({ nodes, relationships, activeEdge, onEdge, points, colors, lit, selected, chatId, onSelect, supplements, supplementLinks, onSelectSupplement }: {
	nodes: StackNode[];
	points: Map<string, Point>;
	colors: Map<string, string>;
	lit: StackProgress["lit"];
	chatId?: string;
	onSelect: (node: StackNode) => void;
} & SupplementMapProps & EdgeProps) {
	const { ref, size } = useDiagramSize();
	const main = layerDiagramSize(size, supplements.length > 0);
	const screen = new Map([...points].map(([id, point]) => [id, { x: point.x * main.width / 100, y: point.y * main.height / 100 }]));
	return (
		<div ref={ref} className="absolute inset-0">
			<div className="absolute left-0 top-0 overflow-hidden" style={main}>
				<svg preserveAspectRatio="none" viewBox="0 0 100 100" className="pointer-events-none absolute inset-0 size-full text-foreground">
					{relationships.map(pair => {
						const from = points.get(pair.from.id), to = points.get(pair.to.id);
						return from && to && <RelationshipLine key={pair.key} pair={pair} from={from} to={to}
							active={activeEdge === pair.key} opacity={0.35} onEdge={onEdge} />;
					})}
				</svg>
				{nodes.map(node => {
					const point = points.get(node.id)!;
					const { label, color, isNew } = nodeAppearance(node, colors, lit, chatId);
					const style = { left: `${point.x}%`, top: `${point.y}%` };
					return <button key={node.id} type="button" onClick={() => onSelect(node)} style={style}
						aria-label={label}
						aria-pressed={selected === node.id} title={plainLabelTooltip(node.title)}
						className="group pointer-events-auto absolute z-10 flex size-5 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full hover:z-20 focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-ring aria-pressed:z-20 aria-pressed:ring-2 aria-pressed:ring-ring">
						<span aria-hidden="true" style={{ backgroundColor: color }}
							className={`size-3.5 shrink-0 rounded-full border border-background/75 ${isNew ? "ring-2 ring-ring ring-offset-1 ring-offset-background" : ""}`} />
						<span aria-hidden="true" style={{ scale: "var(--label-scale, 1)" }}
							className={`pointer-events-none absolute top-full left-1/2 w-max max-w-[9rem] group-hover:max-w-64 group-focus-visible:max-w-64 origin-top -translate-x-1/2 truncate rounded bg-card/90 px-1 text-xs ${nodes.length > readableLabelsAtFit ? "hidden group-data-[spread]/map:block group-hover:block group-focus-visible:block group-aria-pressed:block" : ""}`}><StackLabel>{node.title}</StackLabel></span>
					</button>;
				})}
			</div>
			{supplements.length > 0 && size.width > 0 && <LayerSupplementNodes key={main.width < size.width ? "side" : "below"} size={size} main={main}
				nodes={supplements} links={supplementLinks} points={screen} selected={selected} onSelect={onSelectSupplement} activeEdge={activeEdge} onEdge={onEdge} />}
		</div>
	);
}

function NodeDisclosure({ label, onToggle, children }: { label: string; onToggle?: (open: boolean) => void; children: ReactNode }) {
	return <details onToggle={onToggle && (event => onToggle(event.currentTarget.open))} className="mt-4 border-t pt-3">
		<summary className="cursor-pointer text-sm font-medium">{label}</summary>
		{children}
	</details>;
}

function NodePassages({ stackId, node }: {
	stackId: string; node: StackNode;
}) {
	const [open, setOpen] = useState(false);
	const [passages, setPassages] = useState<StackReference[]>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		if (!open) return;
		const abort = new AbortController();
		stackRequest<{ passages: StackReference[] }>(`/api/chats/${stackId}/stack?node=${encodeURIComponent(node.id)}`, { signal: abort.signal })
			.then(data => setPassages(data.passages))
			.catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); });
		return () => abort.abort();
	}, [stackId, node.id, open]);

	return <NodeDisclosure label="From the material" onToggle={setOpen}>
		{error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
		{open && !passages && !error && <p className="mt-2 text-sm text-muted-foreground">Loading passages…</p>}
		{passages && <MaterialReferences chatId={stackId} references={passages} cue={node.title + "\n" + node.summary} />}
	</NodeDisclosure>;
}

function DeleteStackNodeDialog({ stackId, node, hasChildren, onClose, onDeleted }: {
	stackId: string; node: StackNode | SupplementNode; hasChildren: boolean; onClose: () => void; onDeleted: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const heading = useId();
	const cancel = useRef<HTMLButtonElement>(null);
	async function remove() {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			await stackRequest<void>(`/api/chats/${encodeURIComponent(stackId)}/stack/nodes/${encodeURIComponent(node.id)}`, { method: "DELETE" });
			onDeleted();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not delete the node.");
			setBusy(false);
		}
	}
	return <HostDialog open aria-labelledby={heading} initialFocusRef={cancel} onClose={() => {
		if (busy) return "blocked";
		onClose(); return "closed";
	}} backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
		frame={<div className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 text-sm shadow-xl" />}>
		<h2 id={heading} className="font-semibold text-destructive">Delete node?</h2>
		<p className="mt-2 font-medium"><StackLabel>{node.title}</StackLabel></p>
		<p className="mt-2 text-muted-foreground">This removes the node, its notes, and its links from the map.{hasChildren && " Child topics stay on their current layers."}</p>
		{error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
		<div className="mt-4 flex justify-end gap-2">
			<Button ref={cancel} type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
			<Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete node"}</Button>
		</div>
	</HostDialog>;
}

export function StackMapView({ detail, chatId, stackId, onSave, onDelete }: {
	detail: StackDetail; chatId: string; stackId: string; onSave: (key: string, annotation: StackAnnotation) => void; onDelete: () => void;
}) {
	const { stack, map, progress } = detail;
	const [layer, setLayer] = useState<number | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<StackNode | SupplementNode>();
	const [searchSelection, revealSearchSelection] = useReducer((revision: number) => revision + 1, 0);
	const [edge, setEdge] = useState<EdgeSelection | null>(null);
	const dismissEdge = useCallback(() => setEdge(null), []);
	const ordered = useMemo(() => map ? stackNodeOrder(map) : [], [map]);
	const byId = useMemo(() => new Map(ordered.map(node => [node.id, node])), [ordered]);
	const relationships = useMemo(() => mapRelationships(map?.links ?? [], byId), [map, byId]);
	const supplements = useMemo(() => approvedSupplements(stack), [stack]);
	const supplementLinks = useMemo(() => supplementRelationships(supplements, byId), [supplements, byId]);
	const activePair = edge && (relationships.find(pair => pair.key === edge.key) ?? supplementLinks.find(pair => pair.key === edge.key));
	const edgeProps = { activeEdge: activePair?.key, relationships, onEdge: (next: EdgeSelection) =>
		setEdge(previous => previous?.key === next.key ? null : next) };
	const currentSupplement = supplements.find(node => node.id === selected);
	const visibleSupplements = layer === null ? supplements : supplements.filter(node => node.relatedNodeIds.some(id => byId.get(id)?.layer === layer));
	const byLayer = useMemo(() => map?.layers.map(({ index }) => ordered.filter(node => node.layer === index)) ?? [], [map, ordered]);
	const colors = useMemo(() => new Map((byLayer[0] ?? []).map((node, i) => [node.id, topicColors[i % topicColors.length]!])), [byLayer]);
	const positions = useMemo(() => layoutStackPlanes(byLayer, map?.links ?? []), [byLayer, map?.links]);
	const showLayer = layer !== null;
	const layouts = useMemo(() => showLayer ? layoutLayers(byLayer, map?.links ?? []) : [], [byLayer, showLayer, map?.links]);
	if (!map) return null;
	const current = selected ? byId.get(selected) : undefined;
	const selectedNode = current ?? currentSupplement;
	const lit = progress?.lit ?? {};
	const layerInfo = layer === null ? undefined : map.layers[layer];
	const showDetails = Boolean(current || currentSupplement || layerInfo);
	const connectedSupplements = current ? supplements.filter(node => node.relatedNodeIds.includes(current.id)) : [];
	const children = current ? ordered.filter(node => node.parent === current.id) : [];
	const select = (node: StackNode | SupplementNode) => {
		setSelected(node.id);
		if (layer !== null && "layer" in node) setLayer(node.layer);
	};
	const selectFromSearch = (node: StackNode | SupplementNode) => {
		dismissEdge();
		select(node);
		if (!("layer" in node) && !visibleSupplements.includes(node)) setLayer(null);
		revealSearchSelection();
	};
	const clearSelection = () => { setSelected(null); dismissEdge(); };
	const openLayer = (index: number | null) => { clearSelection(); setLayer(index); };
	const nodeButton = (id: string) => {
		const node = byId.get(id);
		return node && <button type="button" className="text-left underline decoration-border underline-offset-4 hover:text-foreground"
			onClick={() => select(node)}><StackLabel>{node.title}</StackLabel></button>;
	};
	return (
		<StackEditors stackId={stackId} annotations={stack.annotations} onSave={onSave}>
		<div className="flex min-h-0 flex-1 flex-col gap-3" aria-label="Stack">
			{stack.intention && <section className="shrink-0 space-y-1 text-sm"><h3 className="font-semibold">{stack.intention.question}</h3><p className="text-muted-foreground">{stack.intention.outcome}</p></section>}
			<div className="flex shrink-0 flex-wrap items-center gap-1.5" aria-label="Map view">
				<Button size="sm" variant={layer === null ? "default" : "outline"} aria-pressed={layer === null} onClick={() => openLayer(null)}>3D stack</Button>
				{map.layers.map(item => <Button key={item.index} size="sm" variant={layer === item.index ? "default" : "outline"}
					aria-pressed={layer === item.index} onClick={() => openLayer(item.index)}>L{item.index} · {item.name}</Button>)}
				<Button type="button" size="icon-sm" variant="outline" disabled={!selected}
					aria-label="Reset node selection" title="Reset node selection" onClick={clearSelection}>
					<RotateCcwIcon aria-hidden="true" />
				</Button>
				<StackNodeSearch nodes={ordered} supplements={supplements} onSelect={selectFromSearch} />
			</div>
			<div className={`grid gap-3 ${showLayer ? "shrink-0" : "flex-1 grid-rows-[minmax(26rem,1fr)]"} ${showDetails ? "lg:grid-cols-[minmax(0,1fr)_minmax(15rem,30%)]" : ""}`}>
				<div className="relative overflow-hidden rounded-lg border bg-card">
					{layer === null
						? <MapViewport key="stack" stack searchSelection={searchSelection}>{orientation => <ProjectedStack {...edgeProps} map={map} nodes={ordered} positions={positions}
							orientation={orientation} colors={colors} lit={lit} current={current} chatId={chatId} onSelect={select}
							supplements={visibleSupplements} supplementLinks={supplementLinks} selected={selected} onSelectSupplement={setSelected} />}</MapViewport>
						: <MapViewport key={layer} stack={false} searchSelection={searchSelection} nodeCount={byLayer[layer]!.length}>
							<LayerDiagram {...edgeProps} nodes={byLayer[layer]!} relationships={relationships.filter(pair => pair.kind === "layer" && pair.from.layer === layer)} points={layouts[layer]!}
								colors={colors} lit={lit} selected={selected} chatId={chatId} onSelect={select}
								supplements={visibleSupplements} supplementLinks={supplementLinks.filter(pair => pair.from.layer === layer)} onSelectSupplement={setSelected} />
						</MapViewport>}
					{edge && activePair && <RelationshipDetails key={activePair.key} stackId={stackId} edge={edge} pair={activePair} onClose={dismissEdge} onNode={select} />}
				</div>
				{showDetails && <aside className="max-h-[38rem] overflow-auto rounded-lg border bg-card p-4 text-sm">
					{currentSupplement ? <>
						<div className="mb-2 flex items-start justify-between gap-2">
							<h3 className="text-lg font-semibold"><StackLabel>{currentSupplement.title}</StackLabel></h3>
							<Button size="sm" variant="ghost" onClick={clearSelection}>Close</Button>
						</div>
						<StackItemEditor key={currentSupplement.id} itemKey={stackItemKey.supplementNode(currentSupplement.id)} original={currentSupplement.summary}>
							<StackProse>{currentSupplement.summary}</StackProse>
						</StackItemEditor>
						{currentSupplement.relatedNodeIds.length > 0 && <section className="mt-4"><h4 className="font-semibold">Connected topics</h4>
							<ul>{currentSupplement.relatedNodeIds.map(id => <li key={id}>{nodeButton(id)}</li>)}</ul>
						</section>}
					</> : current ? <>
						<div className="flex items-start justify-between gap-2">
							<h3 className="text-lg font-semibold"><StackLabel>{current.title}</StackLabel></h3>
							<Button size="sm" variant="ghost" onClick={clearSelection}>Close</Button>
						</div>
						<StackItemEditor key={current.id} itemKey={stackItemKey.node(current.id)} original={current.summary}>
							<StackProse className="mt-2">{current.summary}</StackProse>
						</StackItemEditor>
						{current.parent && <NodeDisclosure key={`parent/${current.id}`} label="Parent">
							<div className="mt-2">{nodeButton(current.parent)}</div>
						</NodeDisclosure>}
						{children.length > 0 && <NodeDisclosure key={`children/${current.id}`} label="Children">
							<ul className="mt-2 space-y-1">{children.map(node => <li key={node.id}>{nodeButton(node.id)}</li>)}</ul>
						</NodeDisclosure>}
						{connectedSupplements.length > 0 && <section className="mt-4"><h4 className="font-semibold">Supplementary material</h4>
							<ul>{connectedSupplements.map(node => <li key={node.id}><button type="button" onClick={() => setSelected(node.id)}
								className="text-left underline decoration-dashed underline-offset-4"><StackLabel>{node.title}</StackLabel></button></li>)}</ul>
						</section>}
						<NodePassages key={`passages/${current.id}`} stackId={stackId} node={current} />
					</> : layerInfo && <>
						<h3 className="text-lg font-semibold">{layerInfo.name}</h3>
						<StackProse className="mt-2">{layerInfo.story}</StackProse>
					</>}
					{selectedNode && <Button type="button" size="sm" variant="ghost" className="mt-3 text-destructive" onClick={() => setDeleting(selectedNode)}>Delete node</Button>}
				</aside>}
			</div>
			{deleting && <DeleteStackNodeDialog stackId={stackId} node={deleting} hasChildren={ordered.some(node => node.parent === deleting.id)}
				onClose={() => setDeleting(undefined)} onDeleted={() => {
					setDeleting(undefined);
					clearSelection();
					onDelete();
				}} />}
		</div>
		</StackEditors>
	);
}

export function StackMapPopup({ stackId, chatId, onClose }: { stackId: string; chatId: string; onClose: () => void }) {
	const ref = useRef<HTMLDivElement>(null);
	const [detail, setDetail] = useState<StackDetail>();
	const [error, setError] = useState<string>();
	const [revision, refreshDetail] = useReducer((value: number) => value + 1, 0);
	const layer = useInteractionLayer({ kind: "view", enabled: true, rootRef: ref, onClose: () => { onClose(); return "closed"; } });
	useServerEvent("record-changed", event => { if (event.chatId === stackId) refreshDetail(); });
	useServerEvent("turn-settled", event => { if (event.chatId === stackId) refreshDetail(); });
	useServerResync(refreshDetail);
	useEffect(() => {
		const abort = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const refresh = () => {
			void stackRequest<StackDetail>(`/api/chats/${stackId}/stack`, { signal: abort.signal }).then(data => {
				if (abort.signal.aborted) return;
				setDetail(data);
				setError(undefined);
				if (data.stack.build.status === "building" || data.stack.build.status === "scouting") timer = setTimeout(refresh, 2000);
			}).catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); });
		};
		refresh();
		return () => { abort.abort(); clearTimeout(timer); };
	}, [stackId, revision]);
	return <InteractionLayerOwner.Provider value={layer.id}><div ref={ref} role="region" aria-label="Stack" style={{ zIndex: 100 + layer.order }}
		className="pointer-events-auto absolute inset-0 z-40 flex flex-col overflow-auto bg-background/95 p-4 backdrop-blur">
		<div className="mb-3 flex shrink-0 items-center justify-between gap-3">
			<h2 className="text-lg font-semibold">{"Stack"}</h2>
			<Button variant="outline" size="sm" onClick={onClose}>Close</Button>
		</div>
		{error ? <p role="alert">{error}</p> : detail?.map ? <StackMapView key={stackId} detail={detail} chatId={chatId} stackId={stackId} onDelete={refreshDetail}
			onSave={(key, annotation) => setDetail(current => current && ({ ...current, stack: {
				...current.stack, annotations: { ...current.stack.annotations, [key]: annotation },
			} }))} />
			: detail?.stack.build.status === "failed" ? <StackBuildFailure key={detail.stack.scoutAttempt} chatId={stackId} reason={detail.stack.build.error} onRetry={refreshDetail} />
				: <p className="text-sm text-muted-foreground">{detail?.stack.build.stage ?? (detail ? "Preparing the stack…" : "Loading stack…")}</p>}
	</div></InteractionLayerOwner.Provider>;
}
