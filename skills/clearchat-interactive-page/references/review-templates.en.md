# Offline template guide

Run the builder from the target project directory, alongside `state.json` and `conversations/` (it writes `<filename>.html` directly alongside `项目进展.md`).

```sh
node "../../.agents/skills/clearchat-interactive-page/scripts/build-review.mjs" "content.json" "Review.html" --check-only
```

`--check-only` reports validation results without writing a page. Use `--check` to write it. Set `lang: "en"` in the JSON. On revision, retain the `pageId` and item IDs for unchanged material. Recover existing input from the page's `#review-data` or `#product-data` JSON element.

Both reports include `images: { pageCount, contextOnlyCount, pageKiB, contextOnlyKiB }`. Counts cover unique files successfully embedded. Sizes count the serialized Base64 data and filename. Images named by `screenshots` pack first and count as page images even when cited elsewhere. Images used only in source dialogs count separately. Offline size and review layout tips appear in `warnings`.

## Shared content

Use a specific `title` and `kind`. Assign stable IDs made of letters, digits, hyphens, or underscores. The `sources` mapping pairs each cited alias with the related `question`, `answer`, and optional `correction` aliases. When useful, set `purposes` for those roles to `attempt`, `observation`, `decision`, or `clarification`. The builder retrieves excerpts and local screenshots from the exported conversations.

```json
{ "sources": { "m0002": { "question": "m0001", "answer": "m0002" } } }
```

Place each `cite` next to the claim it supports. Resource links use `[Resource title](https://example.com)` in rich text or `url` in a resource entry. Use light Markdown for headings, lists, code, and tables. Review pages also render LaTeX with MathML. For specialized schema details, check the validators in `scripts/build-review.mjs`.

Reserve serif `.reading-prose` styling for long explanations, worked solutions, and extended source text. Use embedded Newsreader for Latin text and locally installed Source Han Serif SC or Noto Serif SC for Chinese text. If neither Chinese serif font is installed, fall back to a modern sans-serif font such as PingFang SC, Microsoft YaHei, or the system sans-serif. Use sans-serif for short cards, navigation, diagram labels, and controls, and monospace for code. If the page nears the offline size limit, the builder gives screenshots priority over embedded fonts.

## Study, comparison, and procedure

Use `items[]` with `id, title, cite` and optional `group, tags`. Add `intro` and `introCite` when opening context matters.

| Kind | Main fields |
| --- | --- |
| `study` | Item `body`; optional `status, statusText`. `questions[]` take `id, topic, prompt, explanation, cite`; optional `hint, formula`, plus `options, correct` for multiple choice. `flashcards[]` take `id, topic, front, back, cite`. |
| `comparison` | Top-level `options[]` name the candidates. Item `values[]` follow that order, with `null` for undiscussed values. |
| `procedure` | Item `body` explains the action and prerequisites. Use `expected` for the success signal and `branch: { when, to }` for exceptions. |

For a learning route, use `path: { title?, current?, nextAction?, stages }`. Each stage has `id, title`, optional `status, statusText, goal, summary, cite, topics` and optional `checks: [{ id, label, note?, cite? }]` and `resources: [{ label, note?, url?, cite? }]`. A practice action uses `nextAction: { label, intent: "practice" }` and requires at least one question across the stage's topics. Study statuses are `planned`, `next`, `taught`, `practiced`, `verified`, and `retained`. The stage marked current opens by default.

With chapter assessments or more than 50 questions, inventory the full source and retain original questions, errors the discussion corrected, and assessment items. Group near duplicates where their reasoning is the same. Keep the decisive steps and conditions in each explanation using numbered `1. / 2. / 3.` steps so the interactive shell can reveal written solutions step by step. Provide concise `hint` pointers on calculation/proof questions, use consistent `$...$` LaTeX instead of mixed plain-text math (always write fractions with `\frac{a}{b}` rather than ASCII `/`, and avoid trailing spaces before closing `$`), strip leftover test numbers (like `1. `) from MCQ prompts, and stock `flashcards[]` with 20–35 high-frequency formula/trap cards. A staged route summarizes what to do next while the question bank preserves the exercises.

Use optional `graph` only for meaningful dependencies, branches, or causation. Nodes take `id, label, summary?, layer?, topic?, cite?` and edges take `from, to, label?`.

## Product review

Optional `subtitle` and `subtitleCite` can state the opening conclusion. `anchors[]` capture the current state using `label, title, body?, bullets?, status?, statusText?, cite?`. Statuses are `live`, `decided`, `open`, and `rejected`.

### Visual-first conversation layout

Keep `product` HTML focused on visual understanding—overview anchors, chronological `pivots`, interactive `architecture`, `matrix` + 2D quadrant comparisons, `tensions`, and adaptive `journey` walkthroughs—rather than stacking audit buttons, starring controls, checklists, or repeated "next step" prompts. Keep the hero clean (current product name/positioning in `title`, non-repetitive `subtitle`; omit `primaryAction` unless `intent: "practice"` is needed), rely on quiet `[1]` source citations for on-demand verification, and place `nextSteps` lightly at the end only when genuine open items remain. Carry over evidence qualifiers (Tested, Visible in UI, Author-reported, Direction agreed, Pending verification, Overturned) accurately from the conversation.

- **Ordering & default folding**: `sec-journey` renders as a left-image/right-text stepper when screenshots are present and automatically adapts to horizontal flow cards when text-only. For text-only reviews, use `sectionOrder` to lead with high-signal visual modules (`sec-anchors → sec-pivots → sec-arch → sec-matrix → sec-tensions`) ahead of `sec-journey`, and fold archival metrics/outreach logs via `collapsedSections: ["sec-deep"]`.
- **Concrete competitors & quadrant**: Name concrete representative products in `matrix.columns`, and supply concise `xAxis`, `yAxis`, and `quadrantPoints` whenever positioning matters (the shell renders coordinates and point labels directly on the chart).
- **Auto-tracked study paths**: When a `study` page has a full question bank (≥ 6 questions) linked across all `path.stages`, the shell automatically hides manual checklists and status dropdowns and computes stage completion directly from live quiz mastery.

### Full-scan protocol for long product reviews

1. With more than 50 messages or multiple screenshots, scan every user turn and every image-bearing turn, plus the latest summaries, README excerpts, and status reports. Mark the timeline, user corrections, and turning points, including the middle and end of the source.
2. Read the surrounding exchanges and screenshots at each turning point. Check the subject, version, recency, evidence status, and original message for each conclusion. Screenshots establish what was visible. Test claims need observed results.
3. Apply verifiable factual and scope corrections from discussions about prior summaries to the relevant passage. Cite the original messages. Before publishing, check that current conclusions include later corrections and that screenshots and outcomes belong to the stated case and version.

### Modules

| Module | Main fields |
| --- | --- |
| `journey` | Featured example using `title, items`, with a short `subtitle` connecting the example to the project. Older inputs can omit the subtitle. Steps use the `stages` fields. `tag` can state the evidence status. `flow: [{ label, detail? }]` can show a short chain within one step. |
| `pivots[]` | `id, title, oldAssumption, painPoint, decision`, plus optional `step, takeaway, status, statusText, cite, detour: { label, note, cite? }`. Use discussion order. |
| `architecture` | `nodes: [{ id, label, layer?, sub?, summary?, details?, status?, statusText?, cite? }]`, `edges: [{ from, to, label?, style?, cite? }]`, optional `title, subtitle, legend, routes`. Use `solid` for forward relationships and `dashed` for returns when that meaning fits. |
| `matrix` | `columns: [{ id, name }]`, `rows: [{ label, values, cite? }]`, optional `title, subtitle, xAxis, yAxis, quadrantPoints, callouts`. Use `null` for unverified items and strings with units for measured values. |
| `deepDives` | `tabs: [{ id, label, blocks, summary?, cite? }]`, optional `title`. |
| `tensions[]` | `id, title, optionA, optionB` with each option's `label, summary?, points?`. Optional `status, statusText, verdict, cite`. |

Prefer `matrix` for three or more competitors or candidates compared on shared criteria. Its columns are the candidates and its rows are the criteria. Use a regular `table` for records, observations, or specifications with columns suited to their contents. Prefer `tensions` for two or more core trade-offs. Bring consequential comparisons and trade-offs into the main reading order.

Use `nextSteps` for actionable open items. `primaryAction: { label, section, tabId?, blockId?, intent? }` can target the appropriate section or practice block. Use `sectionOrder` to list populated sections in reading order and `sectionLabels` to set concise navigation labels. The section IDs are `sec-journey`, `sec-anchors`, `sec-pivots`, `sec-next`, `sec-arch`, `sec-matrix`, `sec-deep`, and `sec-tensions`. Unlisted sections follow in their default order. When `sectionOrder` is present, sections open by default unless specified in `collapsedSections`. The legacy layout with `nextSteps` still collapses secondary architecture and trade-off sections by default.

Optional top-level `pivotsDefaultOpen: "none" | "first" | "latest"` keeps all pivots closed, opens the first chronologically, or opens the last chronologically. Omitting it uses the template default.

For multiple scenarios over the same system, use `architecture.routes: [{ id, label, nodes, changes? }]`. Each route lists node IDs from the shared architecture and shows the edges between them. Route order selects the starting node and orders nodes within a layer. The narrow layout includes outgoing targets and relationship labels. `changes` uses the same schema as a `changeSet` block.

Supported topical blocks include `barChart` (`title, unit, bars`), `columnChart` (`title, unit, items`), `stages` (`items, interactive?`), `table` (`headers, rows`), `cards` (`items`), `checklist` (`id, items, collapsed?`), `versionCompare` (`title, before, after`), `changeSet` (`title, items: [{ label, before, after, cite? }]`), `decisionLedger` (`title, items`), and `practice` (`id, title, prompt, answer, criteria, cite`). Match screenshots with `{ source, index?, caption, preview? }` from the same export. A `preview` rectangle gives `x, y, width, height` as percentages. Clicking still opens the full image. Use a short caption and show a stage status only when it changes how the reader interprets the content.

## Visualization and reader checks

Use timelines for changes in reasoning, tables for shared decision criteria, swimlanes for handoffs, and graphs for actual feedback or branching. Keep forward and return edges visually distinct. Check paths for node intersections and overlapping arrows. Keep chart units and comparison scope visible, and trace values back to the source. Use the same node data and detail in narrow layouts. Use native controls, visible focus, and project/page-scoped progress.

Open the generated page, complete its main task with the keyboard, verify its sources and outbound links, and check both themes and a 390px viewport. Offline pages use local or inlined assets. HTTP(S) links open on the reader's click.
