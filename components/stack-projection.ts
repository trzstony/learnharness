import { forceCollide, forceLink, forceSimulation, forceX, forceY, type SimulationLinkDatum } from "d3-force";
import type { StackLink, StackNode, SupplementNode } from "@/src/core";

interface Point { x: number; y: number }
interface LayoutNode extends Point { id: string; anchor: Point }
export interface StackWorldPoint extends Point { z: number }
export interface StackOrientation { yaw: number; pitch: number }
export interface ProjectedPoint extends Point { depth: number; perspective: number }

export const initialStackOrientation: StackOrientation = { yaw: -0.6, pitch: 0.55 };
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
const horizontalCorners = [[-1.15, -1.1], [1.15, -1.1], [1.15, 1.1], [-1.15, 1.1]] as const;

// Children start near their parents. Repulsion clears room for markers and
// same-layer links gently pull connected concepts toward each other.
export function layoutStackPlanes(layers: StackNode[][], links: StackLink[]): Map<string, StackWorldPoint> {
	const points = new Map<string, Point>();
	const roots = layers[0] ?? [];
	roots.forEach((node, index) => {
		const angle = index * goldenAngle - Math.PI / 2;
		const radius = 0.94 * Math.sqrt((index + 0.55) / roots.length);
		points.set(node.id, { x: radius * Math.cos(angle) * 1.07, y: radius * Math.sin(angle) });
	});
	for (const layer of layers.slice(1)) {
		const center = { x: 0, y: 0 };
		const nodes: LayoutNode[] = layer.map((node, index) => {
			const anchor = (node.parent && points.get(node.parent)) || center;
			const angle = index * goldenAngle;
			return { id: node.id, anchor, x: anchor.x + 0.12 * Math.cos(angle), y: anchor.y + 0.12 * Math.sin(angle) };
		});
		const ids = new Set(nodes.map(node => node.id));
		const connections = links.filter(link => ids.has(link.from) && ids.has(link.to))
			.map(link => ({ source: link.from, target: link.to }));
		const spacing = Math.min(0.17, 0.78 / Math.sqrt(nodes.length));
		forceSimulation<LayoutNode, SimulationLinkDatum<LayoutNode>>(nodes).stop()
			.force("parent-x", forceX<LayoutNode>(node => node.anchor.x).strength(0.18))
			.force("parent-y", forceY<LayoutNode>(node => node.anchor.y).strength(0.18))
			.force("spacing", forceCollide<LayoutNode>(spacing).iterations(3))
			.force("links", forceLink<LayoutNode, SimulationLinkDatum<LayoutNode>>(connections)
				.id(node => node.id).distance(2 * spacing).strength(0.06))
			.tick(100);
		const extent = Math.max(1, ...nodes.map(node => Math.max(Math.abs(node.x) / 1.02, Math.abs(node.y) / 0.96)));
		for (const node of nodes) points.set(node.id, { x: node.x / extent, y: node.y / extent });
	}
	const world = new Map<string, StackWorldPoint>();
	for (const [layer, nodes] of layers.entries()) {
		const y = stackLayerHeight(layer, layers.length);
		for (const node of nodes) {
			const footprint = points.get(node.id)!;
			world.set(node.id, { x: footprint.x, y, z: footprint.y });
		}
	}
	return world;
}

export function stackLayerHeight(layer: number, count: number) {
	return ((count - 1) / 2 - layer) * 0.73;
}

function cornersAt(y: number): StackWorldPoint[] {
	return horizontalCorners.map(([x, z]) => ({ x, y, z }));
}

function perspectiveProjection({ yaw, pitch }: StackOrientation) {
	const cosYaw = Math.cos(yaw), sinYaw = Math.sin(yaw);
	const cosPitch = Math.cos(pitch), sinPitch = Math.sin(pitch);
	// The camera looks DOWN on the stack (pitch > 0): a plane's far edge sits
	// higher on screen than its near edge, and a higher layer is nearer the
	// camera (smaller depth) than the layers under it. (The reference
	// template mixed the two conventions: its projection looked up from below
	// while it painted the top plane last, so occlusion and perspective
	// disagreed.) depth grows away from the camera.
	return ({ x, y, z }: StackWorldPoint): ProjectedPoint => {
		const across = x * cosYaw - z * sinYaw;
		const receding = x * sinYaw + z * cosYaw;
		const up = y * cosPitch + receding * sinPitch;
		const depth = receding * cosPitch - y * sinPitch;
		const perspective = 4 / (4 + depth);
		return { x: across * perspective, y: -up * perspective, depth, perspective };
	};
}

/** Place each approval once relative to the linked topics. All candidates
 *  are beyond the corners of the planes, including those at the back.
 *  Prefer short links and space for labels in the opening view. */
export function layoutStackSupplements(supplements: SupplementNode[], material: Map<string, StackWorldPoint>) {
	const project = perspectiveProjection(initialStackOrientation);
	const placed = new Map<string, StackWorldPoint>();
	const labels: Point[] = [];
	const slots = 24, angleStep = 2 * Math.PI / slots;
	for (const node of supplements) {
		const anchors = node.relatedNodeIds.flatMap(id => material.get(id) ?? []);
		const center = anchors.reduce((sum, p) => ({ x: sum.x + p.x, y: sum.y + p.y, z: sum.z + p.z }), { x: 0, y: 0, z: 0 });
		const weight = Math.max(1, anchors.length);
		center.x /= weight;
		center.y /= weight;
		center.z /= weight;
		const distanceFromCenter = Math.hypot(center.x, center.z);
		const direction = distanceFromCenter > 0.05 ? Math.atan2(center.z, center.x) : -initialStackOrientation.yaw;
		const radius = 2.02 + 0.13 * Math.min(1, distanceFromCenter);
		// Offset the samples within a slot so even many approvals for the
		// same topic can have distinct positions without shifting old ones.
		const offset = (placed.size * goldenAngle) % angleStep;
		let best: StackWorldPoint | undefined;
		let bestCost = Infinity;
		for (const lift of [0.24, -0.28, 0.54, -0.58]) {
			const y = center.y + lift;
			const corners = cornersAt(y).map(p => project(p).x);
			const left = Math.min(...corners), right = Math.max(...corners);
			for (let i = 0; i < slots; i++) {
				const angle = direction + offset + i * angleStep;
				const p = { x: radius * Math.cos(angle), y, z: radius * Math.sin(angle) };
				const screen = project(p);
				const gap = Math.max(left - screen.x, screen.x - right);
				let cost = (p.x - center.x) ** 2 + lift ** 2 + (p.z - center.z) ** 2 + 4 * Math.max(0, 0.22 - gap) ** 2;
				for (const label of labels) {
					const distance = Math.hypot((screen.x - label.x) * 0.7, (screen.y - label.y) * 1.3);
					cost += 16 * Math.max(0, 0.55 - distance) ** 2;
				}
				if (cost < bestCost) { best = p; bestCost = cost; }
			}
		}
		placed.set(node.id, best!);
		labels.push(project(best!));
	}
	return placed;
}

/** Split at each crossed plane so the translucent layers can occlude a
 *  dashed connection in exactly the same order as its endpoints. */
export function splitStackConnection(from: StackWorldPoint, to: StackWorldPoint, count: number): [StackWorldPoint, StackWorldPoint][] {
	const crossings: number[] = [];
	if (from.y !== to.y) {
		for (let layer = 0; layer < count; layer++) {
			const t = (stackLayerHeight(layer, count) - from.y) / (to.y - from.y);
			if (t > 0 && t < 1) crossings.push(t);
		}
	}
	const points = [from, ...crossings.sort((a, b) => a - b).map(t => ({
		x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y), z: from.z + t * (to.z - from.z),
	})), to];
	return points.slice(1).map((end, i) => [points[i]!, end]);
}

/** The camera's height in stack coordinates: the projection's eye sits 4
 *  units back along the view axis, which is tilted down by `pitch`. */
export function stackCameraHeight({ pitch }: StackOrientation): number {
	return 4 * Math.sin(pitch);
}

/** Paint farthest from the eye's height first. Any plane between the eye
 *  and a marker (or an edge segment) will then frost it. At the same
 *  height, draw the nearer marker last. */
export function stackPaintOrder<T extends { height: number; depth: number }>(orientation: StackOrientation, items: T[]): T[] {
	const eye = stackCameraHeight(orientation);
	return items.toSorted((a, b) => Math.abs(b.height - eye) - Math.abs(a.height - eye) || b.depth - a.depth);
}

export function fitStackProjection(width: number, height: number, count: number, outside: readonly StackWorldPoint[] = [], orientation = initialStackOrientation) {
	const points = [...cornersAt(stackLayerHeight(0, count)), ...cornersAt(stackLayerHeight(count - 1, count)), ...outside];
	function boundsAt(view: StackOrientation) {
		const projected = points.map(perspectiveProjection(view));
		const x = projected.map(p => p.x), y = projected.map(p => p.y);
		const left = Math.min(...x), right = Math.max(...x), top = Math.min(...y), bottom = Math.max(...y);
		const scale = Math.min(Math.max(1, width - 48) / (right - left), Math.max(1, height - 56) / (bottom - top));
		return { left, right, top, bottom, scale };
	}
	const home = boundsAt(initialStackOrientation);
	const bounds = outside.length && orientation !== initialStackOrientation ? boundsAt(orientation) : home;
	// Keep the opening framing until a rotating object would leave the viewport.
	const scale = Math.min(home.scale, bounds.scale);
	const x = width / 2 - (home.left + home.right) * scale / 2;
	const y = height / 2 - (home.top + home.bottom) * scale / 2;
	return { scale, x: Math.max(24 - bounds.left * scale, Math.min(x, width - 24 - bounds.right * scale)),
		y: Math.max(28 - bounds.top * scale, Math.min(y, height - 28 - bounds.bottom * scale)) };
}

export function stackProjection(orientation: StackOrientation, fit: Point & { scale: number }, count: number) {
	const project = perspectiveProjection(orientation);
	const world = (position: StackWorldPoint): ProjectedPoint => {
		const p = project(position);
		return { ...p, x: p.x * fit.scale + fit.x, y: p.y * fit.scale + fit.y };
	};
	return { world, point: (x: number, layer: number, z: number) => world({ x, y: stackLayerHeight(layer, count), z }),
		corners: (layer: number) => cornersAt(stackLayerHeight(layer, count)).map(world) };
}

export function stackMarkerRadius(layer: number, perspective: number): number {
	const radiusByLayer = [11, 7, 5, 4];
	return (radiusByLayer[layer] ?? 3.5) * perspective;
}
