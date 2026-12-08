# Course maps: layered knowledge, active and passive learning

> **Superseded (2026-12-04) by `docs/teaching-stack-plan.md`.** Courses and practice are gone; every teaching session builds its own stack. Do not implement from this file.

**Status:** design for approval, not yet implemented. Decisions below are the owner's answers of 2026-12-04.

## Goal

Given a structured material — lecture notes, slides, a book, a lecture series' transcripts — the app restructures it into a **stack of layers**: topics on top, each lower layer the detail of the one above. The learner sees the global picture first and then descends. Two ways to learn from the stack:

- **Active (self-asking):** the teacher presents only the top-layer nodes, one per slide, then waits. The learner asks; the answer is built from the material, the passages used are shown grouped, and prediction questions built only from those passages decide which nodes light.
- **Passive (being asked):** the teacher leads with prediction questions, strictly top-down; the learner only answers.

## Decisions (owner, 2026-12-04)

| Question | Decision |
|---|---|
| What the course map replaces | **Both** the knowledge-graph screen and the session Plan map. The proposition graph keeps being extracted as hidden background data (practice still reads it). |
| Probing and planning | **Probe, skip planning.** Probe questions can light nodes like any other test; the course map is the plan. |
| Depth | **The material decides, 2–5 layers.** |
| Active-mode question the material can't answer | **Answer, mark it "not from your material", no test, nothing lit.** |
| Scope | **One map per course**; a course can hold several materials; progress is per course. |
| Pass rule | **All predictions right.** A miss means re-explain and retest. |
| What lights in active mode | **Every node whose passages were used and tested**, in whatever layer. |
| Start flow | **A Courses screen**: create a course, add files, wait for the map, start a session choosing Active or Passive. |

## 1. Data model and storage

New store `src/store/courses.ts` behind a `CourseStore` port, under `data/courses/<courseId>/`:

- `course.json` — `{ id, title, materials: [{ id, path, kind, addedAt }], buildStatus, createdAt }`.
- `passages.jsonl` — the materials cut into **passages**: `{ id, materialId, text, locator }`. The locator is a page range for PDFs, a heading path for Markdown/text. Passages are the unit of grounding: everything the agents say about the material points at passage ids.
- `map.json` — the stack:
  - `layers: [{ index, name, story }]`, 2–5 entries. `story` is a short paragraph describing the layer using only its own nodes.
  - `nodes: [{ id, layer, parent, title, summary, topic, passages: [passageId] }]`. Exactly one parent for every node below layer 0. `topic` is the layer-0 ancestor (for colour).
  - `links: [{ from, to, label, layer }]`. **Within one layer only.**
- `progress.json` — `{ lit: { [nodeId]: { at, chatId, evidence: [toolCallId] } } }`. Append-only by behaviour (a lit node never unlights in v1).

Format-versioned like the other stores; deleted with its course.

## 2. Building a map

A background job (`course-build`, using the existing job runner and worker-request admission), on the Strong slot:

1. **Ingest.** PDF via the existing `convertPdf`; Markdown/text as-is. Supported: PDF, Markdown, plain text (the notes-import list). Slides as PDF. No video/audio in v1 — a lecture series comes in as notes, slides or transcripts.
2. **Cut into passages** of roughly 300–800 words, never across a heading/page boundary unless tiny.
3. **Outline (cartographer).** For a large material, map-reduce: per-section local outlines, then one merge into the global hierarchy. Output: layers, nodes with parent and summary, and each node's passage ids. Depth 2–5, chosen by the material.
4. **Links, one layer at a time.** For layer *k*, the link writer sees **only layer *k*'s node titles and summaries** — no other layer exists for it. That makes the self-containment rule structural rather than hoped-for.
5. **Self-containment check (auditor).** Per layer, a checker gets that layer's nodes, links, story and the vocabulary of the other layers, and flags any summary, label or story that leans on another layer's concept. Flagged items are rewritten (at most 2 rounds); remaining flags are recorded and shown in the map view.
6. **Coverage check.** Every passage belongs to at least one node; orphan passages are reported, not silently dropped.

Rebuild on adding a material re-runs the whole build; progress is carried over by node identity where titles and passages still match, otherwise reported.

## 3. Views

- **Courses screen.** Replaces the graph entry in the sidebar: course list, create, add/remove files, build status, and "Start session → Active / Passive".
- **Map view.** Replaces the graph screen and the session Plan popup. Taken from the example artifact: the rotatable **3D stack**, the **per-layer 2D views**, and the side panel. Lit nodes in their topic colour; unlit nodes grey. The side panel shows title, summary, parent/children, same-layer links, and a collapsed **"From the material"** section with the node's passages and their locators — available, never forced.
- In a course session the **Plan** button opens this map, with the session's newly lit nodes marked.

## 4. Sessions

`ChatRecord` gains `course: { courseId, mode: "active" | "passive" }`. Phases: **probe → teach** (no planning). The prober and teacher get course tools; `plan_init` is not offered.

New tools (course sessions only):

- `course_map()` — the stack as the agent needs it: layers, nodes with titles/summaries, lit state.
- `course_passages({ nodeIds? , query? })` — passages for nodes, or searched by text (local keyword search; no external index in v1).
- `present_node({ nodeId })` — opens a new slide for that node on the stage.
- `material_answer({ question, passageIds, fromMaterial })` — renders the grouped **"From your material"** card (the passages with their locators) above the answer; `fromMaterial: false` renders the "not from your material" mark instead.

Prediction/check questions (`quiz`) carry `nodeId` already; course sessions also allow `nodeIds` (several) and a `testGroup` id. **Lighting is computed by the app from answers, never declared by the model:** a test group lights all its nodes when every question in it is answered correctly; a miss leaves them unlit and the doctrine requires re-explain and retest.

### Active mode doctrine

1. After probing, present every layer-0 node, **one `present_node` slide each**, in the map's topic order, at layer-0 vocabulary only.
2. Then stop and wait. The learner's questions arrive through the composer (shown on the stage whenever nothing is pending).
3. For each question: find passages with `course_passages`; answer **only from them**, opening with `material_answer`. If the material doesn't cover it: answer from general knowledge with `fromMaterial: false`, no test.
4. Then predictions built **purely from those passages**, all in one `testGroup`, tagged with the nodes those passages belong to.

### Passive mode doctrine

1. Breadth-first over the stack: all of layer 0, then layer 1 grouped under its parents, and so on; skip lit nodes.
2. Per node: `present_node`, then prediction questions (the learner answers only predictions), tagged with that node. All right → lit; any miss → re-explain from the node's passages, retest.
3. Never use a lower layer's concept while teaching a higher layer (the same self-containment the map has).

The ordering rule is enforced, not only prompted: in passive mode a `present_node` for a node whose layer is deeper than the shallowest unlit layer is refused.

## 5. Build order (each stage usable on its own)

1. **Course store + map build** (ingest, passages, outline, per-layer links, auditor, coverage), with tests on a small fixture material and a scripted model.
2. **Courses screen + map view** (3D stack, 2D layers, side panel with passages).
3. **Passive mode** (session wiring, course tools, lighting, doctrine, stage `present_node` slides).
4. **Active mode** (`material_answer` card, test groups, doctrine).

## Not in v1

Video/audio ingestion; unlighting or spaced review of lit nodes; merging courses; editing the map by hand; plugin API exposure of courses.
