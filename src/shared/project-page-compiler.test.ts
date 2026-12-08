// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { compileProjectPageHtml, type ProjectPageCompileOptions } from "./project-page-compiler";
import { parseProjectPageSpec, type ProjectPageSpec } from "./project-pages";

const spec: ProjectPageSpec = {
  version: 1, kind: "study", title: "Study", subtitle: "A collection", summary: "The question",
  sections: [
    { id: "steps", type: "steps", heading: "Steps", steps: [
      { title: "First", body: "Consider x.", hint: "Multiply by two.", cite: ["m0002"] },
      { title: "Second", body: "Write the result." },
    ] },
    { id: "cards", type: "cards", heading: "Cards", items: [{ title: "Model", body: "An example.", details: "More about it" }] },
    { id: "table", type: "table", heading: "Table", columns: ["Model", "Output"],
      rows: [{ cells: ["Ternary", "3"], highlight: true, cite: ["m0001"] }, { cells: ["Binary", "2"] }] },
    { id: "quiz", type: "quiz", heading: "Quiz", questions: [
      { prompt: "How many?", options: ["One", "Two"], answer: "Two", explanation: "There are two entries." },
    ] },
    { id: "timeline", type: "timeline", heading: "Timeline", items: [
      { stage: "Start", title: "Proposal", body: "Propose it.", status: "done" },
      { stage: "Next", title: "Test", body: "Test it.", status: "active" },
    ] },
    { id: "prose", type: "prose", heading: "Prose", body: "A **strong** statement with `code`.\n\nAnother paragraph.", cite: ["m0002"] },
  ],
};
const citations = {
  m0001: { title: "Chat A", excerpt: 'Original </script><script id="unsafe">attack</script>', conversationId: "private-chat", messageId: "private-message" },
  m0002: { title: "Chat B", excerpt: "Original B" },
  m9999: { title: "Unused", excerpt: "Uncited source" },
};
const options: ProjectPageCompileOptions = { citations, mode: "export" };
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
const frames: HTMLIFrameElement[] = [];

function mount(html: string) {
  const frame = document.createElement("iframe");
  frames.push(frame);
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  return { doc, view: frame.contentWindow! };
}

afterEach(() => {
  frames.splice(0).forEach(frame => frame.remove());
  localStorage.clear();
  vi.restoreAllMocks();
});

it("renders every section deterministically and runs the bundled interactions", () => {
  const html = compileProjectPageHtml(spec, options);
  expect(compileProjectPageHtml(spec, { ...options, citations: Object.fromEntries(Object.entries(citations).reverse()) })).toBe(html);
  const { doc } = mount(html);
  const $ = <T extends Element = HTMLElement>(selector: string) => doc.querySelector<T>(selector)!;
  expect(Array.from(doc.querySelectorAll("section")).map(node => node.dataset.type)).toEqual(["steps", "cards", "table", "quiz", "timeline", "prose"]);
  expect($("[data-type=prose] strong").textContent).toBe("strong");
  expect($("[data-type=prose] code").textContent).toBe("code");
  expect($("[data-type=cards] details").textContent).toContain("More about it");
  expect($("tr.marked").textContent).toContain("Ternary");
  expect($("[data-step] details").textContent).toContain("Multiply by two.");

  $("[data-steps=open]").click();
  expect(doc.querySelectorAll("[data-step][open]")).toHaveLength(2);
  $("[data-steps=close]").click();
  expect(doc.querySelectorAll("[data-step][open]")).toHaveLength(0);
  const filter = $<HTMLInputElement>("[data-filter]");
  filter.value = "bin";
  filter.dispatchEvent(new Event("input", { bubbles: true }));
  expect($<HTMLTableRowElement>("tr.marked").hidden).toBe(true);
  expect($<HTMLTableRowElement>("tbody tr:last-child").hidden).toBe(false);
  $(".timeline li:last-child input").click();
  expect($<HTMLProgressElement>("progress").value).toBe(2);
  $("[data-option='0']").click();
  expect($("output").textContent).toBe("Try again");
  $("[data-option='1']").click();
  expect($("output").textContent).toBe("Correct");
  expect($<HTMLDetailsElement>(".quiz details").open).toBe(true);
  const { doc: reopened } = mount(html);
  expect(reopened.querySelector("output")?.textContent).toBe("Correct");
  $("#theme").click();
  expect(doc.documentElement.dataset.theme).toBe("dark");
});

it("strips external elements and active attributes, while keeping Canvas, SVG and isolated scripts", () => {
  const html = compileProjectPageHtml({ ...spec, interactiveDemo: {
    title: "Wave", caption: "Move the slider.",
    html: '<div onclick="bad()" style="color:var(--text)"><canvas id="wave"></canvas><input type="range">' +
      '<svg viewBox="0 0 10 10"><rect id="shape" width="10"/><use href="#shape"/><use href="https://evil.example/image#shape"/></svg>' +
      '<img src=https://evil.example/image><script src="https://evil.example/script"></script><script>bad()</script>' +
      '<link href=https://evil.example/css rel=stylesheet><iframe src=https://evil.example/frame></iframe>' +
      '<style>@import "https://evil.example/css";</style><style>p{color:var(--accent)}</style></div>',
    script: 'document.getElementById("wave").height = 100; throw Error("</script><script id=unsafe>");',
  } }, options);
  const demo = parse(html).querySelector("iframe")!;
  expect(demo.getAttribute("sandbox")).toBe("allow-scripts");
  expect(demo.getAttribute("referrerpolicy")).toBe("no-referrer");
  const source = demo.getAttribute("srcdoc")!;
  const sandbox = parse(source);
  expect(sandbox.querySelector("canvas#wave")).not.toBeNull();
  expect(sandbox.querySelector("svg use")?.getAttribute("href")).toBe("#shape");
  expect(sandbox.querySelectorAll("svg use[href]")).toHaveLength(1);
  expect(sandbox.querySelector("[onclick], script[src], link, iframe, img, #unsafe")).toBeNull();
  expect(sandbox.querySelector("[style]")?.getAttribute("style")).toBe("color:var(--text)");
  expect(source).toContain("p{color:var(--accent)}");
  expect(source).toContain("try {");
  expect(source).not.toContain("evil.example");
  expect(source).toContain("default-src 'none'");
  const { doc: runningDemo } = mount(source);
  expect(runningDemo.querySelector("canvas")?.height).toBe(100);
  expect(runningDemo.querySelector<HTMLElement>("#demo-failure")?.hidden).toBe(false);
});

it("routes sandbox citations and theme changes, exports excerpts as text, and strips citation data when redacted", () => {
  const exported = compileProjectPageHtml(spec, options);
  const parsed = parse(exported);
  expect(parsed.querySelector("#unsafe")).toBeNull();
  const island = parsed.querySelector("#specleaf-data")!.textContent!;
  expect(island).not.toContain("</script>");
  expect(JSON.parse(island).citations.m0001.excerpt).toBe(citations.m0001.excerpt);
  expect(exported).not.toMatch(/private-(chat|message)|Uncited source/u);
  expect(Array.from(parsed.querySelectorAll("[data-specleaf-cite]")).map(node => node.textContent)).toEqual(["[1]", "[2]", "[1]"]);
  const { doc } = mount(exported);
  const drawer = doc.querySelector("dialog")!;
  drawer.showModal = () => { drawer.open = true; };
  drawer.close = () => { drawer.open = false; };
  doc.querySelector<HTMLElement>('[data-specleaf-cite="m0001"]')!.click();
  expect(drawer.open).toBe(true);
  expect(doc.querySelector("#excerpt")?.textContent).toBe(citations.m0001.excerpt);
  doc.querySelector<HTMLElement>("#close-citation")!.click();
  expect(drawer.open).toBe(false);

  const sandbox = compileProjectPageHtml(spec, { ...options, mode: "sandbox", includeExcerpts: false });
  expect(sandbox).not.toMatch(/<dialog|Original B|Chat B/u);
  const preview = mount(sandbox);
  const parentView = preview.view.parent;
  const post = vi.spyOn(parentView, "postMessage").mockImplementation(() => {});
  preview.doc.querySelector<HTMLElement>("[data-specleaf-cite]")!.click();
  expect(post).toHaveBeenCalledWith({ type: "specleaf-cite", alias: "m0002" }, "*");
  preview.view.dispatchEvent(new MessageEvent("message", { data: { type: "specleaf-theme", theme: "dark" }, source: parentView }));
  expect(preview.doc.documentElement.dataset.theme).toBe("dark");
  preview.view.onerror?.("A problem", "", 1, 1, new Error("A problem"));
  expect(post).toHaveBeenCalledWith({ type: "specleaf-page-error", message: "A problem" }, "*");

  const redacted = compileProjectPageHtml(spec, { ...options, includeExcerpts: false });
  expect(parse(redacted).querySelector("[data-specleaf-cite], dialog")).toBeNull();
  expect(redacted).not.toMatch(/Original|private-chat|m000[12]/u);
});

it("checks the exact JSON schema, including section IDs, quiz options, and demo size", () => {
  expect(parseProjectPageSpec("```json\n" + JSON.stringify(spec) + "\n```")).toEqual(spec);
  for (const input of [
    { ...spec, kind: "auto" },
    { ...spec, unexpected: true },
    { ...spec, sections: [...spec.sections, spec.sections[0]] },
    { ...spec, sections: [{ type: "table", id: "table", heading: "Table", columns: ["One"], rows: [{ cells: [] }] }] },
    { ...spec, sections: [{ type: "quiz", id: "quiz", heading: "Quiz", questions: [{ prompt: "?", options: ["a"], answer: "b", explanation: "" }] }] },
    { ...spec, interactiveDemo: { title: "too long", html: "x".repeat(24_000) } },
  ]) expect(parseProjectPageSpec(JSON.stringify(input))).toBeUndefined();
});
