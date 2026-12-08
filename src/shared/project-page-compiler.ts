import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import type { ProjectPageSection, ProjectPageSpec } from "./project-pages";

export interface ProjectPageCompileOptions {
  citations: Record<string, { title: string; excerpt: string; conversationId?: string; messageId?: string }>;
  mode: "sandbox" | "export";
  includeExcerpts?: boolean;
  zh?: boolean;
  theme?: "light" | "dark";
}

const escape = (text: string) => text.replace(/[&<>"']/gu, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const json = (value: unknown) => JSON.stringify(value).replace(/</gu, "\\u003c");
const inline = (text: string) => text.split(/(`[^`\r\n]+`|\*\*[^*\r\n]+\*\*)/gu).map((part, i) =>
  i % 2 === 0 ? escape(part) : part.startsWith("`") ? `<code>${escape(part.slice(1, -1))}</code>` : `<strong>${escape(part.slice(2, -2))}</strong>`).join("");
const paragraphs = (text: string) => text.trim().split(/\r?\n[ \t]*\r?\n/gu).filter(Boolean)
  .map(part => `<p>${inline(part).replace(/\r?\n/gu, "<br>")}</p>`).join("");

const theme = `
:root{color-scheme:light;--accent:#0F766E;--surface:#fff;--bg:#f1f7f6;--text:#172e2c;--muted:#506963;--border:#ccded9;--soft:#e0f2ef;--wrong:#a12d42}
:root[data-theme=dark]{color-scheme:dark;--accent:#14B8A6;--surface:#122322;--bg:#0b1817;--text:#ecf7f5;--muted:#a2bfba;--border:#2e4844;--soft:#1c3733;--wrong:#ff9aab}`;
const styles = `${theme}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:1rem/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:58rem;margin:auto;padding:clamp(1rem,4vw,3.2rem)}header{position:relative;padding:2.25rem 0 1.4rem;border-bottom:1px solid var(--border)}
h1,h2,h3,p{margin:0 0 .65em}h1{font-size:clamp(2rem,5vw,3.7rem);line-height:1.12;letter-spacing:-.035em}h2{line-height:1.25}h3{font-size:1.05rem}
header p{max-width:70ch}.subtitle,.muted,figcaption{color:var(--muted)}.theme{position:absolute;right:0;top:-.7rem}
section,figure{margin:1.25rem 0;padding:clamp(.85rem,3vw,1.5rem);border:1px solid var(--border);border-radius:1.1rem;background:var(--surface)}
button,input{font:inherit;color:inherit}button,input[type=search]{padding:.3rem .65rem;border:1px solid var(--border);border-radius:.5rem;background:var(--surface)}
button,summary,label:has(input[type=checkbox]){cursor:pointer}button:hover,button[aria-pressed=true]{border-color:var(--accent);background:var(--soft)}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}summary{font-weight:650}details>div{margin:.6rem 0 0}details p:last-child{margin-bottom:0}
.toolbar,.options{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .75rem}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:.75rem}
.steps>li,.cards>article,.quiz>article,.timeline>li{padding:.75rem;border:1px solid var(--border);border-radius:.65rem}
.steps,.timeline{display:grid;gap:.55rem;padding-inline-start:1.6rem}.steps li::marker{color:var(--accent);font-weight:700}
.badge{color:var(--accent);font-size:.85rem}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;text-align:start}
td,th{padding:.45rem .7rem;border-bottom:1px solid var(--border);vertical-align:top}th{color:var(--accent)}tr.marked{background:var(--soft)}
.quiz{display:grid;gap:.65rem}.quiz output{display:block;color:var(--accent);font-weight:650}.quiz output[data-wrong]{color:var(--wrong)}
progress{width:100%;accent-color:var(--accent)}code{padding:.08rem .28rem;border-radius:.3rem;background:var(--soft)}
.cite{font-size:.72rem;padding:.03rem .22rem;margin-inline:.18rem;color:var(--accent);vertical-align:super;line-height:1.2}
iframe{display:block;width:100%;height:clamp(15rem,45vh,28rem);border:1px solid var(--border);border-radius:.65rem;margin-top:.75rem}
dialog{position:fixed;inset:auto 0 0;width:min(100%,58rem);max-height:50vh;margin:auto;padding:1.25rem;border:1px solid var(--border);border-radius:1rem 1rem 0 0;background:var(--surface);color:var(--text)}
dialog::backdrop{background:#0006}#excerpt{white-space:pre-wrap;margin:1rem 0 0}[hidden]{display:none!important}`;

const elements = new Set(`div span p br hr strong em b i small code pre h2 h3 h4 header footer section article figure figcaption
  ul ol li dl dt dd table thead tbody tr th td details summary button label input output select option textarea canvas
  svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan marker pattern clipPath mask
  linearGradient radialGradient stop style`.split(/\s+/u));
const attributes = new Set(`id class style title role tabindex width height type value for placeholder min max step checked open disabled selected
  viewBox preserveAspectRatio x y x1 y1 x2 y2 dx dy cx cy r rx ry d points transform fill fill-opacity fill-rule
  stroke stroke-width stroke-opacity stroke-dasharray stroke-linecap stroke-linejoin opacity text-anchor dominant-baseline
  font-size font-weight marker-start marker-end marker-mid markerWidth markerHeight refX refY orient clip-path mask
  gradientUnits gradientTransform offset stop-color stop-opacity patternUnits patternTransform`.split(/\s+/u));
const safeCss = (value: string) => !/[\\<&@]|\b(?:url|(?:-webkit-)?image-set|expression)\s*\(/iu.test(value.replace(/\/\*[\s\S]*?\*\//gu, ""));
const fragment = /^#[\w:.-]+$/u;
const paintReference = /^url\(#[\w:.-]+\)$/u;
const svgReferences = new Set(["fill", "stroke", "marker-start", "marker-end", "marker-mid", "clip-path", "mask"]);
const voidElements = new Set(["br", "hr", "input"]);

function sanitizeDemo(html: string) {
  const render = (node: DefaultTreeAdapterMap["childNode"], depth: number): string => {
    if (depth > 80) return "";
    if ("value" in node) return escape(node.value);
    if (!("tagName" in node) || !elements.has(node.tagName)) return "";
    const { tagName, attrs, childNodes } = node;
    if (tagName === "style") {
      const css = childNodes.map(child => "value" in child ? child.value : "").join("");
      return safeCss(css) ? `<style>${css}</style>` : "";
    }
    const props = attrs.filter(({ name, value, prefix }) => {
      if ((name === "href") && tagName === "use") return fragment.test(value);
      if (prefix || !(attributes.has(name) || /^(?:aria|data)-[\w-]+$/u.test(name))) return false;
      if (name === "type" && tagName === "input") return /^(?:button|checkbox|radio|range|number|text|color)$/u.test(value);
      if (name === "style" || svgReferences.has(name)) return safeCss(value) || svgReferences.has(name) && paintReference.test(value);
      return true;
    }).map(({ name, value }) => ` ${name}="${escape(value)}"`).join("");
    return `<${tagName}${props}>${voidElements.has(tagName) ? "" : childNodes.map(child => render(child, depth + 1)).join("") + `</${tagName}>`}`;
  };
  return parseFragment(html).childNodes.map(node => render(node, 0)).join("");
}

const demoRuntime = String.raw`
const root = document.documentElement, failure = document.getElementById("demo-failure");
const failed = () => { failure.hidden = false; };
addEventListener("error", failed);
addEventListener("unhandledrejection", failed);
addEventListener("message", event => {
  if (event.source === parent && event.data?.type === "specleaf-theme" && ["light","dark"].includes(event.data.theme)) root.dataset.theme = event.data.theme;
});`;

function compileDemo(demo: NonNullable<ProjectPageSpec["interactiveDemo"]>, initialTheme: string, zh: boolean) {
  const script = demo.script?.replace(/<\/script/giu, "<\\/script");
  const doc = `<!doctype html><html data-theme="${initialTheme}" lang="${zh ? "zh-CN" : "en"}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>${theme}html{background:var(--surface);color:var(--text)}body{margin:1rem;font:1rem system-ui,sans-serif}canvas,svg{max-width:100%}</style>
</head><body><div id="demo-root">${sanitizeDemo(demo.html)}</div><p id="demo-failure" hidden>${zh ? "此演示未能运行。" : "This demo could not run."}</p>
<script>${demoRuntime}</script>${script ? `<script>{const reportError = () => { document.getElementById("demo-failure").hidden = false; }; try {\n${script}\n} catch { reportError(); }}</script>` : ""}</body></html>`;
  return `<figure><h2>${escape(demo.title)}</h2>${demo.caption ? `<figcaption>${inline(demo.caption)}</figcaption>` : ""}
<iframe id="demo" title="${escape(demo.title)}" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escape(doc)}"></iframe></figure>`;
}

function renderSections(spec: ProjectPageSpec, zh: boolean, cite: (aliases?: string[]) => string) {
  return spec.sections.map((section, index) => `<section data-section="${escape(section.id)}" data-type="${section.type}" aria-labelledby="section-${index}">
<h2 id="section-${index}">${escape(section.heading)}</h2>${renderSection(section, index, zh, cite)}</section>`).join("\n");
}

function renderSection(section: ProjectPageSection, index: number, zh: boolean, cite: (aliases?: string[]) => string) {
  switch (section.type) {
    case "steps": return `${paragraphs(section.intro ?? "")}
<div class="toolbar"><button data-steps="open">${zh ? "全部展开" : "Expand all"}</button><button data-steps="close">${zh ? "全部折叠" : "Collapse all"}</button></div>
<ol class="steps">${section.steps.map((step, i) => `<li><details data-step${i === 0 ? " open" : ""}><summary>${escape(step.title)}</summary>
<div>${paragraphs(step.body)}${step.hint ? `<details><summary>${zh ? "查看提示" : "Show hint"}</summary>${paragraphs(step.hint)}</details>` : ""}
</div></details>${cite(step.cite)}</li>`).join("")}</ol>`;
    case "cards": return `<div class="cards">${section.items.map(item => `<article>
${item.badge ? `<span class="badge">${escape(item.badge)}</span>` : ""}<h3>${escape(item.title)}${cite(item.cite)}</h3>${paragraphs(item.body)}
${item.details ? `<details><summary>${zh ? "查看详情" : "Show details"}</summary><div>${paragraphs(item.details)}</div></details>` : ""}</article>`).join("")}</div>`;
    case "table": return `<div class="toolbar"><input type="search" data-filter aria-label="${zh ? "筛选表格" : "Filter table"}" placeholder="${zh ? "筛选表格…" : "Filter table…"}"></div>
<div class="scroll"><table><thead><tr>${section.columns.map(column => `<th scope="col">${escape(column)}</th>`).join("")}</tr></thead><tbody>
${section.rows.map(row => `<tr${row.highlight ? ' class="marked"' : ""}>${row.cells.map((cell, i) => `<td>${inline(cell)}${i === row.cells.length - 1 ? cite(row.cite) : ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    case "quiz": return `<div class="quiz">${section.questions.map((question, i) => `<article data-question="${index}-${i}" data-answer="${question.options?.indexOf(question.answer) ?? -1}">
<h3>${inline(question.prompt)}${cite(question.cite)}</h3>${question.options ? `<div class="options">${question.options.map((option, choice) =>
      `<button data-option="${choice}" aria-pressed="false">${escape(option)}</button>`).join("")}</div><output aria-live="polite"></output>` : ""}
<details><summary>${zh ? "翻看答案与解析" : "Reveal answer and explanation"}</summary><div><p><strong>${inline(question.answer)}</strong></p>${paragraphs(question.explanation)}</div></details></article>`).join("")}</div>`;
    case "timeline": return `<progress aria-label="${zh ? "时间线进度" : "Timeline progress"}" max="${section.items.length}" value="${section.items.filter(item => item.status === "done").length}"></progress>
<ol class="timeline">${section.items.map(item => `<li><label><input type="checkbox"${item.status === "done" ? " checked" : ""}> <span class="badge">${escape(item.stage)}</span> <strong>${escape(item.title)}</strong></label>${cite(item.cite)}
${item.status === "active" ? ` <span class="muted">(${zh ? "当前阶段" : "Current stage"})</span>` : ""}${paragraphs(item.body)}</li>`).join("")}</ol>`;
    case "prose": return paragraphs(section.body) + cite(section.cite);
  }
}

const runtime = String.raw`
(() => {
  const root = document.documentElement;
  const { mode, citations, quizKey } = JSON.parse(document.getElementById("specleaf-data").textContent);
  const zh = root.lang === "zh-CN";
  const put = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  const get = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const theme = name => {
    root.dataset.theme = name;
    document.getElementById("demo")?.contentWindow?.postMessage({ type: "specleaf-theme", theme: name }, "*");
  };
  const score = (question, option) => {
    const correct = option.dataset.option === question.dataset.answer;
    const output = question.querySelector("output");
    output.toggleAttribute("data-wrong", !correct);
    output.textContent = correct ? (zh ? "答对了" : "Correct") : (zh ? "再试一次" : "Try again");
    question.querySelector("details").open = true;
    question.querySelectorAll("[data-option]").forEach(btn => btn.setAttribute("aria-pressed", String(btn === option)));
  };
  if (mode === "sandbox") {
    addEventListener("message", event => {
      if (event.source === parent && event.data?.type === "specleaf-theme" && ["light", "dark"].includes(event.data.theme)) theme(event.data.theme);
    });
    window.onerror = message => { parent.postMessage({ type: "specleaf-page-error", message: String(message).slice(0, 250) }, "*"); };
  }
  document.getElementById("demo")?.addEventListener("load", () => theme(root.dataset.theme));
  document.querySelectorAll("[data-question]").forEach(question => {
    const saved = get(quizKey + ":" + question.dataset.question);
    const option = Array.from(question.querySelectorAll("[data-option]")).find(btn => btn.dataset.option === saved);
    if (option) score(question, option);
  });
  document.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "theme") theme(root.dataset.theme === "dark" ? "light" : "dark");
    if (button.id === "close-citation") document.getElementById("citation-drawer").close();
    if (button.dataset.steps) button.closest("section").querySelectorAll("[data-step]").forEach(step => { step.open = button.dataset.steps === "open"; });
    if (button.dataset.option !== undefined) {
      const question = button.closest("[data-question]");
      score(question, button);
      put(quizKey + ":" + question.dataset.question, button.dataset.option);
    }
    const alias = button.dataset.specleafCite;
    if (!alias || !Object.hasOwn(citations, alias)) return;
    if (mode === "sandbox") {
      parent.postMessage({ type: "specleaf-cite", alias }, "*");
    } else {
      const dialog = document.getElementById("citation-drawer");
      document.getElementById("citation-title").textContent = citations[alias].title;
      document.getElementById("excerpt").textContent = citations[alias].excerpt;
      if (!dialog.open) dialog.showModal();
    }
  });
  document.addEventListener("input", ({target}) => {
    if (!target.matches("[data-filter]")) return;
    const term = target.value.trim().toLocaleLowerCase();
    target.closest("section").querySelectorAll("tbody tr").forEach(row => {
      row.hidden = !Array.from(row.cells).map(cell => cell.textContent).join(" ").toLocaleLowerCase().includes(term);
    });
  });
  document.addEventListener("change", ({target}) => {
    if (!target.matches(".timeline input")) return;
    const section = target.closest("section");
    section.querySelector("progress").value = section.querySelectorAll("input:checked").length;
  });
})();`;

export function compileProjectPageHtml(spec: ProjectPageSpec, { citations, mode, includeExcerpts = true, zh = false,
  theme: initialTheme = "light" }: ProjectPageCompileOptions): string {
  const excerpts = mode === "export" && includeExcerpts;
  const entries = new Map<string, number>();
  const cite = (aliases?: string[]) => (mode === "sandbox" || excerpts) ? [...new Set(aliases)].map(alias => {
    if (!/^m\d{4,12}$/u.test(alias) || !Object.hasOwn(citations, alias)) return "";
    if (!entries.has(alias)) entries.set(alias, entries.size + 1);
    const label = entries.get(alias)!;
    return `<button class="cite" type="button" data-specleaf-cite="${alias}" aria-label="${zh ? "来源" : "Source"} ${label}">[${label}]</button>`;
  }).join("") : "";
  const sections = renderSections(spec, zh, cite);
  const quiz = spec.sections.filter(section => section.type === "quiz").map(section => [section.id, section.questions.map(({prompt, options, answer}) => [prompt, options, answer])]);
  // A stable key keeps progress for equivalent quizzes while avoiding cross-page answer collisions.
  let hash = 2166136261;
  for (const char of JSON.stringify([spec.title, quiz])) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  const data = json({ mode, quizKey: `specleaf-quiz:${(hash >>> 0).toString(36)}`,
    citations: Object.fromEntries([...entries.keys()].map(alias => [alias, excerpts
      ? { title: citations[alias].title, excerpt: citations[alias].excerpt } : true])),
  });
  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}" data-theme="${initialTheme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src about:; form-action 'none'; base-uri 'none'">
<title>${escape(spec.title)}</title><style>${styles}</style></head>
<body><main><header><button class="theme" id="theme" type="button">${zh ? "浅色 / 深色" : "Light / dark"}</button><h1>${escape(spec.title)}</h1>
${spec.subtitle ? `<p class="subtitle">${inline(spec.subtitle)}</p>` : ""}${paragraphs(spec.summary)}</header>
${sections}${spec.interactiveDemo ? compileDemo(spec.interactiveDemo, initialTheme, zh) : ""}</main>
${excerpts && entries.size ? `<dialog id="citation-drawer" aria-labelledby="citation-title"><button id="close-citation" type="button">${zh ? "关闭" : "Close"}</button>
<h2 id="citation-title"></h2><p id="excerpt"></p></dialog>` : ""}
<script id="specleaf-data" type="application/json">${data}</script>
<script>${runtime}</script></body></html>`;
}
