import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const auditScript = path.resolve("skills/clearchat-summarize/scripts/md-audit.mjs");
const marker = "<!-- chatatlas-handoff:v1 workspace-audit-test -->";
let project;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "specleaf-md-audit-"));
  mkdirSync(path.join(project, "conversations"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function runAudit(...args) {
  return spawnSync(process.execPath, [auditScript, ...args], { cwd: project, encoding: "utf8" });
}

function writeConversation(filename, turns, meta = {}) {
  const md = turns
    .map(t => `### ${t.alias}\n\n${t.role}\n\n${t.body.split("\n").map(line => "> " + line).join("\n")}`)
    .join("\n\n");
  writeFileSync(path.join(project, "conversations", filename), md + "\n", "utf8");
  return { filename, added: meta.added ?? [], edited: meta.edited ?? [] };
}

it("scans full user turns, image-only turns, long assistant headings and delta flags", () => {
  const longAssistant = [
    "## Architecture Overview",
    "",
    "A".repeat(1600),
    "",
    "| Option | Tradeoff |",
    "| --- | --- |",
    "| One | Fast |",
    "",
    "See https://example.com/spec for details.",
  ].join("\n");
  const conv = writeConversation("01-chat-中文.md", [
    { alias: "m0001", role: "user", body: "How should we structure the module?" },
    { alias: "m0002", role: "assistant", body: longAssistant },
    { alias: "m0003", role: "user", body: "![Screen](<images/screen.png>)" },
    { alias: "m0004", role: "assistant", body: "Looks good." },
  ], { added: ["m0003", "m0004"], edited: ["m0001"] });
  writeFileSync(path.join(project, "state.json"), JSON.stringify({
    projectId: "proj-1",
    title: "Demo Project",
    handoffMarker: marker,
    conversations: [conv],
  }));

  const jsonRes = runAudit("--scan", "--json");
  expect(jsonRes.status).toBe(0);
  const report = JSON.parse(jsonRes.stdout);
  expect(report).toMatchObject({
    ok: true,
    mode: "scan",
    totalTurns: 4,
    userTurns: 2,
    imageTurns: 1,
    delta: { added: 2, edited: 1 },
  });
  const entries = report.conversations[0].entries;
  expect(entries.map(e => e.alias)).toEqual(["m0001", "m0002", "m0003"]);
  expect(entries[0]).toMatchObject({ delta: "edited" });
  expect(entries[1]).toMatchObject({ headings: ["Architecture Overview"], tableCount: 1, urlCount: 1 });
  expect(entries[2]).toMatchObject({ delta: "added", images: ["images/screen.png"], preview: "(仅图片，无文字)" });

  const textRes = runAudit("--scan");
  expect(textRes.status).toBe(0);
  expect(textRes.stdout).toContain("Demo Project");
  expect(textRes.stdout).toContain("headings: Architecture Overview");
  expect(textRes.stdout).toContain("images/screen.png");
});

it("detects coverage gaps, uncovered images, wall-of-text blocks and validates URL-encoded citations", () => {
  const turns = [];
  for (let i = 1; i <= 7; i++) {
    const u = "m" + String(i * 2 - 1).padStart(4, "0");
    const a = "m" + String(i * 2).padStart(4, "0");
    turns.push({ alias: u, role: "user", body: i === 4 ? "![Bug](<images/bug.png>)" : `Question ${i} about design` });
    turns.push({ alias: a, role: "assistant", body: `Answer ${i} explanation.` });
  }
  const conv = writeConversation("01-chat-中文.md", turns, { added: ["m0011", "m0012", "m0013", "m0014"] });
  writeFileSync(path.join(project, "state.json"), JSON.stringify({
    projectId: "proj-2",
    handoffMarker: marker,
    conversations: [conv],
  }));

  // Cite only the very first exchange (m0002), leaving exchanges 2..7 (6 consecutive user turns) uncited,
  // plus one wall-of-text paragraph (> 350 readable chars even after stripping citation link targets).
  const encodedName = encodeURIComponent("01-chat-中文.md");
  const longLine = "长段落测试内容，".repeat(50) + `[依据](conversations/${encodedName}#m0002)`;
  writeFileSync(path.join(project, "项目进展.md"), [
    "# 测试总结",
    "",
    longLine,
    "",
    marker,
  ].join("\n"), "utf8");

  const res = runAudit("--check");
  expect(res.status).toBe(0);
  const report = JSON.parse(res.stdout);
  expect(report.ok).toBe(true);
  expect(report.errors).toEqual([]);
  expect(report.coveredExchanges).toBe(1);
  expect(report.totalExchanges).toBe(7);
  expect(report.coverageGaps).toHaveLength(1);
  expect(report.coverageGaps[0]).toMatchObject({ from: "m0003", to: "m0013", count: 6 });
  expect(report.uncoveredImages).toHaveLength(1);
  expect(report.uncoveredImages[0]).toMatchObject({ alias: "m0007", imageCount: 1 });
  expect(report.longParagraphs).toEqual([{ line: 3, chars: 402 }]);
  expect(report.warnings.some(w => w.includes("Uncovered discussion span"))).toBe(true);
  expect(report.warnings.some(w => w.includes("Uncovered image turn"))).toBe(true);
  expect(report.warnings.some(w => w.includes("Long text block"))).toBe(true);
});

it("fails --check on broken citations, missing or misplaced handoffMarker", () => {
  const conv = writeConversation("chat.md", [
    { alias: "m0001", role: "user", body: "Start" },
    { alias: "m0002", role: "assistant", body: "Done" },
  ]);
  writeFileSync(path.join(project, "state.json"), JSON.stringify({
    projectId: "proj-3",
    handoffMarker: marker,
    conversations: [conv],
  }));

  writeFileSync(path.join(project, "项目进展.md"), [
    "# Broken doc",
    "",
    "Claim [bad](conversations/chat.md#m9999).",
    "",
    marker,
    "",
    "Trailing line after marker",
  ].join("\n"), "utf8");

  const res = runAudit("--check");
  expect(res.status).toBe(1);
  const report = JSON.parse(res.stdout);
  expect(report.ok).toBe(false);
  expect(report.errors.some(e => e.includes("Broken citation"))).toBe(true);
  expect(report.errors.some(e => e.includes("final non-empty line"))).toBe(true);
});
