# Teaching stacks: every teaching session learns over a 3D knowledge stack

**Status:** approved direction (owner, 2026-12-04). **Supersedes `docs/course-map-plan.md`.** Read this whole file before changing code. Follow `AGENTS.md` for implementation decisions and when to consult the owner.

## 1. What changes, in one paragraph

There are no courses and no practice. There is **one kind of session: teaching.** Every teaching session builds its own **stack** — a layered, self-contained map of the subject (topics on top, each lower layer the detail of the one above) — and teaches over it in **Active** or **Passive** mode. The stack comes from the learner's own material when he attaches some (lecture notes, slides, a textbook); otherwise the agent clarifies what he wants to understand, finds the best-suited material online, **shows him the sources for approval**, and builds the **minimal self-contained framework** that answers his question *and* gives him a way of seeing the subject. The stack replaces the 2D plan tree: the Plan button opens the 3D stack in every new teaching session.

## 2. Decisions (owner, 2026-12-04)

| Topic | Decision |
|---|---|
| Courses | **Removed.** No Courses screen, no course entity, no cross-session library. |
| Practice | **Removed entirely** (sessions, tools, prompts, UI, node picker). See §8 for scope. |
| Session kinds | **Teaching only.** |
| Modes | **Active and Passive both kept**, chosen in the new-session box. |
| Stack ownership | **Per session.** Each session builds its own stack and keeps its own lit nodes; deleted with the session. |
| Stack source: learner material | Attached files (PDF, Markdown, text) → full stack of that material. |
| Stack source: no material | Clarify intention → research online → **propose 1–3 sources with one line each on why → learner approves or asks for others** → build the minimal framework stack from the approved sources. |
| Probing | **Kept**, before teaching; probe questions tagged with stack nodes light them by the same rule. |
| Planning (`plan_init`, 2D plan) | **Gone for new sessions.** The stack is the plan. Old sessions keep their 2D plan popup, read-only. |
| Unchanged from the course plan | 2–5 layers chosen by the material; links only within a layer; self-containment check; passages as grounding; lighting computed by the app, all predictions right; active mode lights every node whose passages were used; off-material answers marked, untested, nothing lit; Cheap slot for section outlines, Strong for merge/links/check. |

## 3. What exists now (read before changing)

### 3.1 The course implementation — reuse its core, remove its shell

An implementation of the earlier course plan is in the working tree (uncommitted). Reuse:

| Keep (rename course → stack) | File |
|---|---|
| Map types: layers, nodes, links, passages, locators, audit flags, progress | `src/core/courses.ts` |
| Quiz binding (`nodeIds`, `testGroup`), test history, grading, **lighting** (`awardCourseProgress`) | `src/core/course-session.ts` |
| Build pipeline (ingest incl. `convertPdf`, passages, outline, links, check) | `src/agent/subagents/course-build.ts` |
| Session tools and mode instructions (`course_map`, `course_passages`, present node, material answer) | `src/agent/tools/course.ts` |
| Store (map/passages/progress files) | `src/store/courses.ts` |
| 3D/2D map view and popup | `components/course-map.tsx` |
| Stage slide for a presented node, material-answer card | `components/course-stage.tsx` |
| Phase/slide changes for course sessions | `src/core/phases.ts`, `src/core/teach-slides.ts`, `components/chat.tsx`, `components/teach-stage.tsx` |
| Tests | `tests/course-map.test.ts`, `tests/fixtures/course-map-material.md` |

Remove: `components/courses-screen.tsx`, `app/api/courses/**`, `src/server/courses.ts`, the **Courses** entry in `components/sidebar.tsx`, the `Course` entity (`materials`, `revision`, `publishedRevision`, `buildStatus` on a course), and `ChatRecord.course` as a link to a course.

**Renames** (types, files, tools, UI text): `Course*` → `Stack*` (e.g. `CourseMap` → `StackMap`, `CourseNode` → `StackNode`); files `courses.ts` → `stacks.ts`, `course-session.ts` → `stack-session.ts`, `course-build.ts` → `stack-build.ts`, `course.ts` (tools) → `stack.ts`, `course-map.tsx` → `stack-map.tsx`, `course-stage.tsx` → `stack-stage.tsx`; tools `course_map` → `stack_map`, `course_passages` → `stack_passages` (keep `present_node`, `material_answer`); model role `courseBuilder` → `stackBuilder`; user-facing word **"Stack"** (the Plan button's hint becomes "Open the stack").

### 3.2 Built earlier, still in force

- **Teaching stage** (black, one slide per step, dock tucked until the learner scrolls down at a slide's end): `src/core/teach-slides.ts`, `components/teach-stage.tsx`, `components/chat.tsx` (`useTeachStage`, `DockOverlay` `stageTucked`), `app/globals.css` (`[data-teach-stage]`).
- **Picture questions** (`figure` on quiz question and options): `src/core/question-core.ts`, `components/question-dock.tsx`, `components/answered-card.tsx`, doctrine `src/agent/prompts/shared/22-visual-questions.md`.
- **Interactive lesson visuals** use `demo` and its [teaching prompt](../src/agent/prompts/teacher/50-demos.md). Saved videos remain playable.
- **Writing rules:** `src/agent/prompts/shared/40-formatting.md` ("Define at first sight").

### 3.3 Seams for the new parts

| Need | Seam |
|---|---|
| Attaching files at session start | `components/new-session.tsx`, `components/attach-files-button.tsx` (attachments carry local paths); creation `app/api/chats/route.ts` → `createChat`. |
| Web research and fetching | Research job: `src/agent/subagents/researcher.ts` (has `web_search`, `web_fetch`, `web_fetch_pdf`); tools in `src/agent/tools/web.ts` (keyless `web_fetch` works without a search key; `web_search` needs a search key in Settings → Providers → Search). |
| Background jobs, delivery, waking the teacher | `src/agent/subagents/runner.ts`, `src/server/jobs.ts` (results are delivered when no question is pending; the teacher wakes on delivery). |
| Agent composition, tool registries | `src/agent/teacher-agent.ts`, `src/agent/tools.ts` (`createProberTools`, `createTeacherTools`; `plan_init` registration and `nodeIdProblem`). |
| Prompts | `src/agent/prompts/` (README explains composition). |

## 4. Session flow

1. **New session box:** the opening message, optional attachments, and an **Active / Passive** switch (default Passive). No other kind of session can be created.
2. **Probe** (unchanged prober). Additionally, when **no material is attached**, the prober must leave with a clear **learning intention**: the question he wants answered and what he wants to be able to see or do afterwards. It asks for it directly (`ask_user_question`) if the opening message doesn't state it. `probe_done` carries the intention (add an `intention` field).
3. **Stack source:**
   - **With material:** the stack build starts **at session creation**, in parallel with probing (it needs nothing from the probe).
   - **Without material:** after `probe_done`, a **source scout** job (§5.2) researches and returns 1–3 candidate sources. The teacher presents them with a new `propose_sources` question (§6): each source as an option with title, link, kind (book chapter, lecture notes, article, video transcript…) and one line on why it fits; plus "Find other sources" with a free-text hint. Approve → the stack build starts on the approved sources. "Find others" → the scout runs again with the hint.
4. **Waiting for the stack:** while it builds, the teacher says what's happening in one line and waits; the build job's card shows progress. Delivery of the finished build wakes the teacher (existing job delivery).
5. **Teach** over the stack in the chosen mode (§7), on the black stage. The plan→teach seam is the first `present_node` or stack-tagged question.
6. **Plan button** (top bar and stage bar) opens the session's 3D stack with lit/unlit nodes.

## 5. Building a stack

Storage per session under `data/stacks/<chatId>/` — `stack.json` (`{ version, source: "material" | "framework", intention?, sources: [{ id, title, url?, path?, kind, why? }], build: { status, stage?, error? } }`), `passages.jsonl`, `map.json`, `progress.json`. Removed when the session is deleted. Limits as in the course plan (200 MB / 1,500 pages total; layer 0 has 3–9 nodes; ≤ 12 children per node; ≤ 400 nodes; exceeding fails with a message).

### 5.1 From the learner's material (`source: "material"`)

The existing pipeline, unchanged in rules: ingest → passages (300–800 words, locator = page range or heading path) → section outlines (Cheap) → merge into 2–5 layers (Strong) → links per layer, the link writer seeing **only that layer** (Strong) → self-containment check, ≤ 2 rewrite rounds, leftovers to flags (Strong) → coverage (orphan passages to flags). **Comprehensive:** the stack covers the whole material.

### 5.2 From the web (`source: "framework"`)

1. **Source scout** (research job, new mode): given the intention and the probe's picture of the learner, search for the best-suited material — prefer authoritative, structured, freely readable sources (lecture notes, open textbooks, review articles, course pages, transcripts) at the learner's level. Returns 1–3 candidates `{ title, url, kind, why }`. It must check each URL is readable (`web_fetch` / `web_fetch_pdf`); unreadable candidates are dropped, never proposed.
2. **Fetch** the approved sources: HTML via `web_fetch` (Markdown), PDFs via the PDF path, into passages with locators (URL + heading path, or URL + page range). Sources are snapshotted into the stack folder; the stack never re-fetches.
3. **Build the framework**, same pipeline and the same self-containment rules, but **minimal and goal-directed**:
   - **Layer 0 is the framework**: the few organizing ideas that give a way to *view* the subject, enough to place this question and its neighbours, not only to answer it.
   - Lower layers contain **only what the intention needs**: every node below layer 0 must be on a path that answers the intention or that a layer-0 idea needs to be understood. Nodes that are merely "in the source" are left out.
   - The merge step records, per node, `why` it is in the stack (which part of the intention or which framework idea it serves); the check step rejects nodes with no reason.
   - The intention is stored on the stack and shown at the top of the stack view.

## 6. Tools (teaching sessions)

- `stack_map()`, `stack_passages({ nodeIds?, query? })`, `present_node({ nodeId })`, `material_answer({ question, claim, passageIds, quotes? })` — as in the course implementation, renamed.
- `propose_sources({ candidates })` — new question type (prober/teacher, framework stacks only): renders the candidates as options with links and reasons, plus "Find other sources" with a text field; the answer is the approved candidate ids or a hint. Not graded. On the stage it behaves like other questions (tucked until the learner scrolls down).
- `quiz` for teacher **and prober**: `nodeId` / `nodeIds` / `testGroup` validated against the session's stack; lighting by the app (all questions in the group right).
- **Removed from teaching sessions:** `plan_init`.

## 7. Modes

Exactly the active and passive doctrines of the course implementation (`courseInstructions` in `src/agent/tools/course.ts`), with "material" meaning the stack's passages from either source:

- **Active:** present every layer-0 node, one `present_node` slide each, then wait; per learner question: find passages, answer only from them with `material_answer`, then predictions from those passages only in one test group; when the question needs related outside context, show the proposed topic, complete content, and connected material nodes for review. The learner can edit, approve, or decline each proposal. Each approved node occupies a position in 3D space beyond the source planes, near the topics it connects to. The node and its dashed links rotate and zoom with the stack. Each 2D layer also shows its connected supplements. Only directly supported answers receive book predictions.
- **Passive:** breadth-first over the stack, skipping lit nodes; per node `present_node` then predictions; a miss → re-explain from the node's passages, retest; `present_node` refused for a node deeper than the shallowest layer that still has unlit nodes.

For framework stacks, the teacher closes with the layer-0 framework: once the intention's nodes are lit, it restates how the framework places the question and its neighbours (one slide, no new material).

## 8. Removing practice

Delete practice end to end: the `practice` session kind and its agent (`practice` prompts in `src/agent/prompts/practice/`, `src/agent/tools/practice.ts`, practice composition in `src/agent/teacher-agent.ts`), the `problem`/`conclude` tools, practice UI (practice composer/dock, problem dock and submitted cards, the Practice tag, practice entry points in `components/home.tsx`, `components/minimal-home.tsx`, `components/new-session.tsx`), the graph node picker used only by practice, and practice-only tests and docs.

**Stop and ask the owner before deleting these**, which other features depend on:
- The **plugin problem contract** (`docs/plugin-problem-contract.md`, `src/agent/plugin-problem-tools.ts`, plugin problem docks) is public plugin API v1, and the core **Coding questions** plugin uses it for coding practice (its teaching questions use the separate question contract and must keep working).
- The **knowledge graph screen** (`components/graph-view.tsx`, home) and graph extraction: practice was one of its consumers; the owner earlier chose to keep it hidden but usable for notes import.
- Existing practice sessions on disk: decide whether they are hidden, shown read-only, or deleted.

## 9. Stages and "done when"

1. **Rename and reshape.** Course → stack per §3.1; stack per session in `data/stacks/<chatId>/`; Courses screen, routes and sidebar entry removed; new-session box has Active/Passive and builds a material stack from attachments. Done when: a session with an attached fixture builds its stack at creation, the Plan button opens it, and the existing course tests pass under the new names.
2. **No planning.** `plan_init` gone from new sessions; probe → (wait for stack) → teach; old sessions still open their 2D plan. Done when: a scripted session probes, waits for the stack delivery, and starts teaching with `present_node`; an old fixture session still shows its plan popup.
3. **Framework stacks.** `intention` on `probe_done`; source scout job; `propose_sources` question; fetch + snapshot; minimal framework build with per-node `why`. Done when: with scripted model and stubbed web tools, an unattached session asks the intention, proposes 2 sources, rebuilds the proposal on "find others", builds a framework stack from the approved one, and every non-root node has a `why`.
4. **Practice removal** (after the owner's answers in §8). Done when: no practice entry point exists, practice code and prompts are gone, remaining plugins and the question contract still pass their tests.

Each stage: typecheck, lint and the existing test suite pass (network-dependent suites excepted). Tests never call paid providers or the live web.

## 10. Not in this change

Reusing a stack across sessions; editing a stack by hand; video/audio ingestion (transcripts are fine); unlighting or spaced review.
