import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { TeachStageBar, useTeachStage } from "../components/teach-stage.tsx";
import type { SlideMessage } from "../src/core/teach-slides.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

function Stage({ messages }: { messages: SlideMessage[] }) {
	const stage = useTeachStage(messages, { hasStack: true, enabled: true, chatId: "overview", keysEnabled: false, scroller: null });
	return <TeachStageBar stage={stage} />;
}

const overviewSlide = (): SlideMessage => ({ role: "assistant", parts: [{ type: "tool-present_node", state: "output-available" }] });

test("new overview slides stay in the pager until the learner navigates, then their first question opens a new step", async () => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const messages: SlideMessage[] = [overviewSlide()];
	const render = () => act(async () => { root.render(<Stage messages={[...messages]} />); });
	const counter = () => host.querySelector('[data-testid="teach-stage-counter"]')?.textContent;
	const next = () => act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="teach-stage-next"]')!.click(); });
	try {
		await render();
		assert.equal(counter(), "1 / 1");
		messages.push(overviewSlide());
		await render();
		assert.equal(counter(), "1 / 2");
		await next();
		assert.equal(counter(), "2 / 2");
		messages.push(overviewSlide());
		await render();
		assert.equal(counter(), "2 / 3");
		await next();
		assert.equal(counter(), "3 / 3");
		messages.push({ role: "user", parts: [{ type: "text" }] });
		await render();
		assert.equal(counter(), "4 / 4");
	} finally {
		await act(async () => { root.unmount(); });
		host.remove();
	}
});
