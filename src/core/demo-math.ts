/** The demo opts in without storing a copy of KaTeX in each job. */
export function usesDemoMath(html: string): boolean {
	return /\bdata-tex\s*=|<meta\s+name=["']learnharness-demo-math["']/i.test(html);
}

/** Install before the demo's own scripts, preserving its doctype. */
export function withDemoMath(html: string, runtime: string): string {
	const head = /<head(?:\s[^>]*)?>/i.exec(html);
	if (head) {
		const end = head.index + head[0].length;
		const charset = /^\s*<meta\s+charset\s*=[^>]+>/i.exec(html.slice(end));
		if (charset) {
			const insertion = end + charset[0].length;
			return html.slice(0, insertion) + runtime + html.slice(insertion);
		}
		return html.slice(0, end) + runtime + html.slice(end);
	}
	const opening = /^\s*(?:<!doctype[^>]*>\s*)?(?:<html(?:\s[^>]*)?>)?/i.exec(html)?.[0] ?? "";
	return opening + "<head>" + runtime + "</head>" + html.slice(opening.length);
}
