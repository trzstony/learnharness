"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";

type Point = { x: number; y: number };
type Area = [number, number, number, number];
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function rectangle(a: Point, b: Point): Area {
	return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];
}
function loadArea(key: string): Area | undefined {
	try {
		const data: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
		if (Array.isArray(data) && data.length === 4 && data.every(n => typeof n === "number" && n >= 0 && n <= 1)
			&& data[2] > 0 && data[3] > 0) return data as Area;
	} catch { /* The highlighter also works for this visit when storage is disabled. */ }
}

/** Image-only pages have no text coordinates. Remember only the learner's
 * four page fractions, scoped to this citation, so the original stays intact. */
export function ScanHighlight({ paper, storageKey }: { paper: HTMLElement; storageKey: string }) {
	const [saved, setSaved] = useState(() => loadArea(storageKey));
	const [editing, edit] = useState(false);
	const [start, setStart] = useState<Point>();
	const [point, setPoint] = useState<Point>({ x: 0.5, y: 0.5 });
	const surface = useRef<HTMLDivElement>(null);
	const highlight = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (editing) surface.current?.focus({ preventScroll: true });
		else highlight.current?.scrollIntoView({ block: "center", inline: "nearest" });
	}, [editing, saved]);
	function save(area?: Area) {
		setSaved(area);
		try {
			if (area) localStorage.setItem(storageKey, JSON.stringify(area));
			else localStorage.removeItem(storageKey);
		} catch { /* Keep the in-memory mark. */ }
		setStart(undefined);
		edit(false);
	}
	function finish(a: Point, b: Point) {
		const area = rectangle(a, b);
		if (area[2] >= 0.005 && area[3] >= 0.005) save(area);
	}
	function position(e: PointerEvent<HTMLDivElement>): Point {
		const rect = e.currentTarget.getBoundingClientRect();
		return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
	}
	const area = editing && start ? rectangle(start, point) : saved;
	return <>
		<div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
			<span role="status">{editing ? "Choose two opposite corners of the passage. Use the pointer or the arrow keys and Enter."
				: saved ? "Your marked passage" : "This page has no selectable text."}</span>
			<Button size="sm" variant="outline" onClick={() => { setStart(undefined); edit(!editing); }}>
				{editing ? "Cancel" : saved ? "Change highlight" : "Mark passage"}
			</Button>
			{saved && !editing && <Button size="sm" variant="ghost" onClick={() => save()}>Clear highlight</Button>}
		</div>
		{createPortal(<>
			{area && <div ref={highlight} data-material-area="" aria-label="Marked passage" className="pointer-events-none absolute bg-amber-300/35 outline outline-amber-600"
				style={{ left: area[0] * 100 + "%", top: area[1] * 100 + "%", width: area[2] * 100 + "%", height: area[3] * 100 + "%" }} />}
			{editing && <div ref={surface} role="group" aria-label="Choose passage corners" tabIndex={0} className="absolute inset-0 cursor-crosshair touch-none"
				onPointerDown={e => {
					if (e.button !== 0) return;
					const p = position(e);
					e.currentTarget.setPointerCapture(e.pointerId);
					setPoint(p);
					if (!start) setStart(p);
				}}
				onPointerMove={e => setPoint(position(e))}
				onPointerUp={e => { if (e.button === 0 && start) finish(start, position(e)); }}
				onKeyDown={e => {
					const step = e.shiftKey ? 0.05 : 0.01;
					switch (e.key) {
						case "ArrowLeft": setPoint({ ...point, x: clamp(point.x - step) }); break;
						case "ArrowRight": setPoint({ ...point, x: clamp(point.x + step) }); break;
						case "ArrowUp": setPoint({ ...point, y: clamp(point.y - step) }); break;
						case "ArrowDown": setPoint({ ...point, y: clamp(point.y + step) }); break;
						case "Enter": if (start) finish(start, point); else setStart(point); break;
						case "Escape": edit(false); setStart(undefined); break;
						default: return;
					}
					e.preventDefault();
					e.stopPropagation();
				}}>
				<span className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-amber-800 bg-amber-200"
					style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }} />
			</div>}
		</>, paper)}
	</>;
}
