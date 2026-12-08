import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../../../config.ts";
import { usesDemoMath, withDemoMath } from "../../core/demo-math.ts";

// Embedded WOFF2 gives tests, the sandboxed iframe, and exported files the
// same fonts, including when the desktop app is offline.
let runtime: Promise<string> | undefined;
export function demoMathRuntime(): Promise<string> {
	return runtime ??= loadRuntime().catch(error => { runtime = undefined; throw error; });
}

async function loadRuntime() {
	const dist = path.join(/* turbopackIgnore: true */ ROOT, "node_modules", "katex", "dist");
	const read = (name: string) => readFile(/* turbopackIgnore: true */ path.join(dist, name));
	const [js, styles, license] = await Promise.all([read("katex.min.js"), read("katex.min.css"), read("../LICENSE")]);
	const css = styles.toString("utf8");
	const declarations = [...css.matchAll(/url\(fonts\/([\w-]+\.woff2)\)[^;}]+/g)];
	const fonts = await Promise.all(declarations.map(async ([source, file]) => ({
		source,
		embedded: 'url("data:font/woff2;base64,' + (await read("fonts/" + file)).toString("base64") + '") format("woff2")',
	})));
	const embeddedCss = fonts.reduce((result, font) => result.replace(font.source!, font.embedded), css);
	const render = [
		"window.renderDemoMath = (element, tex, displayMode = false) => {",
		"  window.katex.render(tex, element, { displayMode, trust: false });",
		"};",
		'document.addEventListener("DOMContentLoaded", () => {',
		'  for (const element of document.querySelectorAll("[data-tex]")) {',
		'    window.renderDemoMath(element, element.dataset.tex, element.hasAttribute("data-display"));',
		"  }",
		"});",
	].join("\n");
	return "<!-- KaTeX\n" + license.toString("utf8") + "\n--><style>" + embeddedCss + "</style><script>" +
		js.toString("utf8").replace(/<\/script/gi, "<\\/script") + "\n" + render + "</script>";
}

export async function prepareDemoMath(html: string): Promise<string> {
	return usesDemoMath(html) ? withDemoMath(html, await demoMathRuntime()) : html;
}
