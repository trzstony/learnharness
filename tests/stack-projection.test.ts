import assert from "node:assert/strict";
import { test } from "node:test";
import { fitStackProjection, initialStackOrientation, layoutStackPlanes, layoutStackSupplements, splitStackConnection,
	stackLayerHeight, stackMarkerRadius, stackPaintOrder, stackProjection } from "../components/stack-projection.ts";
import type { StackNode } from "../src/core/stacks.ts";

test("the default 3D view fits all five planes and enlarges nearer markers", () => {
	const width = 360, height = 416, count = 5;
	const fit = fitStackProjection(width, height, count);
	const projection = stackProjection(initialStackOrientation, fit, count);
	for (let layer = 0; layer < count; layer++) {
		for (const point of projection.corners(layer)) {
			assert.ok(point.x >= 23 && point.x <= width - 23);
			assert.ok(point.y >= 27 && point.y <= height - 27);
		}
	}
	const depth = projection.corners(1).sort((a, b) => a.depth - b.depth);
	assert.ok(stackMarkerRadius(1, depth[0]!.perspective) > stackMarkerRadius(1, depth[3]!.perspective));
	assert.ok(stackMarkerRadius(0, 1) > stackMarkerRadius(1, 1));
	assert.ok(stackMarkerRadius(3, 1) > stackMarkerRadius(4, 1));
});

test("3D nodes stay on their planes and cluster by parent across layers", () => {
	const make = (id: string, layer: number, topic: string, parent: string | null): StackNode => ({
		id, layer, topic, parent, title: id, summary: id, passages: [],
	});
	const first = make("first", 0, "first", null), second = make("second", 0, "second", null);
	const child = make("child", 1, first.id, first.id), sibling = make("sibling", 1, first.id, first.id);
	const other = make("other", 1, second.id, second.id), grandchild = make("grandchild", 2, first.id, child.id);
	const layers = [[first, second], [child, sibling, other], [grandchild]];
	const points = layoutStackPlanes(layers, []);
	assert.deepEqual(points, layoutStackPlanes(layers, []));
	for (const layer of layers) for (const node of layer) {
		const point = points.get(node.id)!;
		assert.ok(Math.abs(point.x) <= 1.02 && Math.abs(point.z) <= 0.96);
		assert.equal(point.y, stackLayerHeight(node.layer, layers.length));
	}
	const distance = (a: StackNode, b: StackNode) => {
		const from = points.get(a.id)!, to = points.get(b.id)!;
		return Math.hypot(from.x - to.x, from.z - to.z);
	};
	assert.ok(distance(first, child) < distance(second, child));
	assert.ok(distance(child, grandchild) < distance(sibling, grandchild));
	assert.ok(distance(child, sibling) > 0.1);
});

test("a higher plane is drawn higher on screen and, seen from above, nearer the camera", () => {
	const count = 4;
	const fit = fitStackProjection(600, 500, count);
	for (const orientation of [initialStackOrientation, { yaw: 1.3, pitch: 0.2 }, { yaw: -2.4, pitch: 1.2 }]) {
		const projection = stackProjection(orientation, fit, count);
		for (let layer = 0; layer < count - 1; layer++) {
			const above = projection.point(0, layer, 0), below = projection.point(0, layer + 1, 0);
			assert.ok(above.y < below.y, "a higher layer is drawn higher on screen");
		}
	}
	// Default view: the camera is above the whole stack.
	const projection = stackProjection(initialStackOrientation, fit, count);
	const top = projection.point(0, 0, 0), bottom = projection.point(0, count - 1, 0);
	assert.ok(top.depth < bottom.depth && top.perspective > bottom.perspective);
	const corners = projection.corners(count - 1).sort((a, b) => a.depth - b.depth);
	assert.ok(corners[3]!.y < corners[0]!.y, "a plane below the camera shows its far edge above its near edge");
});

test("planes are painted farthest from the camera first", () => {
	const planes = (count: number) => Array.from({ length: count }, (_, layer) => ({ layer, height: stackLayerHeight(layer, count), depth: 0 }));
	assert.deepEqual(stackPaintOrder(initialStackOrientation, planes(4)).map(p => p.layer), [3, 2, 1, 0], "camera above the stack: bottom-up");
	// Low tilt puts the camera between the planes (eye height 4·sin 0.2 ≈ 0.79;
	// with 5 planes their heights are 1.46, 0.73, 0, −0.73, −1.46).
	const order = stackPaintOrder({ yaw: 0, pitch: 0.2 }, planes(5)).map(p => p.layer);
	assert.deepEqual(order, [4, 3, 2, 0, 1]);
	assert.ok(order.indexOf(0) < order.indexOf(1), "a plane above the camera is painted before the one nearer the camera below it");
});

test("approved supplements have distinct, stable world positions beyond the planes and near the linked topics", () => {
	const anchors = new Map([
		["flux", { x: 0.8, y: -0.73, z: 0.45 }], ["force", { x: -0.75, y: 0.73, z: -0.4 }],
	]);
	const make = (id: string, ...relatedNodeIds: string[]) => ({ id, title: id, summary: id, relatedNodeIds });
	const shear = make("shear", "flux"), torque = make("torque", "force");
	const first = layoutStackSupplements([shear], anchors).get(shear.id)!;
	const extras = [shear, torque, make("momentum", "flux", "force"), ...Array.from({ length: 8 }, (_, i) => make(`s${i}`, "flux")),
		make("archived", "missing-topic")];
	const positions = layoutStackSupplements(extras, anchors);
	assert.deepEqual(positions.get(shear.id), first, "approving another node must not move an earlier approval");
	assert.deepEqual(positions, layoutStackSupplements(extras, anchors), "reopening reproduces the same layout");
	assert.equal(new Set([...positions.values()].map(p => JSON.stringify(p))).size, extras.length);
	assert.ok(first.x > 0 && positions.get(torque.id)!.x < 0 && first.y < positions.get(torque.id)!.y);
	assert.ok(Math.abs(positions.get("momentum")!.y) < 0.6, "the height follows both linked layers");
	for (const p of positions.values()) assert.ok(Math.abs(p.x) > 1.15 || Math.abs(p.z) > 1.1);
});

test("external nodes and their connections turn in perspective and stay framed at desktop and narrow widths", () => {
	const source = { x: 0.8, y: stackLayerHeight(2, 3), z: 0.45 };
	const outside = layoutStackSupplements([{ id: "s", title: "Shear", summary: "Stress", relatedNodeIds: ["flux"] }], new Map([["flux", source]])).get("s")!;
	for (const width of [360, 830]) {
		const height = 416;
		const views = [initialStackOrientation, { yaw: initialStackOrientation.yaw + Math.PI, pitch: 0.55 }, { yaw: 1.1, pitch: 1.35 }];
		const projected = views.map(view => {
			const fit = fitStackProjection(width, height, 3, [outside], view);
			const camera = stackProjection(view, fit, 3);
			const p = camera.world(outside), material = camera.world(source);
			for (const mark of [p, ...camera.corners(0), ...camera.corners(2)]) {
				assert.ok(mark.x >= 23 && mark.x <= width - 23 && mark.y >= 27 && mark.y <= height - 27);
			}
			const segments = splitStackConnection(source, outside, 3);
			assert.deepEqual(camera.world(segments[0]![0]), material);
			assert.deepEqual(camera.world(segments.at(-1)![1]), p);
			return { offset: p.x - material.x, point: p };
		});
		assert.ok(projected[0]!.offset > 0 && projected[1]!.offset < 0, "a half-turn moves the supplement to the other side of its source");
		assert.notEqual(projected[0]!.point.perspective, projected[1]!.point.perspective);
	}
});

test("a dashed link spanning several layers is painted through the intervening planes", () => {
	const from = { x: 0.3, y: stackLayerHeight(3, 4), z: 0.4 }, to = { x: 1.95, y: 1.3, z: 0.7 };
	const segments = splitStackConnection(from, to, 4);
	assert.deepEqual(segments[0]![0], from);
	assert.deepEqual(segments.at(-1)![1], to);
	assert.equal(segments.length, 4);
	for (let i = 0; i < segments.length - 1; i++) {
		assert.deepEqual(segments[i]![1], segments[i + 1]![0]);
		assert.ok(Math.abs(segments[i]![1].y - stackLayerHeight(2 - i, 4)) < 1e-9);
	}
	const heights = segments.map(([a, b], i) => ({ id: `edge${i}`, height: (a.y + b.y) / 2, depth: 0 }));
	heights.push({ id: "plane", height: stackLayerHeight(1, 4), depth: 0 });
	const order = stackPaintOrder(initialStackOrientation, heights).map(item => item.id);
	assert.deepEqual(order, ["edge0", "edge1", "plane", "edge2", "edge3"]);
});
