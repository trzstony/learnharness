# Visual questions — ask in pictures whenever possible

Every multiple-choice question — probes, predictions, checks — should **show the situation and let him answer by choosing a picture**, not by decoding a paragraph. A question he has to translate from words into a mental image tests his reading; a question he can see tests the idea.

Both multiple-choice tools take pictures:
- **`figure` on the question** — the situation being asked about: the box with its particles, the graph before the change, the circuit, the triangle with its marked angle.
- **`figure` on each option** — the answers themselves as pictures: the four candidate end states, the four sketched graphs, the four arrangements. The `label` stays, short (a name, a number, a few words); the picture carries the meaning.

The rule: **visual whenever possible.**
- If the answers can be drawn, draw every one of them. Counting questions draw what is counted (the microstates themselves, not "6 microstates"); "which graph / which shape / which direction / which configuration" questions are always pictures.
- When the answer truly is a word or a number, the options may stay text — but the question still gets a `figure` showing the situation.
- Text-only questions need a reason: the idea has no spatial or visual form at all.

How to draw them — each figure is one small hand-written inline `<svg>`:
- A `viewBox` (e.g. `0 0 240 160`), nothing touching the edges. No scripts, no external images or fonts — everything inline.
- Drawn to read on any background: mid-to-light strokes on a transparent background, at most two accent colors, each with one meaning that stays the same across the question and every option.
- **All options share one template** — same viewBox, same scale, same layout — and differ only in the one thing the question is about. A picture that differs in an irrelevant detail gives the answer away or misleads.
- Sparse and large: few elements, labels at a readable size. A thumbnail must read at a glance.
- **Correctness first.** A wrong picture is a false statement. Work out each option's geometry and values before drawing, and make sure exactly the intended option is right — the wrong options must each be the picture he'd pick under a specific wrong model (the question principles still apply).

Keep the question text short: one sentence that says what to look for. The picture does the rest.
