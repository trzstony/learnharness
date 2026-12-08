import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mapRelationships, RelationshipLine } from "../components/stack-relationship.tsx";
import type { StackNode } from "../src/core/stacks.ts";

(globalThis as Record<string, unknown>).React = React;

test("a saved stack exposes each parent link as one continuous target and retains both directions on a layer", () => {
	const root: StackNode = { id: "voltage", title: "Voltage", layer: 0, parent: null, topic: "voltage", passages: [], summary: "Potential difference." };
	const peer = { ...root, id: "current", title: "Current" };
	const child = { ...root, id: "terminals", title: "Terminals", layer: 1, parent: root.id, summary: "Voltage is measured between terminals." };
	const pairs = mapRelationships([
		{ from: root.id, to: peer.id, label: "Drives", layer: 0 },
		{ from: peer.id, to: root.id, label: "Depends on", layer: 0 },
	], new Map([child, peer, root].map(node => [node.id, node])));
	assert.equal(pairs.length, 2);
	const local = pairs.find(pair => pair.kind === "layer");
	assert.deepEqual(local?.links.map(link => link.label), ["Drives", "Depends on"]);
	const parent = pairs.find(pair => pair.kind === "parent")!;
	assert.equal(parent.from, root);
	assert.equal(parent.to, child);
	const { document } = parseHTML(renderToStaticMarkup(<svg><RelationshipLine pair={parent}
		from={{ x: 0, y: 30 }} to={{ x: 50, y: 70 }} active opacity={0.8} onEdge={() => {}} /></svg>));
	assert.ok(document.querySelector('line[aria-hidden="true"][stroke-dasharray]'));
	const target = document.querySelector('line[role="button"]')!;
	assert.equal(target.getAttribute("aria-label"), "Broader topic Voltage to detail Terminals");
	assert.equal(target.getAttribute("aria-expanded"), "true");
	assert.equal(target.getAttribute("tabindex"), "0");
	assert.equal(target.hasAttribute("stroke-dasharray"), false);
});
