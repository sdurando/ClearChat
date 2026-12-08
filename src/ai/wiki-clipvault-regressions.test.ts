import { expect,it } from "vitest";
import { withoutPlatformCitations } from "../shared/conversation-text";
import { readingEmphasisMarkdown } from "../shared/reading-emphasis";
import type { WikiKnowledgeLedger,WikiKnowledgeUnit } from "../shared/wiki-knowledge";
import { consolidateWikiPlanTables } from "../shared/wiki-plan-tables";
import { statementDrift,withWikiLocalFidelity } from "./wiki-unit-fidelity";
import { compactWikiDecisionHeadings } from "./wiki-editorial-review";
import { projectWikiStorageComparisons,rehomeWikiDraftStorageComparisons } from "./wiki-storage-comparison";
import type { FocusSection } from "../shared/focus-session";

function unit(id: string, statement: string, quote = statement, role: "user" | "assistant" = "user"): WikiKnowledgeUnit {
  return { id, subject: "ClipVault", statement, kind: "decision", adoption: { status: "unknown" }, delivery: "unknown", details: [],
    evidence: { evidenceId: "e", conversationId: "c", messageId: "m", messageIndex: 1, role, pasted: false, quote } };
}

function ledger(units: WikiKnowledgeUnit[]): WikiKnowledgeLedger {
  return { version: 1, generatedAt: 1, status: "complete", materials: 1,
    batches: [{ status: "ok", sourceIds: ["e"], units, rejected: {} }] };
}

it("distinguishes quantities, explicit restrictions and unsupported technical detail", () => {
  const released = unit("features", "第一版保留这四项核心功能。", "核心功能我同意保留这 4 项。");
  expect(statementDrift(released, released.evidence.quote)).toEqual([]);
  expect(statementDrift({ ...released, statement: "第一版保留这五项核心功能。" }, released.evidence.quote)).toEqual(["figures: 5 not in the source"]);
  const dedupe = unit("dedupe", "先比较字符串长度，长度不同直接判定为新内容。", "与上一条内容相同的复制不重复入库。", "assistant");
  expect(statementDrift(dedupe, dedupe.evidence.quote)).toEqual(["assertion evidence: the length-based check is not in the bound excerpt"]);
  const ipc = unit("ipc", "剪贴板读写必须全部通过主进程。", "剪贴板读写全部走主进程，渲染进程不直接调用。", "assistant");
  expect(statementDrift(ipc, ipc.evidence.quote)).toEqual([]);
  const startup = unit("startup", "Windows 需使用 --hidden 参数静默启动。", "Windows 需通过自定义参数静默启动。", "assistant");
  expect(statementDrift(startup, startup.evidence.quote)).toContain("assertion evidence: missing command flags --hidden");
});

it("reprojects a chosen sidebar default and limits a merged implementation note to its quoted requirement", () => {
  const feature = unit("sidecar:md", "第一版新增需求：支持将任意剪贴板片段一键导出为 Markdown 文件。实现要点：1. 使用 Tauri dialog 插件。",
    "新增一个小需求：支持把任意片段一键导出为 Markdown 文件。");
  const setting = { ...unit("sidecar:startup", "默认关闭", "默认关闭 + 首启引导开启通常更稳。", "assistant"),
    subject: "开机自启动默认策略待定" };
  const saved = ledger([feature, setting]);
  saved.decisions = { [setting.id]: { verdict: "confirmed", locallyApplied: true, at: 2 } };
  const next = withWikiLocalFidelity(saved);
  expect(next.batches[0].units.map(point => point.statement)).toEqual([
    "支持把任意片段一键导出为 Markdown 文件。", "开机自启动默认关闭。",
  ]);
  expect(saved.batches[0].units[0].statement).toContain("Tauri dialog");
  expect(next.batches[0].units[0].evidence).toEqual(feature.evidence);
});

it("strips DeepSeek tokens from prose only and highlights no partial thousands group", () => {
  const input = "毫秒级[reference:0]，展示 `[reference:1]`。";
  expect(withoutPlatformCitations(input)).toBe("毫秒级，展示 `[reference:1]`。");
  expect(withoutPlatformCitations(input, undefined, true)).toHaveLength(input.length);
  expect(withoutPlatformCitations("[reference:0](https://example.test)")).toContain("https://example.test");
  expect(withoutPlatformCitations("[reference:0]: https://example.test")).toBe("[reference:0]: https://example.test");
  const result = readingEmphasisMarkdown("**历史记录上限确认为最近 1**,000 条。", { phrases: ["历史记录上限确认为最近 1"] });
  expect(result).toContain("1,000 条");
});

it("removes a duplicate scope table while keeping stronger local-storage rules and the complete comparison", () => {
  const recap = "| 事项 | 第一版 |\n| --- | --- |\n| 平台支持 | 仅支持 Windows，不做 macOS、Linux 或移动端适配 |\n| 数据存储 | 全部本地，绝对不上传云端 |";
  const fuller = "| 项 | 结论 |\n| --- | --- |\n| 平台 | 仅 Windows，第一版不做 macOS / Linux / 移动端 |\n| 数据边界 | 全部本地，无云同步 |\n| 技术栈 | SQLite + FTS5 |";
  const result = consolidateWikiPlanTables("### 范围\n\n" + recap + "\n\n" + fuller, true);
  expect(result).not.toContain("| 事项 | 第一版 |");
  expect(result).toContain(fuller);
  expect(result).toContain("绝对不上传云端");
  expect(result).not.toContain("适配");
  const original = { ...unit("source", recap), evidence: { ...unit("source", recap).evidence, code: { language: "table", text: recap } } };
  expect(consolidateWikiPlanTables(recap + "\n\n" + fuller, true, { units: [original] })).toContain(recap);
});

it("drops a repeated decision and its empty heading while keeping distinct conditions", () => {
  const cap = "历史记录上限为最近 1,000 条，单条文本上限为 100 KB。";
  const cleanup = "当超过上限时，系统自动清理最早且未置顶的记录。";
  const duplicate = "历史记录保留最近 1,000 条，**超过上限时自动清理最早且未置顶的记录**。";
  const unique = "开机自启动默认开启。";
  const main = `### 核心范围\n\n${cap} ${cleanup}`;
  const claims = [cap, cleanup, duplicate].map(text => ({ text, unitIds: ["retention"] }));
  expect(compactWikiDecisionHeadings(`${main}\n\n### 其他已定决定\n\n${duplicate}`, claims)).toBe(main);
  expect(compactWikiDecisionHeadings(`${main}\n\n### 其他已定决定\n\n${duplicate}\n\n${unique}`, claims))
    .toBe(`${main}\n\n### 其他已定决定\n\n${unique}`);
  const different = duplicate.replace("1,000", "5,000");
  const body = `${main}\n\n### 其他已定决定\n\n${different}`;
  expect(compactWikiDecisionHeadings(body, [...claims, { text: different, unitIds: ["retention"] }])).toBe(body);
});

it("moves the storage comparison and its introduction and keeps the bound discussion on the storage chapter", () => {
  const table = ["| 维度 | 纯 JSON 文件 | SQLite + FTS5 | IndexedDB |", "| --- | --- | --- | --- |",
    "| 全文检索 | 遍历 | MATCH | 倒排索引 |", "| 并发 | 串行 | WAL | 事务 |"].join("\n");
  const analysis = "在存储与全文检索的技术选型分析中，SQLite + FTS5 方案相比 JSON 具有性能优势。";
  const oldIntro = "下表按相同维度比较纯 JSON 文件和SQLite + FTS5和IndexedDB";
  const caption = "下表按相同维度比较 纯 JSON 文件、SQLite + FTS5 与 IndexedDB";
  const body = `### 核心范围\n\n仅支持 Windows。\n\n${analysis}\n\n${oldIntro}\n\n${table}`;
  const point = { text: analysis, unitIds: ["storage"], quote: analysis, evidenceIds: ["quote"] };
  const position: FocusSection = { id: "product", title: "产品定位", body, claims: [point], evidenceIds: ["quote"], kind: "finding", transition: "" };
  const storage: FocusSection = { id: "storage", title: "数据存储", body: "SQLite 已定。", evidenceIds: [], kind: "finding", transition: "" };
  const [from, to] = projectWikiStorageComparisons([position, storage], new Set([position.id, storage.id]), true);
  expect(from.body).toBe("### 核心范围\n\n仅支持 Windows。");
  expect(from.claims).toEqual([]);
  expect(to.body).toContain(`### 存储方案对比\n\n${analysis}\n\n${oldIntro}\n\n${table}`);
  expect(to.claims).toEqual([point]);
  expect(to.evidenceIds).toEqual(["quote"]);
  expect(consolidateWikiPlanTables(to.body, true)).toContain(`${caption}\n\n${table}`);
  expect(consolidateWikiPlanTables(to.body, true)).not.toContain(oldIntro);
  expect(projectWikiStorageComparisons([position, storage], new Set([position.id]), true)[0]).toBe(position);

  const draft = [position, storage].map(section => ({ ...section, group: "", question: "", problems: [], paragraphs: [] as Array<{
    text: string; unitIds: string[]; subtopic: string;
  }> }));
  draft[0].paragraphs = [analysis, table].map(text => ({ text, unitIds: ["storage"], subtopic: "核心范围" }));
  expect(rehomeWikiDraftStorageComparisons(draft, true)).toBe(1);
  expect(draft[1].paragraphs).toEqual([analysis, table].map(text => ({ text, unitIds: ["storage"], subtopic: "存储方案对比" })));
});
