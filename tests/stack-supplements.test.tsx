import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { StackMaterialCard, StackNodeSlide } from "../components/stack-stage.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { layerDiagramSize, LayerSupplementNodes, SupplementMarker } from "../components/stack-supplements.tsx";
import { supplementRelationships } from "../components/stack-relationship.tsx";
import { approvedSupplements, type StackRecord } from "../src/core/stacks.ts";

(globalThis as Record<string, unknown>).React = React;

test("stack slides typeset saved tensor indices alongside authored Markdown and TeX", () => {
	const summary = [
		"**Components** T⁰⁰, T⁰ⁱ, Tⁱ⁰, and Tⁱʲ. Mixed indices $T^{i}{}_{j}$.",
		"$$\nE = mc^2\n$$",
		"Use `T⁰⁰` in code. Leave note¹ and the [reference](https://example.org/T⁰⁰) intact.",
	].join("\n\n");
	const { document } = parseHTML(renderToStaticMarkup(<StackNodeSlide node={{ nodeId: "tensor", title: "Stress–energy", summary }} />));
	assert.deepEqual(Array.from(document.querySelectorAll(".katex[data-tex]"), el => el.getAttribute("data-tex")?.trim()),
		["T^{00}", "T^{0i}", "T^{i0}", "T^{ij}", "T^{i}{}_{j}", "E = mc^2"]);
	assert.ok(document.querySelector(".katex-display"));
	assert.equal(document.querySelector("strong")?.textContent, "Components");
	assert.equal(document.querySelector("code")?.textContent, "T⁰⁰");
	assert.ok(document.querySelector("section")?.textContent?.includes("note¹"));
	assert.equal(document.querySelector('[data-streamdown="link"]')?.textContent, "reference");
});

test("a historical slide shows both the proposed topic and full content before approval", () => {
	const legacy = { title: "Shear stress", summary: "Transfer of tangential momentum across a face.", parentId: "flux", parentTitle: "Momentum flux" };
	const { document } = parseHTML(renderToStaticMarkup(<ServerEventsProvider><StackMaterialCard chatId="lesson" callId="card" card={{
		question: "What is shear?", fromMaterial: false, passages: [], supplement: legacy,
	}} /></ServerEventsProvider>));
	const section = document.querySelector('section[aria-label="Supplementary material"]')!;
	assert.equal(section.querySelector("h4")?.textContent, legacy.title);
	assert.ok(section.textContent?.includes(legacy.summary));
	assert.ok(section.textContent?.includes(legacy.parentTitle));
	assert.ok(section.textContent?.includes("goes beyond"));
	assert.deepEqual([...section.querySelectorAll("button")].map(button => button.textContent), ["Approve node", "Edit", "Decline"]);
	const stack: StackRecord = { version: 1, source: "material", build: { status: "ready" }, sources: [], supplements: [{ ...legacy, id: "old-node" }] };
	assert.deepEqual(approvedSupplements(stack), [{ id: "old-node", title: legacy.title, summary: legacy.summary, relatedNodeIds: ["flux"] }]);
});

test("the learner can inspect each proposed connection before approving a supplement", () => {
	const proposal = { title: "Shear stress", summary: "Tangential transfer.", relatedNodes: [
		{ id: "tensor", title: "Tensor", explanation: "The component is $T^{yx}$." },
		{ id: "flux", title: "Momentum flux", explanation: "Momentum crosses a face." },
	] };
	const { document } = parseHTML(renderToStaticMarkup(<ServerEventsProvider><StackMaterialCard chatId="lesson" callId="card" card={{
		question: "How does shear fit?", fromMaterial: false, passages: [], supplements: [proposal],
	}} /></ServerEventsProvider>));
	assert.deepEqual([...document.querySelectorAll("details dt")].map(el => el.textContent), ["Tensor", "Momentum flux"]);
	assert.ok(document.querySelector('details dd [data-tex="T^{yx}"] .katex'));
	assert.equal(document.querySelector("details dl > div:last-child dd")?.textContent, "Momentum crosses a face.");
});

test("saved indices and inline LaTeX render inside both supplementary map markers and the slide heading", () => {
	const title = String.raw`Flux $T^{0i}$, \(p_x\), and Tⁱʲ`;
	const node = { id: "flux", title, summary: "Momentum transport.", relatedNodeIds: ["source"] };
	const size = { width: 640, height: 400 };
	const { document } = parseHTML(renderToStaticMarkup(<div>
		<SupplementMarker node={node} point={{ x: 60, y: 50, depth: 0, perspective: 1 }} width={size.width}
			color="#549e37" selected={false} dimmed={false} showLabel onSelect={() => {}} />
		<LayerSupplementNodes size={size} main={layerDiagramSize(size, true)} nodes={[node]}
			points={new Map([["source", { x: 32, y: 54 }]])} links={[]} selected={null} onSelect={() => {}} onEdge={() => {}} />
		<StackNodeSlide node={{ nodeId: node.id, title, summary: node.summary }} />
	</div>));
	const labels = [...document.querySelectorAll('button[aria-label$=", supplementary material"], h2')];
	assert.equal(labels.length, 3);
	for (const label of labels) {
		assert.deepEqual([...label.querySelectorAll("math annotation")].map(el => el.textContent),
			["T^{0i}", "p_x", "T^{ij}"]);
		assert.equal(label.querySelectorAll(".katex-html").length, 3);
		assert.equal(label.querySelector("p"), null);
		assert.equal(label.hasAttribute("title"), false);
	}
});

test("wide and narrow 2D layers connect outside nodes only to the displayed material nodes", () => {
	const node = { id: "extra", title: "Shear stress", summary: "Tangential flux.", relatedNodeIds: ["tensor", "flux", "other-layer"] };
	const points = new Map([["tensor", { x: 54, y: 30 }], ["flux", { x: 120, y: 96 }]]);
	const links = supplementRelationships([node], new Map(node.relatedNodeIds.map(id => [id, { id, title: id, summary: "", topic: "tensor", layer: 0, passages: [], parent: null }])));
	for (const size of [{ width: 800, height: 400 }, { width: 360, height: 400 }]) {
		assert.deepEqual(layerDiagramSize(size, false), size);
		const main = layerDiagramSize(size, true);
		const { document } = parseHTML(renderToStaticMarkup(<LayerSupplementNodes size={size} main={main} nodes={[node]} points={points}
			links={links} selected="extra" onSelect={() => {}} onEdge={() => {}} />));
		const lines = [...document.querySelectorAll("line[aria-hidden=true]")];
		const targets = [...document.querySelectorAll('line[role="button"]')];
		assert.deepEqual(targets.map(line => line.getAttribute("aria-label")), ["Supplementary connection between tensor and Shear stress", "Supplementary connection between flux and Shear stress"]);
		assert.ok(targets.every(line => !line.closest('[aria-hidden="true"]') && !line.hasAttribute("stroke-dasharray")));
		for (const line of lines) {
			assert.ok(line.getAttribute("stroke-dasharray"));
			assert.ok(Number(line.getAttribute("x2")) > main.width || Number(line.getAttribute("y2")) > main.height);
		}
		assert.ok(document.querySelector('button[aria-label="Shear stress, supplementary material"][aria-pressed="true"]'));
	}
});

test("a 3D supplement is a selectable scene marker at its projected position and apparent size", () => {
	const node = { id: "extra", title: "Shear stress", summary: "Tangential flux.", relatedNodeIds: ["tensor"] };
	const marker = (x: number, perspective: number) => {
		const { document } = parseHTML(renderToStaticMarkup(<SupplementMarker node={node} point={{ x, y: 55, depth: 0, perspective }}
			width={800} color="#549e37" selected dimmed={false} showLabel onSelect={() => {}} />));
		return document.querySelector<HTMLButtonElement>('button[data-supplement-node="extra"]')!;
	};
	const near = marker(520, 1.5), far = marker(180, 0.75);
	assert.equal(near.getAttribute("aria-label"), "Shear stress, supplementary material");
	assert.equal(near.getAttribute("aria-pressed"), "true");
	assert.equal(near.style.left, "520px");
	assert.equal(far.style.left, "180px");
	assert.ok(parseFloat(near.style.getPropertyValue("--marker-size")) > parseFloat(far.style.getPropertyValue("--marker-size")));
});
