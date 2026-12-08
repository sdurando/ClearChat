import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { readAgentMarkdown } from "../shared/agent-markdown";
import type { AgentSourceSnapshot } from "../shared/agent-update";
import type { ConversationMessage } from "../shared/types";
import { wikiEvidenceHref } from "../shared/wiki-evidence-link";
import { countProjectUnorganizedMessages, countUnorganizedAgentMessages, exportAgentMarkdown, previewAgentMarkdown } from "./agent-markdown";
import { getDatabase } from "./db";
import { createLivingProject } from "./focus-sessions";
import { saveAgentMarkdown } from "./sidecar-projects";

function sourceMessage(conversationId: string, messageIndex: number, content: string): ConversationMessage {
  return { id: `${conversationId}-${messageIndex}`, conversationId, messageIndex, role: "user", content, preview: content,
    contentHash: content, createdAt: 1, updatedAt: 1 };
}

it("exports the cited document only when requested and keeps old and new citations on round-trip", async () => {
  const db = await getDatabase();
  const first = "markdown-export-first", second = "markdown-export-second";
  for (const id of [first, second]) await db.put("conversations", { id, platform: "codex", title: id, url: "", updatedAt: 1,
    messageCount: 1, importState: "complete", hydrationState: "hydrated" });
  await db.put("messages", sourceMessage(first, 0, "Prior transcript."));
  await db.put("messages", sourceMessage(second, 0, "Latest evidence."));
  const project = await createLivingProject("Export baseline", "", "en", [first, second]);
  const initial = await exportAgentMarkdown(project, [first], false);
  const initialMarker = initial.trimEnd().split("\n").at(-1);
  const initialMarkdown = ["# Decision", "", "Save the original point. [Prior](atlas-sources.md#m0001)", "", "```ts", "const previous = true;", "```", "", initialMarker].join("\n");
  const draft = await previewAgentMarkdown(project, initialMarkdown, "decision.md");
  const saved = await saveAgentMarkdown(project, draft, false);
  const baseline = saved.sections[0].body;
  const old = wikiEvidenceHref(draft.evidence[0]);
  expect(baseline).toContain(old);
  expect(await countProjectUnorganizedMessages(saved)).toBe(1);

  for (const options of [undefined, { includeCurrentDocument: false }]) {
    expect(await exportAgentMarkdown(saved, [second], false, options)).not.toContain(old);
  }
  const exported = await exportAgentMarkdown(saved, [second], false, { includeCurrentDocument: true });
  const { tree, handoffId } = readAgentMarkdown(exported);
  expect(tree.children).toContainEqual(expect.objectContaining({ type: "code", lang: "markdown", value: baseline }));
  expect(exported).toContain("## Current project document");
  expect(exported).toContain("Latest evidence.");
  expect(exported).not.toContain("Prior transcript.");
  expect(handoffId).toBeTruthy();
  const revision = `${baseline}\n\nUse the later decision. [Current](release.plan-sources.md#m0001)\n\n${exported.trimEnd().split("\n").at(-1)}`;
  const imported = await previewAgentMarkdown(saved, revision, "decision.md");
  expect(imported.unresolved).toEqual([]);
  expect(imported.evidence.map(ref => ref.conversationId)).toEqual([first, second]);
  expect(imported.sections[0].body).toContain(old);
  const revised = await saveAgentMarkdown(saved, imported, false);
  expect(await countProjectUnorganizedMessages(revised)).toBe(0);
  await db.put("messages", sourceMessage(second, 0, "Latest evidence edited."));
  await db.put("messages", sourceMessage(second, 1, "A genuinely new message."));
  await db.put("messages", sourceMessage(second, 2, " \n"));
  expect(await countProjectUnorganizedMessages(revised, [first])).toBe(0);
  expect(await countProjectUnorganizedMessages(revised, [second, second, "unrelated"])).toBe(1);
});

it("recognizes localized and legacy source names, including reference-style links, without binding remote links", async () => {
  const db = await getDatabase();
  const source = "localized-markdown-export";
  await db.put("conversations", { id: source, platform: "claude", title: source, url: "", updatedAt: 1, messageCount: 1 });
  await db.put("messages", sourceMessage(source, 0, "Pinned text."));
  const project = await createLivingProject("Localized export", "", "zh-CN", [source]);
  const exported = await exportAgentMarkdown(project, [source], true, { includeCurrentDocument: true });
  expect(exported).not.toContain("## 当前项目正文");
  const marker = exported.trimEnd().split("\n").at(-1);
  const remote = "https://example.test/release-sources.md#m0001";
  const draft = await previewAgentMarkdown(project, [marker, "# 摘要", "[本次][source] [旧版](atlas-sources.md#m0001)",
    `[外部](${remote}) [路径](%2Ffake-sources.md#m9999) [未找到](release-sources.md#m9999)`,
    `[source]: ./${encodeURIComponent("发布计划")}-sources.md#m0001`].join("\n\n"), "summary.md");
  expect(draft.handoffFound).toBe(true);
  expect(draft.unresolved).toEqual(["m9999"]);
  expect(draft.evidence).toHaveLength(1);
  const href = wikiEvidenceHref(draft.evidence[0]);
  expect(draft.sections[0].body).toContain(`[本次](${href}) [旧版](${href})`);
  expect(draft.sections[0].body).toContain(remote);
  expect(draft.sections[0].body).toContain("%2Ffake-sources.md#m9999");
});

it("counts only uncovered message IDs by conversation, ignoring edits and removals", () => {
  const snapshot = (id: string, messages: Record<string, string>): AgentSourceSnapshot => ({ id, messages, fingerprint: "version" });
  expect(countUnorganizedAgentMessages([snapshot("first", { a: "edited", b: "new" }), snapshot("second", { a: "separate" })],
    [snapshot("first", { a: "old", removed: "old" })])).toBe(2);
  expect(countUnorganizedAgentMessages([], [snapshot("first", { removed: "old" })])).toBe(0);
});
