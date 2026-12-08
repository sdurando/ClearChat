# Document profiles

For Chinese output, use the [Chinese profile guide](doc-profiles.md).

Choose the primary profile by what the reader will need to do next. For a mixed conversation, build the opening and document around that task and borrow other profiles for relevant sections. A short exchange may need only the opening block and its sources.

Check each coverage item for the chosen profile. Include every substantive point discussed in scope and allocate detail by its effect on later decisions or action. State source gaps and preserve who said what, under which conditions, and for which version.

## `project` · Projects and products

Use this profile to recover product positioning, hand off the current implementation, or trace milestones and decisions.

**Opening block** `## Current State & Next Steps`. Give the current judgment, decisive evidence, next action, and success signal.

**Evidence labels** Tested / Visible in UI / Author-reported / Direction agreed / Pending verification / Overturned.

- **Tested** requires a run or test with a result observed in the applicable setting. **Visible in UI** covers what a screenshot or demo showed at the time.
- **Author-reported** comes from an author message, README, or development record. **Direction agreed** requires explicit user confirmation for the relevant scope. Forwarded suggestions remain proposals.
- **Pending verification** covers missing or conflicting evidence or a hypothesis. **Overturned** retains the original judgment and the later evidence or correction that invalidated it.

**Coverage checklist**

- Positioning, audience, and differences from commercial and open-source alternatives (title should reflect the current product name and positioning rather than an outdated early thread title; include a link to any companion offline HTML page).
- Current implementation, limits of the evidence, and capabilities still to verify (preserve distinctive user product metaphors, interaction concepts, and real funnel/traffic numbers).
- Turning points, rejected directions, and the evidence that changed a judgment (connect early seeds/ideas to later structural splits).
- Evolution by phase, such as V1–V6, with conditions and status for each phase; condense archived historical schemas/code into 1–2 concise lessons so they do not overshadow current architecture.
- Technology stack, core workflows, and significant handoffs.
- Executable next steps, prerequisites, and acceptance criteria (keep validation checklist items crisp: 1-sentence action + 1-sentence check with 2–3 decisive anchors per item).

## `study` · Learning and practice

Use this profile for concepts, derivations, practice reviews, or resuming a staged learning plan.

**Opening block** `## Learning Progress & Next Practice`. Give the current topic, evidence of mastery, and an exercise the reader can start immediately.

**Learning labels** Not started / Explained / Practiced / Error-prone, retest needed / Independently mastered.

- **Not started** has no work recorded. **Explained** has an explanation in the source. **Practiced** has an attempt or practice record.
- **Error-prone, retest needed** identifies a documented mistake that still needs a follow-up attempt. **Independently mastered** requires an independent answer or application. Identify instructor feedback, self-report, and independent performance where applicable.

**Coverage checklist**

- Current learning stage, mastery, and where the learner got stuck.
- Core concepts, a formula reference table, and conditions for using each formula.
- Key derivation steps, mistakes, and the evidence behind corrections (keep 2–3 decisive citations per entry rather than long chains).
- Representative exercises, missed questions, and step-by-step solutions; when paired with an interactive study HTML page, let MD stay concise and complementary instead of duplicating a massive exercise bank.
- Learning-resource links and exercises ready for the next session. Preserve the prompt, inputs, constraints, success criteria, and sources.

**Division of labor with interactive study HTML**

1. **Small sets (≤ 30 exercises) or MD-only projects**: capture every original exercise, missed question, and checkpoint in scope with step-by-step reasoning, conditions, formulas, and likely errors.
2. **Large banks (> 30 exercises) paired with an interactive study HTML page**: put the **full exercise bank in `clearchat-interactive-page`**; keep `项目进展.md` a fast, readable study handbook covering progress & next practice, complete formula quick-reference tables, a misconception/checklist table, and **3–5 representative archetypes plus actual missed/stuck questions per chapter** (pointing readers to the interactive page for full drills).
3. Merge repeated reviews of one exercise, keep changed variants separate, and flag missing prompts, images, or answers. Never compress kept worked examples into one-sentence summaries.

## `research` · Research and comparison

Use this profile to organize findings, compare alternatives, identify decisive constraints, or preserve cross-source disagreements.

**Opening block** `## Key Findings & Open Questions`. Give the central question, current recommendation, hard constraints, and evidence that could change it.

**Research labels** Verified / Holds under stated conditions / Disputed / Needs verification.

- **Verified** requires observed test results, official docs, or linked primary sources—**never mark unverified LLM memory as Verified**.
- **Holds under stated conditions** names assumptions, version, and scope. **Disputed** lists each side's (including cross-platform) rationale and a quick verification check. **Needs verification** marks evidence gaps; date- or version-stamp time-sensitive claims (pricing, quotas, API limits, benchmarks).

**Coverage checklist**

- Central question, hard constraints (deal-breakers), and options eliminated by them.
- Shared comparison table (write “Not discussed” for missing entries), followed directly by a compact **scenario decision rule** ("Choose A if X / Choose B if Y").
- Key evidence, recency/scope limits, unresolved disagreements, and revisit triggers.

## `writing` · Writing and ideation

Use this profile to recover ready-to-use copy, reusable tone constraints, and iteration rationale from writing, naming, or brainstorming chats.

**Opening block** `## Intent & Current Favorite`. Give the goal, audience, current winner, and next refinement, followed directly by the **ready-to-use current draft** (grouped by channel/length when relevant for instant copying).

**Selection labels** Selected / Alternative / Deferred / Dropped.

- **Selected** has an explicit basis for adoption. **Alternative** remains worth comparing. **Deferred** records when to reconsider. **Dropped** keeps only the decision and a one-line rationale.

**Coverage checklist**

- **Reusable voice & taboo style guide**: separate "what tone to use / phrasing to avoid" so it can be pasted directly into future chats.
- **Draft convergence**: keep full text only for the current winner and active contenders; condense dropped drafts to one line of rationale and link originals via anchors.
- Distinctive quotations and corresponding feedback in their source language, plus choices still open.

## Readability and citations

- Cover the full scope with detail proportional to its value. Aim for short paragraphs of about 120 characters or 3–4 lines. Break up any continuous block of 350 characters or more. Use step lists for long solutions so the reasoning stays intact.
- Prefer compact tables or nested lists for three or more parallel dimensions. Group long lists by chapter, phase, or topic.
- Put citations beside the relevant claim, table row, or step, keeping 2–3 decisive anchors per item rather than long chains or paragraph-end clusters.

## Handoff to offline HTML

Carry over the opening conclusions, conditions, status labels, next actions, and original message anchors. Choose the HTML template for the reader's task and trace conclusions back to the source exchanges.

| Markdown profile | HTML template and handoff |
| --- | --- |
| `project` | Use `product` for the current state, milestones, turning points, and architecture. Use `procedure` for a verified workflow that can be repeated on its own. |
| `study` | Use `study` for the complete exercise set, step-by-step solutions, and resources. Add `path` for staged learning and carry over the current position, entry conditions, and next exercise. |
| `research` | Use `comparison` for shared dimensions, evidence, and unresolved items. Use `product` when the main task is recovering product context or the evolution of a selection. |
| `writing` | Keep in Markdown by default; pair with `comparison` only when multiple naming or copy contenders need side-by-side filtering. |
