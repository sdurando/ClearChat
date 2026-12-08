import { readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import path from "node:path";
import process from "node:process";
import { URL } from "node:url";

const PAGE_LIMIT = 4 * 1024 * 1024;
const CONTEXT_CHAR_LIMIT = 6000;
const LEARN_STATUSES = ["planned", "next", "taught", "practiced", "verified", "retained"];
const citationPurposes = {
  attempt: ["作答或尝试", "Attempt"],
  observation: ["观察结果", "Observation"],
  decision: ["确认或决定", "Decision"],
  clarification: ["澄清", "Clarification"],
};
const localImageName = /^images\/[a-z\d][a-z\d._-]*\.(png|jpe?g|gif|webp)$/i;
const markdownImage = /!\[(?:\\.|[^\]\\])*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\s*\)/g;

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

function string(value, field) {
  requireValue(typeof value === "string" && value.trim(), "Missing text: " + field);
}

function list(value, field, minimum = 1) {
  requireValue(Array.isArray(value) && value.length >= minimum, "Invalid list: " + field);
  return value;
}

function records(rows, name, minimum = 1) {
  const ids = new Set();
  for (const row of list(rows, name, minimum)) {
    requireValue(typeof row?.id === "string" && /^[a-z0-9][a-z0-9_-]*$/i.test(row.id) && !ids.has(row.id),
      "Invalid or duplicate ID in " + name);
    ids.add(row.id);
  }
  return ids;
}

function validateGraph(graph, itemIds, cite) {
  requireValue(graph && typeof graph === "object" && !Array.isArray(graph), "Invalid graph");
  if (graph.title !== undefined) string(graph.title, "graph.title");
  const nodeIds = records(graph.nodes, "graph.nodes", 0);
  for (const node of graph.nodes) {
    string(node.label, "graph.nodes.label");
    if (node.summary !== undefined) string(node.summary, "graph.nodes.summary");
    if (node.layer !== undefined) requireValue(Number.isFinite(node.layer), "Invalid graph layer");
    if (node.topic !== undefined) requireValue(itemIds.has(node.topic), "Unknown graph topic");
    if (node.cite !== undefined) cite(node.cite, "graph.nodes.cite");
  }
  for (const edge of list(graph.edges, "graph.edges", 0)) {
    requireValue(nodeIds.has(edge?.from) && nodeIds.has(edge?.to), "Unknown graph edge endpoint");
    if (edge.label !== undefined) string(edge.label, "graph.edges.label");
  }
}

function validateProduct(data, cite) {
  const array = (check, minimum = 0) => (value, field) =>
    list(value, field, minimum).forEach((entry, index) => check(entry, field + "[" + index + "]"));
  const object = (required, optional = {}) => (value, field) => {
    requireValue(value && typeof value === "object" && !Array.isArray(value), "Invalid object: " + field);
    for (const [key, check] of Object.entries(required)) check(value[key], field + "." + key);
    for (const [key, check] of Object.entries(optional)) {
      if (value[key] !== undefined) check(value[key], field + "." + key);
    }
  };
  const identified = check => (value, field) => {
    records(value, field, 0);
    array(check)(value, field);
  };
  const enumValue = choices => (value, field) =>
    requireValue(choices.includes(value), "Invalid value: " + field);
  const number = (min, max = Infinity) => (value, field) =>
    requireValue(Number.isFinite(value) && value >= min && value <= max, "Invalid number: " + field);
  const boolean = (value, field) => requireValue(typeof value === "boolean", "Invalid boolean: " + field);
  const cell = (value, field) => {
    if (value !== null && !Number.isFinite(value)) string(value, field);
  };
  const stringList = array(string);
  const status = {
    status: enumValue(["live", "decided", "open", "rejected"]),
    statusText: string,
  };
  // The renderer accepts both spellings for item citations.
  const citations = { cite, cites: cite };
  const heading = { title: string, subtitle: string };
  const sections = ["sec-anchors", "sec-pivots", "sec-next", "sec-arch", "sec-matrix", "sec-deep", "sec-tensions", "sec-journey"];
  const disclosures = ["sec-arch", "sec-matrix", "sec-deep", "sec-tensions", "sec-journey"];
  const option = object({ label: string }, { summary: string, points: stringList });
  const axis = (value, field) => {
    requireValue(list(value, field, 2).length === 2, "Expected two axis labels: " + field);
    stringList(value, field);
  };
  const width = (rows, key, count, field) => rows.forEach((row, index) =>
    requireValue(row[key].length === count, "Wrong number of cells: " + field + "[" + index + "]." + key));
  const chartItem = { note: string, ...citations };
  const preview = (value, field) => {
    object({ x: number(0, 100), y: number(0, 100), width: number(1, 100), height: number(1, 100) })(value, field);
    requireValue(value.x + value.width <= 100 && value.y + value.height <= 100, "Preview extends beyond the screenshot: " + field);
  };
  const screenshots = array(object({
    source(value, field) { cite([value], field); },
    caption: string,
  }, {
    index: (value, field) => requireValue(Number.isSafeInteger(value) && value >= 0, "Invalid image index: " + field),
    preview,
  }), 1);
  const version = object({ label: string, summary: string }, { screenshots, ...citations });
  const stage = object({ label: string }, {
    pct: number(0, 100), value: number(0), unit: string, tag: string, screenshots,
    flow: array(object({ label: string }, { detail: string }), 2), ...chartItem,
  });
  const changeSet = object({ title: string, items: array(object({
    label: string, before: string, after: string,
  }, citations), 1) }, citations);
  const blocks = {
    barChart: object({ title: string, unit: string, bars: array(object(
      { label: string, value: number(0) }, { waitValue: number(0), tag: string, ...chartItem },
    ), 1) }, { activeLabel: string, waitLabel: string }),
    columnChart: object({ title: string, unit: string, items: array(object(
      { label: string, value: number(0) }, { highlight: boolean, ...chartItem },
    ), 1) }),
    stages: object({ items: array(stage, 1) }, { title: string, interactive: boolean }),
    changeSet,
    table(value, field) {
      object({ headers: array(string, 1), rows: array(object({ cells: array(cell, 1) }, citations)) },
        { title: string })(value, field);
      width(value.rows, "cells", value.headers.length, field + ".rows");
    },
    cards: object({ items: array(object({ title: string }, {
      badge: string, body: string, bullets: stringList, ...status, ...citations,
    }), 1) }, { title: string }),
    checklist: object({
      id: string,
      items: identified(object({ label: string }, chartItem)),
    }, { title: string, collapsed: boolean }),
    practice: object({ id: string, title: string, prompt: string, answer: string, criteria: array(string, 1) }, citations),
    versionCompare: object({ title: string, before: version, after: version }, citations),
    decisionLedger: object({ title: string, items: array(object({
      title: string, choice: string, alternative: string, reason: string,
    }, { revisit: string, ...status, ...citations }), 1) }, citations),
  };
  object({}, {
    subtitle: string, subtitleCite: cite, introCite: cite, badges: stringList, evidence: cite, nextSteps: array(string, 1),
    primaryAction: object({ label: string, section: enumValue(sections) }, { tabId: string, blockId: string, intent: enumValue(["practice"]) }),
    collapsedSections: array(enumValue(disclosures)),
    sectionOrder: array(enumValue(sections), 1),
    sectionLabels: object({}, Object.fromEntries(sections.map(section => [section, string]))),
    anchorsTitle: string, pivotsTitle: string, tensionsTitle: string,
    pivotsDefaultOpen: enumValue(["none", "first", "latest"]),
    journey: object({ title: string, items: array(stage, 2) }, { subtitle: string }),
    anchors: array(object({ label: string, title: string }, { bullets: stringList, body: string, ...status, ...citations })),
    architecture(value, field) {
      object({
        nodes: identified(object({ label: string }, {
          sub: string, layer: number(-Infinity), summary: string, details: stringList, ...status, ...citations,
        })),
        edges: array(object({ from: string, to: string }, { label: string, style: enumValue(["solid", "dashed"]), ...citations })),
      }, {
        ...heading, legend: object({}, { solid: string, dashed: string }),
        routes: identified(object({ label: string, nodes: array(string, 2) }, { changes: changeSet })),
      })(value, field);
      const ids = new Set(value.nodes.map(node => node.id));
      value.edges.forEach((edge, index) => requireValue(ids.has(edge.from) && ids.has(edge.to),
        "Unknown edge endpoint: " + field + ".edges[" + index + "]"));
      for (const route of value.routes ?? []) {
        const routeIds = new Set(route.nodes);
        requireValue(routeIds.size === route.nodes.length && route.nodes.every(id => ids.has(id)),
          "Invalid path nodes: " + field + ".routes." + route.id);
        const connected = new Set(value.edges.filter(edge => routeIds.has(edge.from) && routeIds.has(edge.to))
          .flatMap(edge => [edge.from, edge.to]));
        requireValue(route.nodes.every(id => connected.has(id)), "Isolated path node: " + field + ".routes." + route.id);
      }
    },
    pivots: identified(object({ title: string, oldAssumption: string, painPoint: string, decision: string }, {
      step: string, takeaway: string, detour: object({ label: string, note: string }, citations), ...status, ...citations,
    })),
    matrix(value, field) {
      object({
        columns: identified(object({ name: string })),
        rows: array(object({ label: string, values: array(cell) }, citations)),
      }, {
        ...heading, xAxis: axis, yAxis: axis,
        quadrantPoints: identified(object({ name: string, x: number(0, 100), y: number(0, 100) }, {
          highlight: boolean, note: string, ...citations,
        })),
        callouts: array(object({ title: string, body: string }, citations)),
      })(value, field);
      width(value.rows, "values", value.columns.length, field + ".rows");
    },
    deepDives: object({ tabs: identified((tab, field) => {
      object({
        label: string,
        blocks: array((block, blockField) => {
          requireValue(typeof block?.type === "string" && Object.hasOwn(blocks, block.type), "Unknown block type: " + blockField);
          blocks[block.type](block, blockField);
        }),
      }, { summary: string, ...citations })(tab, field);
      records(tab.blocks.filter(block => block.id !== undefined), field + ".blocks with IDs", 0);
    }) }, { title: string }),
    tensions: identified(object({ title: string, optionA: option, optionB: option }, {
      verdict: string, ...status, ...citations,
    })),
  })(data, "product");

  const hasMatrix = (data.matrix?.columns.length && data.matrix.rows.length) || data.matrix?.quadrantPoints?.length;
  const available = [data.anchors?.length, data.pivots?.length, data.nextSteps?.length,
    data.architecture?.nodes.length, hasMatrix,
    data.deepDives?.tabs.some(tab => tab.summary || tab.blocks.length), data.tensions?.length, data.journey?.items.length];
  if (data.sectionOrder) {
    requireValue(new Set(data.sectionOrder).size === data.sectionOrder.length, "Duplicate section in sectionOrder");
    requireValue(data.sectionOrder.every(section => available[sections.indexOf(section)]), "sectionOrder targets an empty section");
  }
  requireValue(data.subtitle || data.evidence?.length || available.some(Boolean), "Product page has no content beyond the title");
  const action = data.primaryAction;
  if (!action) return;
  requireValue(available[sections.indexOf(action.section)], "Primary action section has no content");
  if (action.tabId !== undefined || action.blockId !== undefined || action.intent === "practice") {
    const tab = action.section === "sec-deep" && data.deepDives.tabs.find(item => item.id === action.tabId);
    requireValue(tab, "Primary action targets an unknown topic tab");
    requireValue(tab.summary || tab.blocks.length, "Primary action topic tab has no content");
    const block = tab.blocks.find(item => item.id === action.blockId && action.blockId !== undefined);
    if (action.blockId !== undefined) {
      requireValue(block, "Primary action targets an unknown topic block");
    }
    if (action.intent === "practice") {
      requireValue(block?.type === "practice", "Primary practice action must target a practice block");
    }
  }
}

function validate(data) {
  string(data?.title, "title");
  requireValue(["study", "comparison", "procedure", "product"].includes(data.kind), "Unknown template");
  requireValue(["zh", "en"].includes(data.lang ?? "zh"), "Unsupported control language");
  if (data.pageId !== undefined) {
    requireValue(typeof data.pageId === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(data.pageId), "Invalid pageId");
  }
  const aliases = new Set();
  function cite(values, field = "cite") {
    for (const alias of list(values, field)) {
      requireValue(typeof alias === "string" && /^m\d{4,12}$/.test(alias), "Invalid citation: " + field);
      aliases.add(alias);
    }
  }
  if (data.kind === "product") {
    validateProduct(data, cite);
    return aliases;
  }
  const itemIds = records(data.items, "items");
  if (data.intro !== undefined) string(data.intro, "intro");
  if (data.introCite !== undefined) cite(data.introCite, "introCite");
  for (const row of data.items) {
    string(row.title, "item.title");
    if (row.group !== undefined) string(row.group, "item.group");
    if (data.kind === "study") {
      if (row.status !== undefined) requireValue(LEARN_STATUSES.includes(row.status), "Invalid learning status: item.status");
      if (row.statusText !== undefined) string(row.statusText, "item.statusText");
    }
    cite(row.cite);
    if (row.tags !== undefined) {
      for (const tag of list(row.tags, "item.tags")) {
        string(tag, "item.tags");
        requireValue(Array.from(tag).length <= 32, "Tag exceeds 32 characters: item.tags");
      }
    }
    if (data.kind !== "comparison") string(row.body, "item.body");
    if (data.kind === "procedure") {
      string(row.expected, "step.expected");
      if (row.branch) {
        string(row.branch.when, "branch.when");
        requireValue(itemIds.has(row.branch.to), "Unknown branch target");
      }
    }
  }
  if (data.kind === "study" && data.questions !== undefined) {
    records(data.questions, "questions", 0);
    for (const q of data.questions) {
      requireValue(itemIds.has(q.topic), "Unknown question topic");
      string(q.prompt, "question.prompt");
      if (q.formula !== undefined) string(q.formula, "question.formula");
      if (q.hint !== undefined) string(q.hint, "question.hint");
      string(q.explanation, "question.explanation");
      cite(q.cite);
      if (q.options !== undefined) {
        list(q.options, "options", 2).forEach(value => string(value, "option"));
        requireValue(new Set(q.options).size === q.options.length && Number.isInteger(q.correct) &&
          q.correct >= 0 && q.correct < q.options.length, "Invalid answer key");
      } else requireValue(q.correct === undefined, "A scored question needs options");
    }
  }
  if (data.flashcards !== undefined) {
    requireValue(data.kind === "study", "flashcards require study");
    records(data.flashcards, "flashcards", 0);
    for (const card of data.flashcards) {
      requireValue(itemIds.has(card.topic), "Unknown flashcard topic");
      string(card.front, "flashcards.front");
      string(card.back, "flashcards.back");
      cite(card.cite, "flashcards.cite");
    }
  }
  if (data.path !== undefined) {
    requireValue(data.kind === "study", "path requires study");
    requireValue(data.path && typeof data.path === "object" && !Array.isArray(data.path), "Invalid path");
    if (data.path.title !== undefined) string(data.path.title, "path.title");
    if (data.path.nextAction !== undefined) string(data.path.nextAction, "path.nextAction");
    const stageIds = records(data.path.stages, "path.stages", 1);
    if (data.path.current !== undefined) requireValue(stageIds.has(data.path.current), "Unknown path.current stage");
    for (const stage of data.path.stages) {
      string(stage.title, "path.stages.title");
      if (stage.status !== undefined) requireValue(LEARN_STATUSES.includes(stage.status), "Invalid path stage status");
      if (stage.statusText !== undefined) string(stage.statusText, "path.stages.statusText");
      if (stage.goal !== undefined) string(stage.goal, "path.stages.goal");
      if (stage.summary !== undefined) string(stage.summary, "path.stages.summary");
      if (stage.nextAction !== undefined) {
        if (typeof stage.nextAction === "string") {
          string(stage.nextAction, "path.stages.nextAction");
        } else {
          requireValue(stage.nextAction?.intent === "practice", "Invalid learning stage action intent");
          string(stage.nextAction.label, "path.stages.nextAction.label");
          requireValue((data.questions ?? []).some(question => Array.isArray(stage.topics) && stage.topics.includes(question.topic)),
            "Learning stage practice action needs a linked question: " + stage.id);
        }
      }
      if (stage.cite !== undefined) cite(stage.cite, "path.stages.cite");
      if (stage.topics !== undefined) {
        for (const topicId of list(stage.topics, "path.stages.topics", 0)) {
          requireValue(itemIds.has(topicId), "Unknown path stage topic: " + topicId);
        }
      }
      if (stage.checks !== undefined) {
        records(stage.checks, "path.stages.checks", 0);
        for (const ck of stage.checks) {
          string(ck.label, "path.stages.checks.label");
          if (ck.note !== undefined) string(ck.note, "path.stages.checks.note");
          if (ck.cite !== undefined) cite(ck.cite, "path.stages.checks.cite");
        }
      }
      if (stage.resources !== undefined) {
        for (const res of list(stage.resources, "path.stages.resources", 0)) {
          string(res?.label, "path.stages.resources.label");
          if (res.note !== undefined) string(res.note, "path.stages.resources.note");
          if (res.url !== undefined) requireValue(typeof res.url === "string" && /^https?:\/\/[^\s]+$/i.test(res.url), "Invalid resource URL");
          if (res.cite !== undefined) cite(res.cite, "path.stages.resources.cite");
        }
      }
    }
  }
  if (data.graph !== undefined) validateGraph(data.graph, itemIds, cite);
  if (data.kind === "comparison") {
    list(data.options, "options", 2).forEach(value => string(value, "option"));
    requireValue(new Set(data.options).size === data.options.length, "Duplicate comparison option");
    for (const row of data.items) {
      requireValue(Array.isArray(row.values) && row.values.length === data.options.length, "Missing comparison cells");
      for (const value of row.values) if (value !== null) string(value, "cell");
    }
  }
  return aliases;
}

function cleanContextBody(raw, isEn) {
  let fenced = false;
  const cleaned = String(raw ?? "").replace(/\r\n?/g, "\n").split("\n").map(line => {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; return line; }
    if (fenced) return line;
    return line.split(/(`[^`\n]+`)/).map((part, idx) => {
      if (idx % 2) return part;
      return part
        .replace(/\uE200([a-z]+)\uE202?([^\uE200\uE201\n]*)\uE201/gi, (_, kind, body) => {
          const lower = kind.toLowerCase();
          const values = body.split("\uE202").filter(v => v && !/^turn[\w:.-]+$/.test(v));
          if (lower === "url") {
            const link = values.find(v => /^https?:\/\/[^\s<>]+$/i.test(v));
            const title = values.filter(v => v !== link).join(" · ").replace(/[[\]]/g, "");
            return link ? `[${title || link}](<${link}>)` : title;
          }
          if (lower === "video") {
            const title = values.join(" · ").trim();
            return title ? (isEn ? `[Video: ${title}]` : `【视频：${title}】`) : "";
          }
          return /^(?:cite|filecite|memcite)$/i.test(lower) ? "" : "";
        })
        .replace(/\uE200(?:cite|filecite|memcite|url|video)(?:\uE202[\w:.-]+)*/gi, "")
        .replace(/[\uE200-\uE203]/g, "")
        .replace(/(?:<|&lt;)(?:Cite|FileCite|MemoryCite)\b[^>\n]*?\/(?:>|&gt;)/gi, "");
    }).join("");
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim();

  if (cleaned.length <= CONTEXT_CHAR_LIMIT) return cleaned;
  let cut = cleaned.lastIndexOf("\n\n", CONTEXT_CHAR_LIMIT);
  if (cut < CONTEXT_CHAR_LIMIT * 0.6) cut = cleaned.lastIndexOf("\n", CONTEXT_CHAR_LIMIT);
  if (cut < CONTEXT_CHAR_LIMIT * 0.6) cut = CONTEXT_CHAR_LIMIT;
  const note = isEn
    ? "\n\n> Excerpt truncated for offline size. Open the citation inside ClearChat to view the full original turn."
    : "\n\n> 原文较长，已截断；在 ClearChat 中点击来源角标可查看完整原文。";
  return cleaned.slice(0, cut).trimEnd() + note;
}

const platformNames = new Map(Object.entries({
  chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", deepseek: "DeepSeek", kimi: "Kimi",
  doubao: "Doubao", qwen: "Qwen", grok: "Grok", perplexity: "Perplexity", copilot: "Copilot", mistral: "Mistral",
}));

async function sourceContexts(state, data, aliases) {
  const isEn = data.lang === "en";
  const messages = new Map();
  for (const { filename, title, platform, platformName } of state.conversations) {
    requireValue(typeof filename === "string" && !/[\\/:]/.test(filename) && filename.endsWith(".md"), "Invalid source filename");
    const raw = await readFile(path.join("conversations", filename), "utf8");
    // Workspace exports prefix every source line with "> ", even a quoted heading.
    const turns = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split(/^### (m\d{4,12})\n\n/gm);
    const header = turns[0];
    const chatTitle = (typeof title === "string" && title.trim()) || /^#[ \t]+([^\n]+)$/m.exec(header)?.[1].trim();
    const platformLabel = (typeof platformName === "string" && platformName.trim()) ||
      /^(?:Platform|平台)\s*[:：]\s*([^\n]+?)(?:\s+·\s+|$)/im.exec(header)?.[1].trim() ||
      (typeof platform === "string" && (platformNames.get(platform.toLowerCase()) || platform.trim()));
    const contextTitle = [platformLabel, chatTitle].filter(Boolean).join(" · ");
    for (let i = 1; i < turns.length; i += 2) {
      const [role, ...lines] = turns[i + 1].trimEnd().split("\n");
      const body = lines.filter(line => line.startsWith("> ")).map(line => line.slice(2)).join("\n");
      messages.set(turns[i], { filename, role, body, order: i, contextTitle });
    }
  }
  const result = {};
  const sourceImages = {};
  for (const alias of aliases) {
    const pair = data.sources?.[alias];
    const target = messages.get(alias);
    requireValue(target && pair && [pair.question, pair.answer, pair.correction].includes(alias), "Missing context for " + alias);
    const context = target.contextTitle ? { title: target.contextTitle } : {};
    const contextTurns = [];
    if (pair.purposes !== undefined) {
      requireValue(pair.purposes && typeof pair.purposes === "object" && !Array.isArray(pair.purposes),
        "Invalid citation purposes for " + alias);
      for (const [field, purpose] of Object.entries(pair.purposes)) {
        requireValue(["question", "answer", "correction"].includes(field) && pair[field] &&
          typeof purpose === "string" && Object.hasOwn(citationPurposes, purpose), "Invalid citation purpose for " + alias + "." + field);
      }
    }
    const seen = new Set();
    for (const [field, role] of [["question", "user"], ["answer", "assistant"], ["correction", null]]) {
      if (!pair[field]) continue;
      const turn = messages.get(pair[field]);
      requireValue(turn?.filename === target.filename && (!role || turn.role === role), "Invalid " + field + " for " + alias);
      if (!Object.hasOwn(sourceImages, pair[field])) {
        const images = [...turn.body.matchAll(markdownImage)].map(match => {
          const source = match[1] ?? match[2];
          return localImageName.test(source) ? source : null;
        });
        if (images.length) sourceImages[pair[field]] = images;
      }
      context[field] = cleanContextBody(turn.body, isEn);
      if (!seen.has(pair[field])) {
        seen.add(pair[field]);
        const label = turn.role === "user" ? (isEn ? "User" : "用户")
          : turn.role === "assistant" ? "AI" : (isEn ? "Original message" : "原文消息");
        const purpose = citationPurposes[pair.purposes?.[field]];
        contextTurns.push({
          field, role: turn.role, order: turn.order,
          label: purpose ? label + " · " + purpose[isEn ? 1 : 0] : label,
        });
      }
    }
    context.turns = contextTurns.sort((a, b) => a.order - b.order)
      .map(({ field, role, label }) => ({ field, role, label }));
    result[alias] = context;
  }
  return { contexts: result, sourceImages };
}

async function embedSourceImages(data, sourceImages, availableBytes) {
  const pageNames = new Set();
  function collect(value) {
    for (const image of value.screenshots ?? []) {
      const names = sourceImages[image.source];
      const index = image.index ?? 0;
      requireValue(index < (names?.length ?? 0),
        "Screenshot does not match a source image: " + image.source);
      if (names[index]) pageNames.add(names[index]);
    }
  }
  // Visit only validated fields that can declare screenshots.
  if (data.kind === "product") data.journey?.items.forEach(collect);
  for (const tab of (data.kind === "product" ? data.deepDives?.tabs ?? [] : [])) {
    for (const block of tab.blocks) {
      if (block.type === "versionCompare") { collect(block.before); collect(block.after); }
      if (block.type === "stages") block.items.forEach(collect);
    }
  }
  const names = new Set([...pageNames, ...Object.values(sourceImages).flat()]);
  const images = {};
  const stats = { page: { count: 0, bytes: 0 }, contextOnly: { count: 0, bytes: 0 } };
  if (![...names].some(Boolean)) return { images, stats };
  const root = await realpath("conversations");
  for (const name of names) {
    if (!name || availableBytes <= 0) continue;
    const filename = path.join(root, name);
    try {
      // Accept only direct, local raster files under conversations/images.
      const resolved = await realpath(filename);
      if (path.relative(root, resolved).split(path.sep).join("/") !== name) continue;
      const info = await stat(resolved);
      const cost = Math.ceil(info.size / 3) * 4 + name.length + 50;
      if (!info.isFile() || cost > availableBytes) continue;
      const bytes = await readFile(resolved);
      const ext = localImageName.exec(name)[1].toLowerCase();
      const mime = ext.startsWith("jp") ? "jpeg" : ext;
      const valid = {
        png: bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a",
        jpeg: bytes.subarray(0, 3).toString("hex") === "ffd8ff",
        gif: /^(GIF87a|GIF89a)$/.test(bytes.subarray(0, 6).toString("ascii")),
        webp: bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP",
      };
      if (!valid[mime]) continue;
      const url = "data:image/" + mime + ";base64," + bytes.toString("base64");
      const encodedSize = Buffer.byteLength(JSON.stringify([name, url]));
      if (encodedSize > availableBytes) continue;
      images[name] = url;
      availableBytes -= encodedSize;
      const group = pageNames.has(name) ? stats.page : stats.contextOnly;
      group.count++;
      group.bytes += encodedSize;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
  return { images, stats };
}

async function readExistingPageId(outputPath) {
  try {
    const parsed = embeddedPayload(await readFile(outputPath, "utf8"));
    return typeof parsed?.pageId === "string" && parsed.pageId.trim() ? parsed.pageId.trim() : undefined;
  } catch {
    return undefined;
  }
}

function embeddedPayload(html) {
  const match = /<script\b[^>]*\s+id\s*=\s*(["'])(?:review|product)-data\1[^>]*>([\s\S]*?)<\/script\s*>/i.exec(html);
  requireValue(match, "No embedded review-data or product-data script in the HTML");
  return JSON.parse(match[2].trim());
}

async function writeAtomically(output, content) {
  const tmp = path.join(path.dirname(output), "." + randomUUID() + ".tmp");
  try {
    await writeFile(tmp, content, { flag: "wx" });
    await rename(tmp, output);
  } finally {
    await unlink(tmp).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

function collectWarnings(data, aliases, byteLength, { page, contextOnly }) {
  const warnings = [];
  const unusedSources = Object.keys(data.sources ?? {}).filter(key => !aliases.has(key));
  if (unusedSources.length) {
    warnings.push(`Unused sources keys (${unusedSources.length}): ${unusedSources.slice(0, 6).join(", ")}`);
  }
  if (byteLength > PAGE_LIMIT * 0.75) {
    warnings.push(`Large output (${(byteLength / 1024).toFixed(1)} KiB > 75% of 4 MiB limit)`);
  }
  if (contextOnly.bytes > 512 * 1024 && contextOnly.bytes > (page.bytes + contextOnly.bytes) * 0.3) {
    warnings.push("存在较多仅用于引用弹窗的附带图片，注意离线体积");
  }
  if (data.kind === "product") {
    if (data.journey && !data.journey.subtitle) {
      warnings.push("建议用 journey.subtitle 交代案例与项目整体的关系");
    }
    if (data.architecture?.routes?.length) {
      const uncited = data.architecture.nodes.filter(node => !(node.cite ?? node.cites)?.length);
      if (uncited.length) warnings.push(`Path nodes without a source (${uncited.length}): ${uncited.map(node => node.id).join(", ")}`);
    }
    if (data.journey?.items.some(item => !(item.cite ?? item.cites)?.length && !item.screenshots?.length)) {
      warnings.push("One or more journey steps have no evidence");
    }
    if (Array.isArray(data.collapsedSections) && data.collapsedSections.length > 2) {
      warnings.push(`collapsedSections collapses ${data.collapsedSections.length} sections (recommended <= 2)`);
    }
    if (data.matrix?.rows?.length) {
      const cells = data.matrix.rows.flatMap(r => r.values ?? []).filter(v => typeof v === "string" && v.trim());
      const avg = cells.length ? cells.reduce((s, v) => s + Array.from(v.trim()).length, 0) / cells.length : 0;
      if (avg > 20) warnings.push(`Matrix average cell length is ${avg.toFixed(1)} chars (rendered as cards automatically)`);
    }
    if (data.deepDives?.tabs?.some(tab => !tab.blocks?.length)) {
      warnings.push("One or more deepDives tabs have no blocks");
    }
  }
  if (data.kind === "study" && data.path) {
    const stages = data.path.stages;
    const initial = stages.find(stage => stage.id === data.path.current)
      ?? stages.find(stage => stage.status === "next")
      ?? stages.find(stage => !["verified", "retained"].includes(stage.status))
      ?? stages[0];
    for (const stage of stages) {
      const hasNextAction = stage.nextAction || (stage === initial && data.path.nextAction);
      if (hasNextAction && !stage.topics?.length && !stage.checks?.length && !stage.resources?.length) {
        warnings.push(`Learning stage ${stage.id} has a next action without linked topics, checks, or resources`);
      }
    }
  }
  return warnings;
}

async function build() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === "--extract-data") {
    const [, inputPage, outputJson] = rawArgs;
    requireValue(rawArgs.length === 3 && /\.html$/iu.test(inputPage ?? "") && /\.json$/iu.test(outputJson ?? ""),
      "Usage: node build-review.mjs --extract-data existing.html output.json");
    const { data } = embeddedPayload(await readFile(inputPage, "utf8")) ?? {};
    requireValue(data && typeof data === "object" && !Array.isArray(data), "Embedded payload has no data object");
    await writeAtomically(outputJson, JSON.stringify(data, null, 2) + "\n");
    return;
  }
  const checkFlag = rawArgs.includes("--check") || rawArgs.includes("--check-only");
  const checkOnly = rawArgs.includes("--check-only");
  const positional = rawArgs.filter(arg => !arg.startsWith("--"));
  const [input, filename] = positional;
  requireValue(input && filename && !/[\\/:*?"<>|\p{Cc}]/u.test(filename) && /^.+\.html$/iu.test(filename),
    "Usage (from the project directory): node build-review.mjs input.json filename.html [--check | --check-only]");
  const readJson = async name => JSON.parse((await readFile(name, "utf8")).replace(/^\uFEFF/, ""));
  const state = await readJson("state.json");
  const data = await readJson(input);
  string(state.projectId, "projectId");
  requireValue(/^<!-- chatatlas-handoff:v1 [\w-]{1,80} -->$/u.test(state.handoffMarker), "Invalid project marker");
  const aliases = validate(data);
  const { contexts, sourceImages } = await sourceContexts(state, data, aliases);
  const template = data.kind === "product" ? "product" : "review";
  const readAsset = name => readFile(new URL(`../assets/${name}`, import.meta.url), "utf8");
  const [shell, componentStyles, componentScript, readingFonts] = await Promise.all([
    readAsset(`${template}.html`),
    readAsset("components.css"),
    readAsset("components.js"),
    readAsset("reading-fonts.css"),
  ]);
  const output = filename;
  const stablePageId = data.pageId || (await readExistingPageId(output)) || (await readExistingPageId(path.join("pages", filename))) || filename;
  const payload = { data, contexts, projectId: state.projectId, pageId: stablePageId };
  if (template === "product" || Object.keys(sourceImages).length) Object.assign(payload, { sourceImages, images: {} });
  const slots = {
    LANG: data.lang === "en" ? "en" : "zh-CN",
    TITLE: data.title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    MARKER: state.handoffMarker,
    COMPONENT_SCRIPT: componentScript,
  };
  const render = (styles = componentStyles) => {
    const json = JSON.stringify(payload).replaceAll("<", "\\u003c");
    const values = { ...slots, COMPONENT_STYLES: styles };
    return shell.replace(/@@(LANG|TITLE|MARKER|DATA|COMPONENT_STYLES|COMPONENT_SCRIPT)@@/g,
      (_, key) => key === "DATA" ? json : values[key]);
  };
  let html = render();
  const { images, stats } = await embedSourceImages(data, sourceImages, PAGE_LIMIT - Buffer.byteLength(html));
  if (payload.images) {
    payload.images = images;
    html = render();
  }
  // Keep the existing space for conversation screenshots when the font won't fit.
  if (Buffer.byteLength(html) + Buffer.byteLength(readingFonts) + 1 <= PAGE_LIMIT) {
    html = render(componentStyles + "\n" + readingFonts);
  }
  const bytes = Buffer.byteLength(html);
  requireValue(bytes <= PAGE_LIMIT, "Page exceeds 4 MiB");
  if (!checkOnly) {
    await writeAtomically(output, html);
  }
  if (checkFlag) {
    const warnings = collectWarnings(data, aliases, bytes, stats);
    const report = {
      ok: true,
      written: !checkOnly,
      template,
      kind: data.kind,
      pageId: stablePageId,
      bytes,
      kib: Number((bytes / 1024).toFixed(1)),
      citations: aliases.size,
      images: {
        pageCount: stats.page.count,
        contextOnlyCount: stats.contextOnly.count,
        pageKiB: Number((stats.page.bytes / 1024).toFixed(1)),
        contextOnlyKiB: Number((stats.contextOnly.bytes / 1024).toFixed(1)),
      },
      warnings,
    };
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  }
}

build().catch(error => { process.stderr.write(error.message + "\n"); process.exitCode = 1; });
