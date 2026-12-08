"use client";

import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer as PdfTextLayer } from "pdfjs-dist";
import { Button } from "@/components/ui/button";
import { matchMaterialParagraphs, materialSelection, pdfParagraphs, searchMaterialParagraphs, type MaterialMatch, type MaterialReaderView } from "@/src/core";
import { MaterialReaderNavigation } from "./material-reader-navigation";
import { ScanHighlight } from "./material-reader-scan";

type PdfView = Extract<MaterialReaderView, { format: "pdf" }>;
// Only library files live here. The session-owned PDF uses the authenticated chat route.
const assets = "/pdf-reader-assets/";
const maxCanvasPixels = 8_000_000;
type PageText = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
type TextRun = Extract<PageText["items"][number], { str: string }>;
type Viewport = ReturnType<PDFPageProxy["getViewport"]>;
type Bounds = [number, number, number, number];
interface PaintedPage {
	number: number;
	paragraphs: ReturnType<typeof pdfParagraphs>;
	divs: HTMLElement[];
	runs: TextRun[];
	styles: PageText["styles"];
	viewport: Viewport;
	paper: HTMLElement;
}

/** Locate visible math in the strip to the left of its printed number. Scanned
 * text layers can omit the numerator, denominator, or whole left side. Read
 * the existing canvas once and retain only the four original page coordinates. */
function equationInk(canvas: HTMLCanvasElement, viewport: Viewport, band: Bounds, label: TextRun): Bounds {
	const [left, bottom, , top] = band;
	const right = label.transform[4]! - label.height * 0.6, baseline = label.transform[5]!;
	if (right <= left) return band;
	const a = viewport.convertToViewportPoint(left, top), b = viewport.convertToViewportPoint(right, bottom);
	const sx = canvas.width / viewport.width, sy = canvas.height / viewport.height;
	const x0 = Math.max(0, Math.floor(Math.min(a[0]!, b[0]!) * sx)), y0 = Math.max(0, Math.floor(Math.min(a[1]!, b[1]!) * sy));
	const w = Math.min(canvas.width, Math.ceil(Math.max(a[0]!, b[0]!) * sx)) - x0;
	const h = Math.min(canvas.height, Math.ceil(Math.max(a[1]!, b[1]!) * sy)) - y0;
	if (w < 2 || h < 2) return band;
	let pixels: Uint8ClampedArray | undefined;
	try { pixels = canvas.getContext("2d")?.getImageData(x0, y0, w, h).data; }
	catch { return band; }
	if (!pixels) return band;
	const [xx, xy, yx, yy] = viewport.transform;
	const rotated = !!xy, cols = rotated ? h : w, rows = rotated ? w : h;
	const dx = (right - left) / cols, dy = (top - bottom) / rows;
	const ink = (x: number, y: number) => {
		const u = (xx || xy)! > 0 ? x : cols - x - 1, v = (yy || yx)! < 0 ? y : rows - y - 1;
		const i = 4 * (rotated ? u * w + v : v * w + u);
		return pixels[i + 3]! > 128 && pixels[i]! + pixels[i + 1]! + pixels[i + 2]! < 440;
	};
	// Establish horizontal extent at the label's baseline so prose just above a
	// display cannot be mistaken for math. Ignore a box border at the column edge.
	const firstRow = Math.max(0, Math.floor((top - baseline - label.height * 0.55) / dy));
	const lastRow = Math.min(rows - 1, Math.ceil((top - baseline + label.height * 0.1) / dy));
	let first = cols, last = -1;
	for (let x = Math.ceil(label.height * 0.4 / dx); x < cols; x++) {
		for (let y = firstRow; y <= lastRow; y++) if (ink(x, y)) { first = Math.min(first, x); last = x; break; }
	}
	if (last < first) return band;
	const pad = Math.ceil(label.height * 0.6 / dx);
	const start = Math.max(0, first - pad), end = Math.min(cols - 1, last + pad);
	let minX = cols, maxX = -1, minY = rows, maxY = -1;
	for (let y = 0; y < rows; y++) {
		let lineStart = cols, lineEnd = -1, count = 0;
		for (let x = start; x <= end; x++) if (ink(x, y)) { lineStart = Math.min(lineStart, x); lineEnd = x; count++; }
		if (!count || count > (end - start + 1) * 0.9) continue;
		minX = Math.min(minX, lineStart); maxX = Math.max(maxX, lineEnd);
		minY = Math.min(minY, y); maxY = y;
	}
	return maxY < minY ? band : [left + minX * dx - 1, top - (maxY + 1) * dy - 1, left + (maxX + 1) * dx + 1, top - minY * dy + 1];
}

function markBox(host: HTMLElement, left: number, top: number, right: number, bottom: number) {
	const box = document.createElement("div");
	box.className = "pointer-events-none absolute";
	box.style.left = left + "px";
	box.style.top = top + "px";
	box.style.width = Math.max(1, right - left) + "px";
	box.style.height = Math.max(1, bottom - top) + "px";
	box.dataset.materialOverlay = "";
	host.append(box);
	return box;
}

// Some PDFs expose text runs without corresponding DOM spans. Use their
// original font axes and baseline on the rendered page as the highlight.
function markRun(run: TextRun, page: PaintedPage, host: HTMLElement) {
	const [a, b, c, d, x, y] = run.transform as [number, number, number, number, number, number];
	const vertical = !!page.styles[run.fontName]?.vertical;
	const angle = Math.atan2(b, a) + (vertical ? Math.PI / 2 : 0);
	const h = Math.hypot(c, d) || run.height;
	const w = vertical ? run.height : run.width;
	const ascent = page.styles[run.fontName]?.ascent ?? 0.8;
	const corners = [0, w].flatMap(along => [ascent - 1, ascent].map(up => page.viewport.convertToViewportPoint(
		x + along * Math.cos(angle) - up * h * Math.sin(angle), y + along * Math.sin(angle) + up * h * Math.cos(angle))));
	const xs = corners.map(p => p[0]!), ys = corners.map(p => p[1]!);
	return markBox(host, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
}

export function PdfMaterial({ view, cue, url, passageId, sourceId, onPage }: {
	view: PdfView; cue: string; url: string; passageId: string; sourceId: string; onPage: (page: number) => void;
}) {
	const [doc, setDoc] = useState<PDFDocumentProxy>();
	const [range, setRange] = useState<{ page: number; matches: Map<number, MaterialMatch> }>();
	const citationPage = range?.page ?? view.page;
	const [browsedPage, setBrowsedPage] = useState<number>();
	const number = browsedPage ?? citationPage;
	const [choice, setChoice] = useState(0);
	const [query, setQuery] = useState("");
	const [painted, setPainted] = useState<PaintedPage>();
	const [zoom, setZoom] = useState(1);
	const [width, setWidth] = useState(0);
	const [attempt, setAttempt] = useState(0);
	const [error, setError] = useState("");
	const scroller = useRef<HTMLDivElement>(null);
	const frame = useRef<HTMLDivElement>(null);
	useEffect(() => { onPage(number); }, [number, onPage]);

	useEffect(() => {
		const element = scroller.current!;
		const measure = () => setWidth(Math.max(1, element.clientWidth - 24));
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		measure();
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		let active = true;
		let task: PDFDocumentLoadingTask | undefined;
		setDoc(undefined);
		setError("");
		setPainted(undefined);
		void (async () => {
			const pdf = await import("pdfjs-dist");
			if (!active) return;
			pdf.GlobalWorkerOptions.workerSrc = assets + "build/pdf.worker.min.mjs?v=" + encodeURIComponent(pdf.version);
			task = pdf.getDocument({ url, cMapUrl: assets + "cmaps/", cMapPacked: true, iccUrl: assets + "iccs/",
				standardFontDataUrl: assets + "standard_fonts/", wasmUrl: assets + "wasm/",
				disableAutoFetch: true, disableStream: true, rangeChunkSize: 131072, verbosity: 0 });
			const opened = await task.promise;
			if (active) setDoc(opened);
		})().catch(() => { if (active) setError("Could not open the saved PDF."); });
		return () => { active = false; void task?.destroy().catch(() => {}); };
	}, [url, attempt]);


	// Compare the whole cited range so a quote split across pages, or a
	// closer match on a later page, opens at its original location.
	useEffect(() => {
		if (!doc || !view.lastPage || view.lastPage <= view.page || view.paragraph) return;
		let active = true;
		void (async () => {
			const blocks: (ReturnType<typeof pdfParagraphs>[number] & { page: number })[] = [], locations: { page: number; index: number }[] = [];
			for (let n = view.page; active && n <= Math.min(view.lastPage!, doc.numPages); n++) {
				const page = await doc.getPage(n);
				const paragraphs = pdfParagraphs((await page.getTextContent()).items);
				if (n !== view.page) page.cleanup();
				if (!active) return;
				paragraphs.forEach((block, index) => { blocks.push({ ...block, page: n }); locations.push({ page: n, index }); });
			}
			const match = matchMaterialParagraphs(blocks, view.passageText, view.quote, cue);
			const matches = new Map<number, MaterialMatch>();
			for (const index of match.indices) {
				const { page, index: local } = locations[index]!;
				const group = matches.get(page);
				if (group) group.indices.push(local);
				else matches.set(page, { precision: match.precision, indices: [local] });
			}
			if (match.groups) for (const [page, local] of matches) {
				local.groups = match.groups.map(group => group.filter(i => locations[i]!.page === page).map(i => locations[i]!.index)).filter(group => group.length);
			}
			if (active) setRange({ page: matches.keys().next().value ?? view.page, matches });
		})().catch(() => { /* The saved starting page and manual navigation remain available. */ });
		return () => { active = false; };
	}, [doc, view, cue]);

	useEffect(() => {
		const host = frame.current;
		const scroll = scroller.current;
		if (!doc || !host || !scroll || !width) return;
		let active = true;
		let paint: RenderTask | undefined;
		let paintedPage: PDFPageProxy | undefined;
		let layer: PdfTextLayer | undefined;
		const canvas = document.createElement("canvas");
		canvas.setAttribute("aria-hidden", "true");
		const text = document.createElement("div");
		text.className = "material-pdf-text";
		host.replaceChildren(canvas, text);
		setError("");
		setPainted(undefined);
		void (async () => {
			const [page, pdf] = await Promise.all([doc.getPage(number), import("pdfjs-dist")]);
			if (!active) return;
			paintedPage = page;
			const unit = page.getViewport({ scale: 1 });
			const viewport = page.getViewport({ scale: width * zoom / unit.width });
			host.style.width = viewport.width + "px";
			host.style.height = viewport.height + "px";
			host.style.setProperty("--total-scale-factor", String(viewport.scale * page.userUnit));
			const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)));
			canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
			canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
			paint = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
			const [, content] = await Promise.all([paint.promise, page.getTextContent()]);
			if (!active) return;
			try {
				layer = new pdf.TextLayer({ textContentSource: content, viewport, container: text });
				await layer.render();
			} catch {
				if (!active) return;
				// The canvas and the original run geometry still work.
				text.replaceChildren();
			}
			if (!active) return;
			const runs = content.items.filter((item): item is TextRun => "str" in item);
			const paragraphs = pdfParagraphs(content.items);
			const divs = layer?.textDivs ?? [];
			paragraphs.forEach((paragraph, index) => {
				for (const run of paragraph.items) {
					const span = divs[run];
					if (span?.isConnected) span.dataset.materialDemoBlock = String(index + 1);
				}
			});
			for (const p of paragraphs) if (p.equationBounds) p.equationBounds = equationInk(canvas, viewport, p.equationBounds, runs[p.items.at(-1)!]!);
			setPainted({ number, paragraphs, divs, runs, styles: content.styles, viewport, paper: host.parentElement! });
		})().catch(() => { if (active) setError("Could not display this PDF page."); });
		return () => {
			active = false;
			paint?.cancel();
			layer?.cancel();
			paintedPage?.cleanup();
			host.replaceChildren();
			canvas.width = canvas.height = 0;
		};
	}, [doc, number, zoom, width]);

	const match = useMemo((): MaterialMatch => {
		if (!painted || painted.number !== number) return { indices: [], precision: "location" };
		const blocks = painted.paragraphs;
		if (query) return searchMaterialParagraphs(blocks.map(p => p.text), query);
		if (range) return range.matches.get(number) ?? { indices: [], precision: "location" };
		if (number < view.page || number > (view.lastPage ?? view.page)) return { indices: [], precision: "location" };
		return matchMaterialParagraphs(blocks, view.passageText, view.quote, cue, number === view.page && view.paragraph ? view.paragraph - 1 : undefined, view.related);
	}, [painted, number, view, cue, query, range]);
	const selection = useMemo(() => materialSelection(match, choice), [match, choice]);
	useEffect(() => {
		const host = frame.current, scroll = scroller.current;
		if (!painted || painted.number !== number || !host || !scroll) return;
		const marks: HTMLElement[] = [];
		let active: HTMLElement | undefined;
		for (const index of selection.indices) {
			const paragraph = painted.paragraphs[index]!;
			const bounds = paragraph.equationBounds;
			if (bounds) {
				const [x1, y1] = painted.viewport.convertToViewportPoint(bounds[0], bounds[1]);
				const [x2, y2] = painted.viewport.convertToViewportPoint(bounds[2], bounds[3]);
				const box = markBox(host, Math.min(x1!, x2!), Math.min(y1!, y2!), Math.max(x1!, x2!), Math.max(y1!, y2!));
				box.dataset.materialHighlight = "";
				box.dataset.materialEquation = "";
				marks.push(box);
			}
			for (const run of paragraph.items) {
				const span = painted.divs[run];
				const item = painted.runs[run]!;
				const mark = span?.isConnected ? span : markRun(item, painted, host);
				const [, , , , x, y] = item.transform;
				// The equation number is a locator. Leave it legible next to the highlighted math.
				if (bounds && (run === paragraph.items.at(-1) || (x! >= bounds[0] && x! <= bounds[2] && y! >= bounds[1] && y! <= bounds[3]))) mark.dataset.materialCovered = "";
				mark.dataset.materialHighlight = "";
				if (index === selection.focus && !active) { active = mark; mark.dataset.materialActive = ""; }
				marks.push(mark);
			}
		}
		if (marks.length) (active ?? marks[0]!).scrollIntoView({ block: "center", inline: "nearest" });
		else scroll.scrollTo(0, 0);
		return () => { for (const mark of marks) {
			if (mark.hasAttribute("data-material-overlay")) mark.remove();
			else { delete mark.dataset.materialHighlight; delete mark.dataset.materialCovered; delete mark.dataset.materialActive; }
		} };
	}, [painted, number, selection]);
	const navigate = (page?: number) => { setBrowsedPage(page); setChoice(0); };
	const search = (value: string) => { setQuery(value); setChoice(0); };

	return <>
		<div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b px-3 py-1 text-sm">
			<Button size="icon-sm" variant="ghost" aria-label="Previous PDF page" disabled={!doc || number <= 1} onClick={() => navigate(number - 1)}><ChevronLeftIcon /></Button>
			<span className="tabular-nums">Page {number}{doc && ` / ${doc.numPages}`}</span>
			<Button size="icon-sm" variant="ghost" aria-label="Next PDF page" disabled={!doc || number >= doc.numPages} onClick={() => navigate(number + 1)}><ChevronRightIcon /></Button>
			{number !== citationPage && <Button size="sm" variant="ghost" onClick={() => navigate()}>Back to citation</Button>}
			<div className="ml-auto flex items-center gap-1">
				<Button size="icon-sm" variant="ghost" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(z => z - 0.25)}><MinusIcon /></Button>
				<Button size="sm" variant="ghost" aria-label="Fit PDF to width" title="Fit to width" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</Button>
				<Button size="icon-sm" variant="ghost" aria-label="Zoom in" disabled={zoom >= 3} onClick={() => setZoom(z => z + 0.25)}><PlusIcon /></Button>
			</div>
		</div>
		{error ? <div role="alert" className="px-4 py-2 text-sm">{error} <Button size="sm" variant="outline" onClick={() => setAttempt(a => a + 1)}>Retry</Button></div>
			: painted?.number === number ? painted.paragraphs.length
				? <MaterialReaderNavigation precision={match.precision} index={selection.index} count={selection.count} choose={setChoice}
					query={query} search={search} scope="page" together={!!match.groups} />
				: <ScanHighlight key={number} paper={painted.paper} storageKey={"lh:source-area:" + JSON.stringify([url, passageId, number, cue.split("\n", 1)[0]?.slice(0, 300)])} />
				: <p role="status" className="px-4 py-1 text-xs text-muted-foreground">{doc ? "Opening page…" : "Opening PDF…"}</p>}
		<div ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted p-3 [scrollbar-gutter:stable]">
			<div className="relative mx-auto w-fit">
				<div ref={frame} role="group" aria-label={`Original PDF page ${number}`} data-material-selection-source={sourceId}
					data-material-demo-page={number} className="material-pdf-page relative bg-white shadow-sm" />
			</div>
		</div>
	</>;
}
