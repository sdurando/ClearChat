/* global document, localStorage */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const builder = path.resolve("skills/clearchat-interactive-page/scripts/build-review.mjs");
const marker = "<!-- chatatlas-handoff:v1 workspace-test -->";
const cite = ["m0002"];
const topic = { id: "topic", title: "A concept", body: "Explanation", cite };
const base = { title: "A < B", lang: "en", sources: { m0002: { question: "m0001", answer: "m0002" } } };
let project;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "specleaf-review-"));
  mkdirSync(path.join(project, "conversations"));
  writeFileSync(path.join(project, "state.json"), JSON.stringify({ projectId: "p", handoffMarker: marker, conversations: [{filename:"chat.md"}] }));
  writeFileSync(path.join(project, "conversations/chat.md"), "### m0001\n\nuser\n\n> Why?\n\n### m0002\n\nassistant\n\n> Because.\n> </script><b>Evidence</b>\n\n" + marker);
});

afterEach(async () => {
  // Let native details toggle events finish before releasing their iframe window.
  await new Promise(resolve => setTimeout(resolve, 0));
  document.body.replaceChildren();
  localStorage.clear();
  rmSync(project, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function compile(fields, ...flags) {
  writeFileSync(path.join(project,"data.json"), JSON.stringify({ ...base, ...fields }));
  const result = spawnSync(process.execPath, [builder, "data.json", "review.html", ...flags], { cwd: project, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}

function build(fields) {
  compile(fields);
  return readFileSync(path.join(project, "review.html"), "utf8");
}

// Inspect the compiler's data island independently of the viewer's DOM and controls.
function payload(fields) {
  const page = document.implementation.createHTMLDocument();
  page.documentElement.innerHTML = build(fields);
  return JSON.parse(page.querySelector(fields.kind === "product" ? "#product-data" : "#review-data").textContent);
}

const product = {
  kind: "product",
  subtitle: "Design overview", subtitleCite: cite,
  anchors: [{ label: "Scope", title: "Project scope", status: "decided", cite }],
  architecture: { nodes: [{ id: "input", label: "Input", cite }, { id: "output", label: "Output" }],
    edges: [{ from: "input", to: "output", style: "dashed" }] },
  pivots: [{ id: "pivot", title: "Pivot", oldAssumption: "Old", painPoint: "Pain", decision: "Choice",
    detour: { label: "Deferred", note: "Unverified", cite } }],
  matrix: { columns: [{ id: "a", name: "A" }], rows: [{ label: "Cost", values: [null], cite }],
    quadrantPoints: [{ id: "a", name: "A", x: 30, y: 60, cite }] },
  deepDives: { tabs: [{ id: "results", label: "Results", blocks: [
    { type: "barChart", title: "Latency", unit: "s", bars: [{ label: "Trial", value: 2, waitValue: 1, cite }] },
    { type: "columnChart", title: "Output", unit: "files", items: [{ label: "Trial", value: 0, cite }] },
    { type: "stages", interactive: true, items: [{ label: "Observations", cite }] },
    { type: "table", headers: ["Evidence"], rows: [{ cells: [null], cite }] },
    { type: "cards", items: [{ title: "Results", body: "**Notes**", cite }] },
    { type: "checklist", id: "quality", items: [{ id: "physical", label: "Try the prototype", cite }] },
  ] }] },
  tensions: [{ id: "scope", title: "Scope", optionA: { label: "A" }, optionB: { label: "B" }, cite }],
};

it("compiles the product shell with all modules and shared source contexts", () => {
  const result = payload(product);
  expect(result.data).toMatchObject(product);
  expect(result.contexts).toMatchObject({ m0002: { question: "Why?", answer: "Because.\n</script><b>Evidence</b>" } });
  expect(result).toMatchObject({ projectId: "p", pageId: "review.html" });
  const html = build(product);
  expect(html).toContain(marker);
  expect(html).toContain('url("data:font/woff2;base64,');
  expect(html).not.toContain('href="./reading-fonts.css"');
  expect(html).not.toContain("<!-- " + marker);
  expect(() => build({ kind: "product", anchors: [], matrix: { columns: [], rows: [] } })).toThrow(/no content beyond the title/);
});

it.each(["none", "first", "latest"])("accepts and preserves pivotsDefaultOpen=%s", pivotsDefaultOpen => {
  expect(payload({ ...product, pivotsDefaultOpen }).data.pivotsDefaultOpen).toBe(pivotsDefaultOpen);
});

it("uses system serif fonts when the embedded font would exceed the offline page limit", () => {
  const study = { kind: "study", items: [topic] };
  const ordinary = build(study);
  const available = 4 * 1024 * 1024 - Buffer.byteLength(ordinary);
  const long = build({ ...study, items: [{ ...topic, body: topic.body + "x".repeat(available + 1024) }] });
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(4 * 1024 * 1024);
  expect(long).toContain(".reading-prose");
  expect(long).not.toContain('url("data:font/woff2;base64,');
});

it("embeds locally exported screenshots once and leaves unavailable image pointers explicit", () => {
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XqXEAAAAASUVORK5CYII=";
  mkdirSync(path.join(project, "conversations", "images"));
  writeFileSync(path.join(project, "conversations", "images", "example.png"), Buffer.from(data, "base64"));
  writeFileSync(path.join(project, "conversations", "chat.md"),
    "### m0001\n\nuser\n\n> ![Before](<atlas-image:sediment%3A%2F%2Ffile_demo>)\n\n### m0002\n\nassistant\n\n> ![After](<images/example.png>)\n");
  const before = { label: "Before", summary: "First version", screenshots: [{ source: "m0001", caption: "Before" }] };
  const after = { label: "After", summary: "Second version", screenshots: [{ source: "m0002", caption: "After" }] };
  const comparison = { type: "versionCompare", title: "Versions", before, after };
  const ledger = { type: "decisionLedger", title: "Design decisions", items: [
    { title: "Scope", choice: "Ship preview", alternative: "Ship editing", reason: "Enough for testing", cite },
  ] };
  const fields = { kind: "product", evidence: ["m0001", "m0002"], sources: { ...base.sources, m0001: { question: "m0001" } },
    deepDives: { tabs: [{ id: "versions", label: "Changes", blocks: [comparison, ledger] }] } };
  const result = payload(fields);
  expect(result.sourceImages).toEqual({ m0001: [null], m0002: ["images/example.png"] });
  expect(result.images).toEqual({ "images/example.png": "data:image/png;base64," + data });
  const { doc } = openPage(build(fields));
  expect(doc.querySelector(".version-pane .image-unavailable-note")).not.toBeNull();
  expect(doc.querySelector(".version-pane img").getAttribute("src")).toMatch(/^data:image\/png/);
  expect(doc.querySelector(".source-figure figcaption .cite").dataset.alias).toBe("m0002");
  expect(doc.querySelector(".source-image-btn .image-zoom svg")).not.toBeNull();
  expect(doc.querySelector(".decision-record").open).toBe(false);
  expect(doc.querySelector(".source-directory").open).toBe(false);

  after.screenshots[0].index = 1;
  expect(() => build(fields)).toThrow(/Screenshot does not match a source image/);
  after.screenshots[0].index = 0;
  after.screenshots[0].preview = { x: 20, y: 20, width: 90, height: 70 };
  expect(() => build(fields)).toThrow(/Preview extends beyond the screenshot/);
});

function screenshotReportFixture(pageKiB, contextKiB) {
  const imageDir = path.join(project, "conversations", "images");
  mkdirSync(imageDir);
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  for (const [name, kib] of [["page.png", pageKiB], ["context.png", contextKiB]]) {
    writeFileSync(path.join(imageDir, name), Buffer.concat([signature, Buffer.alloc(kib * 1024 - signature.length)]));
  }
  writeFileSync(path.join(project, "conversations", "chat.md"),
    "### m0001\n\nuser\n\n> Why?\n\n### m0002\n\nassistant\n\n" +
    "> ![Context](<images/context.png>)\n> ![Page](<images/page.png>)\n> ![Missing](<images/missing.png>)\n");
  const screenshot = { source: "m0002", index: 1, caption: "Page" };
  return { kind: "product", journey: { title: "An example", subtitle: "How the decision was tested", items: [
    { label: "First", screenshots: [screenshot] }, { label: "Again", screenshots: [screenshot] },
  ] } };
}

const contextImageWarning = "存在较多仅用于引用弹窗的附带图片，注意离线体积";

it("reports unique embedded page and context-only images in both check modes", () => {
  const fields = screenshotReportFixture(64, 440);
  const preview = JSON.parse(compile(fields, "--check-only"));
  expect(preview.written).toBe(false);
  expect(() => readFileSync(path.join(project, "review.html"))).toThrow(/ENOENT/);
  const written = JSON.parse(compile(fields, "--check"));
  expect(written.written).toBe(true);
  expect(written.images).toEqual(preview.images);
  expect(written.images).toEqual({ pageCount: 1, contextOnlyCount: 1, pageKiB: 85.4, contextOnlyKiB: 586.7 });
  expect(written.warnings).toContain(contextImageWarning);
  expect(Object.keys(payload(fields).images)).toEqual(["images/page.png", "images/context.png"]);
});

it("packs the selected screenshot first when an earlier reference image would use its space", () => {
  const fields = screenshotReportFixture(1600, 1600);
  const report = JSON.parse(compile(fields, "--check"));
  expect(report.images).toMatchObject({ pageCount: 1, contextOnlyCount: 0, contextOnlyKiB: 0 });
  expect(Object.keys(payload(fields).images)).toEqual(["images/page.png"]);
  expect(report.warnings).not.toContain(contextImageWarning);
});

it.each([[64, 200], [1200, 420]])("requires both volume and share before warning on attached images (%i, %i KiB)", (pageKiB, contextKiB) => {
  const fields = screenshotReportFixture(pageKiB, contextKiB);
  const report = JSON.parse(compile(fields, "--check-only"));
  expect(report.images).toMatchObject({ pageCount: 1, contextOnlyCount: 1 });
  expect(report.warnings).not.toContain(contextImageWarning);
});

it("warns about missing journey context without nagging for audit primaryAction or first-screen nextSteps", () => {
  const warning = "建议用 journey.subtitle 交代案例与项目整体的关系";
  const fields = {
    ...product,
    nextSteps: ["Verify the prototype"],
    sectionOrder: ["sec-arch", "sec-journey", "sec-anchors", "sec-next"],
    journey: { title: "An example", items: [{ label: "Prepare", cite }, { label: "Run", cite }] },
  };
  const report = JSON.parse(compile(fields, "--check"));
  expect(report).toMatchObject({ ok: true, written: true, warnings: expect.arrayContaining([warning]) });
  const revised = JSON.parse(compile({
    ...fields,
    sectionOrder: ["sec-anchors", "sec-journey", "sec-arch", "sec-next"],
    journey: { ...fields.journey, subtitle: "A project validation example" },
  }, "--check-only"));
  expect(revised.warnings).not.toContain(warning);
});

it("leads with the requested handoff section and keeps path-specific changes and evidence together", () => {
  const fields = {
    kind: "product",
    nextSteps: ["Verify the repair."],
    sectionOrder: ["sec-arch", "sec-journey"],
    sectionLabels: { "sec-arch": "Service paths" },
    primaryAction: { label: "Trace the repair", section: "sec-arch" },
    journey: { title: "Reproduce a failed request", items: [
      { label: "Observe", note: "Read the error.", cite },
      { label: "Retry", note: "Check the result.", flow: [{ label: "Read" }, { label: "Validate" }], cite },
    ] },
    architecture: {
      nodes: [{ id: "probe", label: "Probe", layer: 0, cite }, { id: "repair", label: "Repair", layer: 0, cite },
        { id: "check", label: "Validate", layer: 1, cite }],
      edges: [{ from: "probe", to: "check", label: "Check the signal" },
        { from: "repair", to: "check", label: "Verify the new value", cite }],
      routes: [{ id: "observe", label: "Diagnose", nodes: ["probe", "check"] },
        { id: "recover", label: "Recover", nodes: ["repair", "check"], changes: { title: "Repair settings",
          items: [{ label: "Mode", before: "Legacy", after: "Compatible", cite }] } }],
    },
  };
  const { doc, click } = openPage(build(fields));
  expect([...doc.querySelectorAll("#app section")].map(section => section.id)).toEqual(["sec-arch", "sec-journey", "sec-next"]);
  expect(doc.querySelector(".nav-pill").textContent).toBe("Service paths");
  expect(doc.querySelector(".primary-action")).toBeNull();
  expect(doc.querySelector("#sec-arch").closest("details")).toBeNull();
  expect(doc.querySelector('[data-node="repair"]')).toBeNull();
  click("Recover");
  expect(doc.querySelector('[data-node="probe"]')).toBeNull();
  expect(doc.querySelector(".narrow-route-edge").textContent).toContain("Verify the new value");
  expect(doc.querySelector(".narrow-route-edge .cite").dataset.alias).toBe("m0002");
  expect(doc.querySelector(".narrow-route-detail h3").textContent).toContain("Repair");
  expect(doc.querySelector(".narrow-route-detail .relation-link")).toBeNull();
  doc.querySelector(".narrow-route-edge .relation-link").click();
  expect(doc.querySelector('[data-node="check"]').getAttribute("aria-pressed")).toBe("true");
  expect(doc.querySelector(".change-set table").textContent).toContain("Mode");
  expect(doc.querySelectorAll("#sec-journey .journey-flow-card")).toHaveLength(2);
  expect([...doc.querySelectorAll("#sec-journey .stage-flow li")].map(step => step.textContent)).toEqual(["Read", "Validate"]);
  expect(() => build({ ...fields, sectionOrder: ["sec-arch", "sec-arch"] })).toThrow(/Duplicate section/);
  expect(() => build({ ...fields, sectionOrder: ["sec-matrix"] })).toThrow(/empty section/);
});

it("uses a shared theme icon without changing the embedded theme controls", () => {
  const html = build(product);
  const { doc, click } = openPage(html, true);
  const theme = doc.querySelector("#theme-btn");
  const moon = theme.querySelector("svg path").getAttribute("d");
  expect(theme.getAttribute("aria-label")).toBe("Switch to Dark theme");
  click("Dark");
  expect(doc.documentElement.dataset.theme).toBe("dark");
  expect(theme.querySelector("svg path").getAttribute("d")).not.toBe(moon);
  expect(theme.getAttribute("aria-label")).toBe("Switch to Light theme");
  const embedded = openPage(html);
  expect(embedded.doc.querySelector("#theme-btn").hidden).toBe(true);
});

it.each([
  [{ anchors: [{ label: "Scope", title: "Scope", status: "verified" }] }, /Invalid value.*status/],
  [{ pivotsDefaultOpen: "all" }, /Invalid value: product\.pivotsDefaultOpen/],
  [{ pivotsDefaultOpen: null }, /Invalid value: product\.pivotsDefaultOpen/],
  [{ architecture: { nodes: [{ id: "one", label: "One" }], edges: [{ from: "one", to: "two" }] } }, /Unknown edge endpoint/],
  [{ pivots: [product.pivots[0], product.pivots[0]] }, /duplicate ID/],
  [{ matrix: { columns: [{ id: "one", name: "One" }], rows: [{ label: "Cost", values: [] }] } }, /Wrong number of cells/],
  [{ deepDives: { tabs: [{ id: "one", label: "One", blocks: [{ type: "html" }] }] } }, /Unknown block type/],
  [{ deepDives: { tabs: [{ id: "one", label: "One", blocks: [{ type: "stages", items: [{ label: "Stage", pct: 101 }] }] }] } }, /Invalid number.*pct/],
  [{ deepDives: { tabs: [{ id: "one", label: "One", blocks: [{ type: "stages", interactive: "yes", items: [{ label: "Stage" }] }] }] } }, /Invalid boolean.*interactive/],
  [{ deepDives: { tabs: [{ id: "one", label: "One", blocks: [{ type: "checklist", id: "quality", items: [
    { id: "physical", label: "Trial" }, { id: "physical", label: "Duplicate" },
  ] }] }] } }, /duplicate ID.*items/],
  [{ pivots: [{ ...product.pivots[0], detour: { label: "Deferred", note: "Note", cite: ["invalid"] } }] }, /Invalid citation.*detour/],
  [{ deepDives: { tabs: [{ id: "one", label: "One", blocks: [{ type: "table", headers: ["A"], rows: [{ cells: [null], cites: ["m0400"] }] }] }] } }, /Missing context for m0400/],
  [{ sources: { m0002: { question: "m0002" } } }, /Invalid question for m0002/],
])("rejects invalid product data and citations (%j)", (fields, error) => {
  expect(() => build({ ...product, ...fields })).toThrow(error);
});

const flashcard = { id: "recall", topic: topic.id, front: "Why?", back: "**Reason**", cite };
const node = { id: "cause", label: "Cause" };
const graph = { nodes: [node], edges: [] };
const legacyTemplates = [
  { kind: "study", items: [topic], questions: [] },
  { kind: "comparison", options: ["A", "B"], items: [{ id: topic.id, title: topic.title, values: [null, "Known"], cite }] },
  { kind: "procedure", items: [{ ...topic, expected: "Signal" }] },
];

it.each(legacyTemplates)("preserves legacy $kind input and accepts optional graph, tags and uncited intro", fields => {
  expect(payload(fields).data).toEqual({ ...base, ...fields });
  const extended = { ...fields, items: fields.items.map(item => ({ ...item, group: "第一章", tags: ["🧠".repeat(32)] })), graph, intro: "Start here." };
  expect(payload(extended).data).toEqual({ ...base, ...extended });
});

const studyQuestion = { id: "recall", topic: topic.id, prompt: "Why?", explanation: "Reason", cite };

it("preserves a full question bank with optional formulas and hints", () => {
  const additions = [{}, { formula: "a² + b² = c²" }, { hint: "先列条件\n再代入" }, { formula: "a/b", hint: "检查分母" }];
  const questions = Array.from({ length: 100 }, (_, i) => ({ ...studyQuestion, id: "q" + i, ...additions[i % additions.length] }));
  expect(payload({ kind: "study", items: [topic], questions }).data.questions).toEqual(questions);
});

it.each(["group", "formula", "hint"])("rejects invalid values for %s", field => {
  for (const value of ["", " \t\n", null, 42, ["text"]]) {
    const item = field === "group" ? { ...topic, group: value } : topic;
    const question = field === "group" ? studyQuestion : { ...studyQuestion, [field]: value };
    expect(() => build({ kind: "study", items: [item], questions: [question] })).toThrow("Missing text: " +
      (field === "group" ? "item.group" : "question." + field));
  }
});

it("collects contexts used exclusively by cards and graph nodes and preserves Markdown strings", () => {
  const source = path.join(project, "conversations/chat.md");
  const turns = "### m0003\n\nuser\n\n> Which card?\n\n### m0004\n\nassistant\n\n> Card answer.\n\n" +
    "### m0005\n\nuser\n\n> Which node?\n\n### m0006\n\nassistant\n\n> Node answer.\n\n";
  writeFileSync(source, readFileSync(source, "utf8").replace(marker, turns + marker));
  const markdown = "A **reason** and `code`.\n\n- One\n- Two\n\n```html\n</script>\n```";
  const fields = {
    kind: "study", items: [{ ...topic, body: markdown, tags: ["复习"] }],
    intro: "Read then recall.", introCite: cite,
    questions: [{ id: "q", topic: topic.id, prompt: "Why?", explanation: markdown, cite }],
    flashcards: [{ ...flashcard, front: markdown, back: markdown, cite: ["m0004"] }],
    graph: { title: "Dependencies", nodes: [node, { id: "effect", label: "Effect", summary: "What changed", layer: 1, topic: topic.id, cite: ["m0006"] }],
      edges: [{ from: node.id, to: "effect", label: "leads to" }] },
    sources: { ...base.sources, m0004: { question: "m0003", answer: "m0004" }, m0006: { question: "m0005", answer: "m0006" } },
  };
  const { data, contexts } = payload(fields);
  expect(data).toEqual({ ...base, ...fields });
  expect(Object.keys(contexts).sort()).toEqual(["m0002", "m0004", "m0006"]);
  expect(contexts.m0004).toMatchObject({ question: "Which card?", answer: "Card answer." });
  expect(contexts.m0006).toMatchObject({ question: "Which node?", answer: "Node answer." });
  expect(() => build({ ...fields, sources: { ...fields.sources, m0004: { question: "m0004" } } })).toThrow("Invalid question for m0004");
});

it.each([
  [[], "item.tags"], ["single", "item.tags"], [["  "], "item.tags"], [[42], "item.tags"], [["🧠".repeat(33)], "32 characters"],
])("rejects invalid tags %j", (tags, error) => {
  expect(() => build({ kind: "study", items: [{ ...topic, tags }] })).toThrow(error);
});

it.each([
  [null, "flashcards"], [[flashcard, flashcard], "duplicate ID"], [[{ ...flashcard, id: "!" }], "flashcards"],
  [[{ ...flashcard, topic: "missing" }], "flashcard topic"], [[{ ...flashcard, front: "" }], "flashcards.front"],
  [[{ ...flashcard, back: 1 }], "flashcards.back"], [[{ ...flashcard, cite: undefined }], "flashcards.cite"],
  [[{ ...flashcard, cite: ["m4"] }], "Invalid citation"], [[{ ...flashcard, cite: ["m9999"] }], "Missing context"],
])("rejects invalid flashcards %j", (flashcards, error) => {
  expect(() => build({ kind: "study", items: [topic], flashcards })).toThrow(error);
});

it.each(legacyTemplates.slice(1))("rejects flashcards on $kind pages", fields => {
  expect(() => build({ ...fields, flashcards: [] })).toThrow("flashcards require study");
});

it.each([
  [null, "Invalid graph"], [{ nodes: [] }, "graph.edges"], [{ edges: [] }, "graph.nodes"],
  [{ ...graph, title: 2 }, "graph.title"], [{ ...graph, nodes: [node, node] }, "duplicate ID"],
  [{ ...graph, nodes: [{ ...node, label: "" }] }, "graph.nodes.label"],
  [{ ...graph, nodes: [{ ...node, summary: false }] }, "graph.nodes.summary"],
  [{ ...graph, nodes: [{ ...node, layer: "1" }] }, "graph layer"],
  [{ ...graph, nodes: [{ ...node, topic: "missing" }] }, "graph topic"],
  [{ ...graph, nodes: [{ ...node, cite: [] }] }, "graph.nodes.cite"],
  [{ ...graph, nodes: [{ ...node, cite: ["m9999"] }] }, "Missing context"],
  [{ ...graph, edges: [{ from: "absent", to: node.id }] }, "edge endpoint"],
  [{ ...graph, edges: [{ from: node.id, to: "absent" }] }, "edge endpoint"],
  [{ ...graph, edges: [{ from: node.id, to: node.id, label: null }] }, "graph.edges.label"],
])("rejects invalid graph %j", (invalid, error) => {
  expect(() => build({ kind: "study", items: [topic], graph: invalid })).toThrow(error);
});

it.each([
  [{ intro: "Guide", introCite: [] }, "introCite"],
  [{ introCite: ["m2"] }, "Invalid citation"],
  [{ intro: "Guide", introCite: ["m9999"] }, "Missing context"],
])("validates intro citations whenever supplied", (intro, error) => {
  expect(() => build({ kind: "study", items: [topic], ...intro })).toThrow(error);
});

function openPage(html, standalone = false, blockedStorage = false) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  win.HTMLElement.prototype.scrollIntoView = vi.fn();
  win.HTMLCanvasElement.prototype.getContext = vi.fn(() => null);
  if (standalone) Object.defineProperty(win,"parent",{ value: win });
  if (blockedStorage) Object.defineProperty(win, "localStorage", { get() { throw new Error("opaque origin"); } });
  doc.open(); doc.write(html); doc.close();
  function click(text) {
    const node = [...doc.querySelectorAll("button")].find(btn =>
      (text instanceof RegExp ? text.test(btn.textContent) : btn.textContent === text) && !btn.closest("[hidden]"));
    expect(node, text).toBeDefined();
    node.click();
  }
  return { doc, win, click };
}

it("opens the first pivot citation directly and keeps supporting sources folded", () => {
  const fields = {
    kind: "product",
    sources: { ...base.sources, m0001: { question: "m0001" } },
    pivots: [{ ...product.pivots[0], cite: ["m0001", "m0002"] }],
  };
  const { doc, win } = openPage(build(fields));
  const inspector = doc.querySelector("#sec-pivots .inspector-bar");
  const action = inspector.querySelector("h3 sup button[data-alias=m0001]");
  const rowAction = doc.querySelector("#sec-pivots .evolution-source button");
  expect(action).not.toBeNull();
  expect(rowAction.dataset.alias).toBe(action.dataset.alias);
  expect(rowAction.parentElement.closest("button")).toBeNull();
  expect(inspector.querySelector("details.evidence-more").open).toBe(false);
  expect(inspector.querySelector("details [data-alias=m0002]")).not.toBeNull();
  const post = vi.spyOn(win.parent, "postMessage").mockImplementation(() => {});
  rowAction.click();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "specleaf-cite", alias: "m0001" }, "*");
  expect(inspector.hidden).toBe(false);
  expect(doc.querySelector("#cite-dialog").open).toBe(false);
});

it("keeps the read-through route clean and opens titled details on request", () => {
  const architectureData = { ...product.architecture, subtitle: "Proposed workflow", legend: { dashed: "Optional result record" } };
  const { doc } = openPage(build({ ...product, architecture: architectureData, badges: ["Badge"], nextSteps: ["Check the prototype"] }));
  const route = doc.querySelector("#sec-pivots");
  const next = doc.querySelector("#sec-next");
  const architecture = doc.querySelector("#sec-arch");
  expect(route.compareDocumentPosition(architecture) & 4).toBeTruthy();
  expect(architecture.compareDocumentPosition(next) & 4).toBeTruthy();
  expect(next.textContent).toContain("Check the prototype");
  expect(doc.querySelector(".hero-meta-row")).toBeNull();
  expect(route.querySelector(".inspector-bar").hidden).toBe(true);
  const stop = route.querySelector("button.evolution-stop");
  stop.click();
  expect(route.querySelector(".inspector-bar").hidden).toBe(false);
  stop.click();
  expect(route.querySelector(".inspector-bar").hidden).toBe(true);
  expect(architecture.closest("details").open).toBe(false);
  expect(architecture.closest("details").querySelector("summary h2")?.textContent).toBe("System Architecture & Flow");
  expect(architecture.querySelector("h2")).toBeNull();
  const nav = doc.querySelector('a[href="#sec-arch"]');
  nav.addEventListener("click", event => event.preventDefault());
  nav.click();
  expect(architecture.closest("details").open).toBe(true);
  expect(architecture.querySelector(".sec-sub").textContent).toBe(architectureData.subtitle);
  expect(architecture.querySelector(".diagram-legend").textContent).toBe(architectureData.legend.dashed);
});

it("routes feedback on a separate perimeter and keeps returns clear of nodes and forward edges", () => {
  const nodes = ["entry", "filter", "verify", "submit", "review", "record", "publish"].map((id, index) => ({
    id, label: id, layer: Math.floor(index / 2), cite,
  }));
  Object.assign(nodes[0], { sub: "Only details for entry" });
  Object.assign(nodes[4], { sub: "Label for the diagram", summary: "Details for the reviewer" });
  const edges = [
    { from: "entry", to: "filter" },
    { from: "filter", to: "entry", style: "dashed" },
    { from: "verify", to: "submit" },
    { from: "submit", to: "review" },
    { from: "review", to: "verify", style: "dashed" },
    { from: "review", to: "record" },
    { from: "publish", to: "filter", style: "dashed" },
  ];
  const { doc } = openPage(build({ ...product, architecture: { nodes, edges } }));
  const diagram = doc.querySelector("#sec-arch .diagram-canvas-wrap svg");
  const inspector = doc.querySelector("#sec-arch .inspector-bar");
  expect(inspector.textContent).toContain("Only details for entry");
  const paths = [...diagram.querySelectorAll("path.arch-edge")];
  expect(paths).toHaveLength(edges.length);
  const segments = paths.map(path => {
    const points = path.getAttribute("d").slice(2).split(" L ").map(pair => pair.split(" ").map(Number));
    return points.slice(1).map(([x2, y2], index) => {
      const [x1, y1] = points[index];
      expect(x1 === x2 ? y1 !== y2 : y1 === y2).toBe(true);
      return { left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2) };
    });
  });
  const boxes = [...diagram.querySelectorAll(".arch-node rect")].map(rect => {
    const [left, top, width, height] = ["x", "y", "width", "height"].map(key => Number(rect.getAttribute(key)));
    return { left, top, right: left + width, bottom: top + height };
  });
  const crosses = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  for (const route of segments) {
    expect(route.some(seg => boxes.some(box => crosses(seg, box)))).toBe(false);
  }
  const top = Math.min(...boxes.map(box => box.top));
  const bottom = Math.max(...boxes.map(box => box.bottom));
  expect(segments[4].some(segment => segment.top === segment.bottom && segment.top < top)).toBe(true);
  expect(segments[6].some(segment => segment.top === segment.bottom && segment.top > bottom)).toBe(true);
  expect(segments[4].some(segment => segments[3].some(forward => crosses(segment, forward)))).toBe(false);
  expect(segments[0].map(segment => segment.left)).not.toEqual(segments[1].map(segment => segment.left));

  diagram.querySelector('[data-node="review"]').dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Enter" }));
  expect(paths[3].classList.contains("is-hi")).toBe(true);
  expect(paths[4].classList.contains("is-hi")).toBe(true);
  expect(paths[2].classList.contains("is-dim")).toBe(true);
  expect(inspector.querySelector("h3").textContent).toContain("review");
  expect(inspector.textContent).toContain("Details for the reviewer");
  expect(inspector.textContent).not.toContain("Label for the diagram");
});

it("reaches the exact practice from the first screen, preserves its qualifier and restores self-checks", () => {
  const practice = {
    id: "speed", type: "practice", title: "Classify speeds", prompt: "Ten is **slow**.",
    answer: "Return Slow.", criteria: ["Check the boundary."], cite,
  };
  const fields = {
    ...product, nextSteps: ["Practice first"], collapsedSections: ["sec-deep"],
    primaryAction: { label: "Start practice", intent: "practice", section: "sec-deep", tabId: "practice", blockId: "speed" },
    deepDives: { tabs: [...product.deepDives.tabs,
      { id: "practice", label: "Practice", summary: "Independent recall is unverified.", blocks: [practice] }] },
  };
  const html = build(fields);
  const { doc, win } = openPage(html);
  expect(doc.querySelector("#sec-arch").closest("details")).toBeNull();
  const action = doc.querySelector(".primary-action");
  action.addEventListener("click", event => event.preventDefault());
  action.click();
  expect(doc.querySelector("#sec-deep").closest("details")).toBeNull();
  expect(doc.querySelector('[role="tab"][aria-selected="true"]').textContent).toBe("Practice");
  expect(doc.querySelector('[role="tabpanel"]').textContent).toContain("Independent recall is unverified.");
  expect(doc.activeElement.querySelector(".practice-card").textContent).toContain("Classify speeds");
  expect(doc.querySelector(".practice-answer").open).toBe(false);
  const check = doc.querySelector(".practice-card input");
  check.click();
  const reopened = openPage(html, true);
  reopened.win.location.hash = "#sec-deep/practice/speed";
  reopened.win.dispatchEvent(new reopened.win.Event("hashchange"));
  expect(reopened.doc.querySelector(".practice-card input").checked).toBe(true);
  const currentTab = doc.querySelector('[role="tab"][aria-selected="true"]');
  currentTab.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(doc.activeElement.textContent).toBe("Results");
  expect(currentTab.tabIndex).toBe(-1);
  expect(() => build({ ...fields, primaryAction: { ...fields.primaryAction, blockId: "absent" } })).toThrow(/unknown topic block/);
  expect(() => build({ ...fields, primaryAction: { ...fields.primaryAction, tabId: "results", blockId: "quality" } }))
    .toThrow(/must target a practice block/);
});

it("advances the learning route after verification and keeps practice tied to its own stage", () => {
  const fields = {
    kind: "study", items: [topic], questions: [studyQuestion],
    path: { current: "first", nextAction: "Original task", stages: [
      { id: "first", title: "First stage", topics: [topic.id] },
      { id: "second", title: "Second stage", nextAction: "Repeat the measurement", checks: [{ id: "repeat", label: "Write down the result" }] },
    ] },
  };
  const html = build(fields);
  const { doc, win } = openPage(html);
  const current = () => doc.querySelector(".path-stage.is-current");
  expect(current().id).toBe("stage-first");
  expect(current().querySelector("details").open).toBe(true);
  expect(doc.querySelector("#stage-second details").open).toBe(false);
  expect(doc.querySelector(".path-summary-actions").textContent).toContain("Start practice");
  const picker = current().querySelector("select");
  picker.value = "verified";
  picker.dispatchEvent(new win.Event("change", { bubbles: true }));
  expect(current().id).toBe("stage-second");
  expect(current().querySelector("details").open).toBe(true);
  expect(doc.querySelector("#stage-first details").open).toBe(false);
  expect(doc.activeElement).toBe(doc.querySelector("#stage-first summary"));
  expect(doc.querySelector(".path-summary-grid").textContent).toContain("Repeat the measurement");
  expect(doc.querySelector(".path-summary-grid").textContent).not.toContain("Original task");
  expect(doc.querySelector(".path-summary-actions").textContent).not.toContain("Start practice");
  doc.querySelector(".path-summary-actions button").click();
  expect(doc.activeElement).toBe(current());
  expect(openPage(html).doc.querySelector(".path-stage.is-current").id).toBe("stage-second");
  expect(() => build({ ...fields, questions: [], path: { ...fields.path, stages: [
    { ...fields.path.stages[0], nextAction: { intent: "practice", label: "Answer a question" } },
  ] } })).toThrow(/practice action needs a linked question/);
});

it("reports an unlinked learning action without overwriting an existing page", () => {
  const html = build({ kind: "study", items: [topic] });
  const report = JSON.parse(compile({ kind: "study", items: [topic], path: {
    nextAction: "Resume the exercise", stages: [{ id: "first", title: "First stage" }],
  } }, "--check-only"));
  expect(report.written).toBe(false);
  expect(report.images).toEqual({ pageCount: 0, contextOnlyCount: 0, pageKiB: 0, contextOnlyKiB: 0 });
  expect(report.warnings).toContain("Learning stage first has a next action without linked topics, checks, or resources");
  expect(readFileSync(path.join(project, "review.html"), "utf8")).toBe(html);
});

it("groups the outline once and keeps it in sync with the notes filter", () => {
  const html = build({ kind: "study", intro: "Route introduction", introCite: cite,
    items: [
      { ...topic, group: "Foundations" },
      { ...topic, id: "later", title: "Later material", group: "Applications" },
      { ...topic, id: "boundary", title: "Boundary cases", group: "Foundations" },
    ],
    path: { stages: [{ id: "start", title: "Start", topics: [topic.id] }] },
  });
  const { doc, win, click } = openPage(html);
  expect(doc.querySelector(".path-summary-grid").textContent).toContain("Route introduction");
  click("Study Notes");
  expect(doc.querySelector(".intro-callout")).toBeNull();
  const outlineGroups = [...doc.querySelectorAll(".toc-group")];
  expect(outlineGroups.map(group => group.querySelector("summary").textContent)).toEqual(["Foundations", "Applications"]);
  expect(outlineGroups.map(group => group.querySelectorAll(".toc-link").length)).toEqual([2, 1]);
  expect(outlineGroups[0].open).toBe(true);
  expect(outlineGroups[1].open).toBe(false);
  const filter = doc.querySelector(".notes-filter select");
  filter.value = "Applications";
  filter.dispatchEvent(new win.Event("change", { bubbles: true }));
  expect(outlineGroups[0].parentElement.hidden).toBe(true);
  expect(outlineGroups[1].open).toBe(true);
  const link = outlineGroups[1].querySelector(".toc-link");
  link.click();
  expect(link.getAttribute("aria-current")).toBe("location");
  expect(doc.activeElement.id).toBe("topic-later");
  expect(doc.querySelector(".note-card .group-pill, .note-card .card-num")).toBeNull();
});

it.each(["product", "study"])("shows offline screenshots and messages in source order in %s", kind => {
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXKcAAAAASUVORK5CYII=";
  mkdirSync(path.join(project, "conversations", "images"));
  writeFileSync(path.join(project, "conversations", "images", "attempt.png"), Buffer.from(image, "base64"));
  writeFileSync(path.join(project, "conversations", "chat.md"), [
    "### m0001", "", "user", "", "> ![Output](<images/attempt.png>)", "",
    "### m0002", "", "assistant", "", "> Earlier observation.", "",
    "### m0003", "", "assistant", "", "> Later conclusion.", "",
  ].join("\n"));
  const sources = { m0003: { question: "m0001", answer: "m0003", correction: "m0002",
    purposes: { question: "attempt", correction: "observation" } } };
  const content = kind === "product" ? { evidence: ["m0003"] } : { items: [{ ...topic, cite: ["m0003"] }] };
  const { doc } = openPage(build({ kind, ...content, sources }), true);
  const dialog = doc.querySelector("dialog");
  dialog.showModal = vi.fn();
  doc.querySelector("button[data-alias=m0003]").click();
  expect([...dialog.querySelectorAll(".ctx-turn")].map(turn => turn.firstElementChild.textContent))
    .toEqual(["User · Attempt", "AI · Observation", "AI"]);
  expect(dialog.querySelector("img").src).toBe("data:image/png;base64," + image);
});

it("opens and dismisses the section directory with the keyboard and omits redundant trade-off starring", () => {
  const { doc, win } = openPage(build({ ...product, nextSteps: ["Check the prototype"] }));
  const toggle = doc.querySelector("#nav-toggle");
  const nav = doc.querySelector("#nav-pills");
  toggle.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const last = nav.querySelector('a[href="#sec-tensions"]');
  last.focus();
  last.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(doc.activeElement).toBe(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.click();
  last.addEventListener("click", event => event.preventDefault());
  last.click();
  expect(last.getAttribute("aria-current")).toBe("location");
  expect(doc.querySelector(".star-btn")).toBeNull();
});

it("renders resource titles as links and keeps unsafe destinations inert", () => {
  const url = "https://example.com/guide";
  const body = "[Read the guide](" + url + ") and [Invalid](javascript:invalid).";
  const productFields = { kind: "product", anchors: [{ label: "Source", title: "Guide", body }] };
  const studyFields = { kind: "study", items: [{ ...topic, body }] };
  for (const fields of [productFields, studyFields]) {
    const { doc } = openPage(build(fields));
    expect(doc.documentElement.lang).toBe("en");
    const links = [...doc.querySelectorAll("a.resource-link")];
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ href: url, target: "_blank", rel: "noopener noreferrer", textContent: "Read the guide" });
    expect(links[0].hasAttribute("data-specleaf-external")).toBe(true);
    expect(doc.querySelector('a[href^="javascript:"]')).toBeNull();
  }
  const { doc } = openPage(build({
    ...studyFields, lang: "zh", path: {
      stages: [{ id: "start", title: "入门", resources: [{ label: "官方指南", url }] }],
    },
  }));
  expect(doc.documentElement.lang).toBe("zh-CN");
  expect(doc.querySelector(".path-resources a")).toMatchObject({ href: url, textContent: "官方指南" });
  expect(doc.querySelector(".path-resources button")).toBeNull();
});

it("renders the offline source as readable Markdown and removes platform citation tokens", () => {
  const rows = [
    "### m0001", "", "user", "", "> Why?", "", "### m0002", "", "assistant", "",
    "> A comparison.\uE200cite\uE202turn123search1\uE201",
    "> | Alternative | Detail |", "> | --- | ---: |",
    "> | **Module** | `A|B` and C\\|D |", "> ",
    "> ### Decision", "> ", "> > Keep the module.", "> ", "> ---", "> ",
    "> \uE200url\uE202Reference name\uE202https://example.com/reference\uE201",
    "> \uE200memcite\uE201",
    "> ```text", "> [reference:4] | literal", "> ```",
  ];
  writeFileSync(path.join(project, "conversations", "chat.md"), rows.join("\n"));
  const { doc } = openPage(build({ kind: "product", evidence: cite }), true);
  const dialog = doc.querySelector("#cite-dialog");
  dialog.showModal = vi.fn();
  doc.querySelector(".source-directory button").click();
  const body = doc.querySelector("#cite-body");
  expect([...body.querySelectorAll("th")].map(cell => cell.textContent)).toEqual(["Alternative", "Detail"]);
  expect(body.querySelector("td strong").textContent).toBe("Module");
  expect(body.querySelectorAll("td")[1].textContent).toBe("A|B and C|D");
  expect(body.querySelectorAll("td")[1].style.textAlign).toBe("right");
  expect(body.querySelector("h4").textContent).toBe("Decision");
  expect(body.querySelector("blockquote").textContent).toBe("Keep the module.");
  expect(body.querySelector("hr")).not.toBeNull();
  expect(body.querySelector(".ctx-reference").title).toBe("https://example.com/reference");
  expect(body.querySelector("pre code").textContent).toBe("[reference:4] | literal");
  expect(body.textContent).not.toMatch(/turn123search|memcite|[\uE200-\uE203]/);
});

it("builds study material, grades by topic, restores the question and reopens mistakes", () => {
  const fields = { kind: "study", items: [topic], questions: [
    { id: "recall", topic: topic.id, prompt: "Recall?", explanation: "Reason", cite },
    { id: "choice", topic: topic.id, prompt: "Choose?", explanation: "Second option", options: ["Wrong option","Right option"], correct: 1, cite },
  ] };
  const html = build(fields);
  expect(build(fields)).toBe(html);
  const page = openPage(html);
  expect(page.doc.title).toBe(base.title);
  expect(html).toContain(marker);
  page.click(/^Practice \(/);
  page.click(/^Reveal answer/);
  page.click("Mastered");
  expect(page.doc.querySelector(".quiz-top").textContent).not.toContain("Keys:");
  expect(page.doc.querySelector('[aria-keyshortcuts="ArrowRight"]')).toBeTruthy();
  page.win.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "ArrowRight" }));
  expect(page.doc.querySelector(".option-btn").getAttribute("aria-keyshortcuts")).toBe("1");
  page.win.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "1" }));
  expect(page.doc.querySelector("[aria-live]")?.textContent).toContain("Second option");
  const reopened = openPage(html);
  reopened.click("Practice Quiz");
  expect(reopened.doc.querySelector(".quiz-prompt")?.textContent).toBe("Choose?");
  reopened.click(/^Mistakes/);
  reopened.click("Review concept");
  const topicCard = reopened.doc.getElementById("topic-topic");
  expect(topicCard.scrollIntoView.mock.contexts).toContain(topicCard);
  reopened.click(/^Mistakes/);
  reopened.click(/Right option$/);
  reopened.click(/^Mistakes/);
  expect(reopened.doc.getElementById("review").textContent).toContain("No mistakes left to retry");
});

it("builds a readable concept with no quiz and routes each citation exactly once", () => {
  const html = build({ kind:"study", items:[topic] });
  const offline = openPage(html, true, true);
  const dialog = offline.doc.querySelector("dialog");
  dialog.showModal = vi.fn(() => { dialog.open = true; });
  const alias = "button[data-alias=m0002]";
  offline.doc.querySelector(alias).click();
  expect(dialog.showModal).toHaveBeenCalledOnce();
  expect(dialog.textContent).toContain("Why?");
  expect(dialog.textContent).toContain("</script><b>Evidence</b>");
  expect(dialog.querySelector("b")).toBeNull();
  expect(offline.doc.querySelector("nav")?.hidden).toBe(true);
  expect(offline.doc.querySelector("#storage-note")?.hidden).toBe(false);
  const mastery = offline.doc.querySelector("#topic-topic input[type=checkbox]");
  mastery.click();
  expect(mastery.checked).toBe(true);

  const embedded = openPage(html);
  const parent = embedded.win.parent;
  const post = vi.spyOn(parent,"postMessage").mockImplementation(() => {});
  embedded.doc.querySelector(alias).click();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type:"specleaf-cite", alias:"m0002" }, "*");
  expect(embedded.doc.querySelector("dialog")?.open).toBe(false);
  embedded.win.dispatchEvent(new embedded.win.MessageEvent("message",{ source: parent, data: { type:"specleaf-theme", theme:"dark" } }));
  expect(embedded.doc.documentElement.dataset.theme).toBe("dark");
});

it("rejects retired troubleshooting template kind", () => {
  expect(() => build({ kind: "troubleshooting", items: [{ ...topic, attempts: [
    { id: "measure", action: "Measure", observation: "Observation", conclusion: "Limit", cite },
  ] }] })).toThrow(/Unknown template/);
});

it("renders LaTeX overline, bar, underline, phantom, arrows, binom, norms, and sized bars cleanly", () => {
  const html = build({
    kind: "study",
    items: [{
      ...topic,
      body: "性质：$\\overline{\\frac{z_1}{z_2}} = \\frac{\\bar z_1}{\\bar z_2}$，下划线 $\\underline{z}$，占位 $\\overline{\\phantom z}$，配对 $f(t) \\longleftrightarrow F(\\omega)$，范数 $\\|\\frac{x}{y}\\|$，求值 $F(z)\\Big|_a^b$，二项式 $\\binom{n}{k}$，下括号 $\\underbrace{a+b}_{2}$。",
    }],
    questions: [],
  });
  const { doc } = openPage(html);
  expect(doc.querySelectorAll("math mrow.math-overline").length).toBe(2);
  expect(doc.querySelectorAll("math mrow.math-bar").length).toBe(2);
  expect(doc.querySelectorAll("math mrow.math-underline").length).toBe(1);
  expect(doc.querySelectorAll("math mphantom").length).toBe(1);
  const mainText = doc.querySelector("main")?.textContent ?? "";
  expect(mainText).toContain("⟷");
  expect(mainText).not.toContain("longleftrightarrow");
  expect(doc.querySelectorAll("math mfrac[linethickness='0']").length).toBe(1);
  expect(doc.querySelector("math munder munder")).toBeTruthy();
});

it("filters comparisons by both difference and remembered criteria", () => {
  const html = build({ kind:"comparison", options:["A","B"], items:[
    { ...topic, values:["equal","equal"] }, { id:"cost",title:"Cost",values:["Known",null],cite },
  ] });
  const {doc} = openPage(html);
  const filters = doc.querySelectorAll("label input[type=checkbox]");
  filters[0].click();
  const rows = [...doc.querySelectorAll("tbody tr")];
  expect(rows[0].hasAttribute("hidden")).toBe(true);
  expect(rows[1].textContent).toContain("Not discussed");
  filters[2].click();
  expect(openPage(html).doc.querySelectorAll("tbody tr:not([hidden])")).toHaveLength(0);
});

it("links conditional steps, restores checks and preserves the previous file on invalid input", () => {
  const html = build({ kind:"procedure", items:[
    { ...topic, expected:"Signal", branch:{ when:"If blocked", to:"check" } },
    { ...topic, id:"check", expected:"Result" },
  ] });
  const {doc} = openPage(html);
  expect(doc.querySelector("a")?.hash).toBe("#step-check");
  expect(doc.querySelector("#step-check")).toBeTruthy();
  doc.querySelector("#step-topic input[type=checkbox]").click();
  const reopened = openPage(html);
  expect(reopened.doc.querySelector("#step-topic input[type=checkbox]").checked).toBe(true);
  expect(reopened.doc.querySelector("#step-check input[type=checkbox]").checked).toBe(false);
  expect(() => build({ kind:"procedure", items:[{...topic,expected:"x",branch:{when:"y",to:"missing"}}] })).toThrow("branch target");
  expect(() => build({ kind:"study", items:[{...topic,cite:["m9999"]}] })).toThrow("Missing context");
  expect(() => build({ kind:"study", items:[{...topic,body:"é".repeat(2 * 1024 * 1024)}] })).toThrow("4 MiB");
  expect(readFileSync(path.join(project, "review.html"), "utf8")).toBe(html);
});

it("supports pivotsDefaultOpen, adaptive journey layout (flow grid vs screenshot stepper), data tables, and diagram list toggle", () => {
  const fields = {
    ...product,
    nextSteps: ["Run the physical prototype."],
    pivotsDefaultOpen: "latest",
    pivots: [
      { id: "p1", title: "Early pivot", oldAssumption: "A", painPoint: "B", decision: "C", status: "decided", cite },
      { id: "p2", title: "Latest pivot", oldAssumption: "D", painPoint: "E", decision: "F", status: "open", cite },
    ],
    journey: {
      title: "Walkthrough", subtitle: "Representative case",
      items: [
        { label: "First", note: "Step one", cite },
        { label: "Second", note: "Step two", cite },
      ],
    },
  };
  const { doc } = openPage(build(fields));
  expect(doc.querySelector("#sec-pivots .inspector-bar").hidden).toBe(false);
  expect(doc.querySelector("#sec-pivots .inspector-bar h3").textContent).toContain("Latest pivot");
  expect(doc.querySelector("#sec-pivots .pivot-compare")).not.toBeNull();
  expect(doc.querySelector("#sec-next .action-banner-lead").textContent).toContain("Run the physical prototype.");
  // Text-only journey renders horizontal flow cards with all steps visible at once.
  expect(doc.querySelectorAll("#sec-journey .journey-flow-card")).toHaveLength(2);
  expect(doc.querySelector("#sec-journey .stepper-arrows")).toBeNull();
  expect(doc.querySelector("#sec-deep table.data-table")).not.toBeNull();
  const viewToggle = doc.querySelector(".diagram-view-toggle");
  expect(viewToggle).not.toBeNull();
  viewToggle.click();
  expect(doc.querySelector(".diagram-card").classList.contains("is-list-view")).toBe(true);
  expect(doc.querySelector(".open-filter-btn")).toBeNull();
  expect(doc.querySelector(".primary-action")).toBeNull();

  // Screenshot-bearing journey uses the left-image / right-text stepper with minimal arrows.
  const imgData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXKcAAAAASUVORK5CYII=";
  mkdirSync(path.join(project, "conversations", "images"), { recursive: true });
  writeFileSync(path.join(project, "conversations", "images", "shot.png"), Buffer.from(imgData, "base64"));
  writeFileSync(path.join(project, "conversations", "chat.md"), [
    "### m0001", "", "user", "", "> Show me screen 1.", "",
    "### m0002", "", "assistant", "", "> ![Screen 1](<images/shot.png>)", "",
  ].join("\n"));
  const shotFields = {
    ...fields,
    journey: {
      title: "Visual walkthrough", subtitle: "With screenshots",
      items: [
        { label: "First", note: "Step one", screenshots: [{ source: "m0002", caption: "Screen 1" }], cite },
        { label: "Second", note: "Step two", cite },
      ],
    },
  };
  const shotPage = openPage(build(shotFields));
  expect(shotPage.doc.querySelector('#sec-journey button[data-step="01"]').textContent).toBe("First");
  expect(shotPage.doc.querySelector("#sec-journey .stepper-progress").textContent).toBe("1 / 2");
  expect(shotPage.doc.querySelector("#sec-journey .stepper-foot")).toBeNull();
  shotPage.doc.querySelector('#sec-journey button.stepper-arrow[aria-label="Next"]').click();
  expect(shotPage.doc.querySelector("#sec-journey .stepper-progress").textContent).toBe("2 / 2");
  expect(shotPage.doc.querySelector("#sec-journey .stage-description h3").textContent).toContain("Second");

  // Quadrant chart renders on-chart coordinate labels, direct point names, compact chips, and zero harsh SVG outline.
  const quadHtml = build({
    ...fields,
    matrix: {
      columns: [{ id: "a", name: "ClearChat" }, { id: "b", name: "Tool B" }],
      rows: [{ label: "Scope", values: ["Cross-AI", "Single"] }],
      xAxis: ["Single platform", "Cross-AI"],
      yAxis: ["Notes", "Living doc"],
      quadrantPoints: [
        { id: "a", name: "ClearChat", x: 85, y: 88, highlight: true, note: "Target slot" },
        { id: "b", name: "Tool B", x: 25, y: 35, note: "Legacy" },
      ],
    },
  });
  expect(quadHtml).toContain(".arch-node:focus, .arch-node:focus-visible { outline: none; }");
  expect(quadHtml).toContain(".quad-pt:focus, .quad-pt:focus-visible { outline: none; }");
  const quadPage = openPage(quadHtml);
  expect(quadPage.doc.querySelectorAll("#sec-matrix .quad-axis-lbl")).toHaveLength(4);
  expect([...quadPage.doc.querySelectorAll("#sec-matrix .quad-pt-name")].map(n => n.textContent)).toEqual(["ClearChat", "Tool B"]);
  expect(quadPage.doc.querySelector("#sec-matrix .quad-axis-key")).toBeNull();
  expect(quadPage.doc.querySelectorAll("#sec-matrix .quad-chip")).toHaveLength(2);
});

it("supports two-column study studio, persistent sidebar matrix, step-by-step reveal, SVG icons, and fixed MathML rendering", () => {
  const questions = Array.from({ length: 12 }, (_, idx) => (idx % 2 === 0
    ? {
      id: "w-" + idx,
      topic: topic.id,
      prompt: `### Step problem ${idx + 1}\n\nCompute $\\vert z-a\\vert =\\vert z-b\\vert $ and:\n\n$$G(\\omega)=\\frac{1}{${idx + 1}}$$`,
      explanation: `1. Split into two parts.\n2. Integrate term ${idx + 1}.\n3. Combine result.`,
      cite,
    }
    : {
      id: "m-" + idx,
      topic: topic.id,
      prompt: `### Choice ${idx + 1}\n\nPick one.`,
      options: ["Alpha", "Beta"],
      correct: 1,
      explanation: "Beta is right.",
      cite,
    }));
  const html = build({ kind: "study", items: [topic], questions });
  // Ensure block MathML uses `display: block math;` (not `display: block;`) so formulas never stack vertically.
  expect(html).toContain("display: block math;");
  expect(html).not.toMatch(/math\[display="block"\]\s*\{\s*display:\s*block;/);

  const { doc, click } = openPage(html);
  // Crisp inline SVG search icon (not raw Unicode ⌕).
  expect(doc.querySelector("#search-wrap .search-icon svg")).not.toBeNull();
  expect(doc.querySelector("#search-wrap").textContent).not.toContain("⌕");

  // Large question banks (>= 6) land directly in Practice Quiz with persistent left sidebar.
  expect(doc.querySelector(".study-sidebar .study-nav")).not.toBeNull();
  expect(doc.querySelector(".quiz-filter-strip")).not.toBeNull();
  expect(doc.querySelector("[data-side-stats]").textContent).toContain("0/12");

  // Verify \vert and trailing-space `$ ... $` render cleanly as MathML without literal `vert` or leaked `$`.
  const promptEl = doc.querySelector(".quiz-prompt");
  expect(promptEl.textContent).not.toContain("vert");
  expect(promptEl.textContent).not.toContain("$");
  expect(promptEl.textContent).toContain("|");
  expect(promptEl.querySelector('math[display="block"] mrow')).not.toBeNull();

  // Persistent sidebar question matrix shows all 12 items and cleaned 1-line preview (no ### or $...$).
  expect(doc.querySelector(".side-matrix-grid")).not.toBeNull();
  expect(doc.querySelectorAll(".side-matrix-cell")).toHaveLength(12);
  expect(doc.querySelector(".side-matrix-preview").textContent).toBe("#1 · Step problem 1");

  // Step-by-step reveal on a 3-step written explanation.
  click(/^Step by step/);
  expect(doc.querySelector(".quiz-feedback").textContent).toContain("Split into two parts");
  expect(doc.querySelector(".quiz-feedback").textContent).not.toContain("Combine result");
  click(/^Next step/);
  expect(doc.querySelector(".quiz-feedback").textContent).toContain("Integrate term 1");
  click("Show all steps");
  expect(doc.querySelector(".quiz-feedback").textContent).toContain("Combine result");
  click("Mastered");
  expect(doc.querySelector("[data-side-stats]").textContent).toContain("1/12");

  // Filter to MCQ only and run a 10-question sprint from All.
  click(/^MCQ \(6\)/);
  expect(doc.querySelector(".quiz-title-meta").textContent).toContain("1 / 6");
  click(/^All \(12\)/);
  click("Sprint 10");
  expect(doc.querySelector(".quiz-title-meta").textContent).toContain("1 / 10");
});

it("pairs MathML delimiters symmetrically for brackets/abs with exponents and auto-tracks quiz-backed learning paths", () => {
  const questions = Array.from({ length: 6 }, (_, idx) => ({
    id: "q-" + idx,
    topic: topic.id,
    prompt: idx === 0
      ? "Check $R=\\bigl(\\limsup_{n\\to\\infty}\\sqrt[n]{\\lvert a_n\\rvert}\\bigr)^{-1}$, $|z|^2=\\frac{1}{2}$, and $(-\\pi,\\pi]$."
      : `Question ${idx + 1}`,
    explanation: "Done.",
    cite,
  }));
  const html = build({
    kind: "study",
    items: [topic],
    questions,
    path: {
      stages: [{
        id: "s1",
        title: "Stage One",
        goal: "Master all 6 items.",
        checks: [{ id: "c1", label: "Manual check should stay hidden" }],
        topics: [topic.id],
      }],
    },
  });
  const { doc, click } = openPage(html);

  // 1. Verify MathML delimiter symmetry:
  const maths = [...doc.querySelectorAll(".quiz-prompt math")];
  expect(maths).toHaveLength(3);
  // First formula: (\limsup \sqrt[n]{|a_n|})^{-1} -> <msup> wraps entire <mrow>( ... )</mrow>, both parens stretchy="true"
  const sup0 = maths[0].querySelector("msup");
  expect(sup0).not.toBeNull();
  const baseRow0 = sup0.firstElementChild;
  expect(baseRow0.localName).toBe("mrow");
  expect(baseRow0.firstElementChild.textContent).toBe("(");
  expect(baseRow0.firstElementChild.getAttribute("stretchy")).toBe("true");
  expect(baseRow0.lastElementChild.textContent).toBe(")");
  expect(baseRow0.lastElementChild.getAttribute("stretchy")).toBe("true");
  // Inner |a_n| has matched stretchy="false" bars inside its own <mrow>
  const absBars0 = [...maths[0].querySelectorAll("mo")].filter(n => n.textContent === "|");
  expect(absBars0).toHaveLength(2);
  expect(absBars0.map(n => n.getAttribute("stretchy"))).toEqual(["false", "false"]);
  // Second formula: |z|^2 = 1/2 -> <msup> wraps <mrow>|z|</mrow>, both bars stretchy="false" (never stretched by 1/2)
  const absBars1 = [...maths[1].querySelectorAll("mo")].filter(n => n.textContent === "|");
  expect(absBars1).toHaveLength(2);
  expect(absBars1.map(n => n.getAttribute("stretchy"))).toEqual(["false", "false"]);
  expect(maths[1].querySelector("msup").firstElementChild.localName).toBe("mrow");
  // Third formula: (-\pi, \pi] -> unpaired half-open interval, both stretchy="false"
  const halfOpen = [...maths[2].querySelectorAll("mo")].filter(n => n.textContent === "(" || n.textContent === "]");
  expect(halfOpen.map(n => n.getAttribute("stretchy"))).toEqual(["false", "false"]);

  // 2. Verify quiz-backed Learning Path hides manual checklists & status dropdowns and auto-tracks quiz mastery:
  click("Reveal answer");
  click("Mastered");
  click("Learning Path");
  expect(doc.querySelector(".path-checks")).toBeNull();
  expect(doc.querySelector(".path-status-select")).toBeNull();
  expect(doc.querySelector(".path-focus-progress").textContent).toContain("1 / 6");
  expect(doc.querySelector(".path-stage-summary").textContent).toContain("1 / 6");
});
