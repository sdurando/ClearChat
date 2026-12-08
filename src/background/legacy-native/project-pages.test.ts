import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import type { LocalAgentReply, NativeAgentReply } from "../../shared/agent-update";
import { projectIdentity } from "../../shared/project-continuation";
import { PROJECT_PAGE_SIGNAL, type ProjectPageSpec } from "../../shared/project-pages";
import { exportAgentMarkdown, previewAgentMarkdown } from "../../storage/agent-markdown";
import { getDatabase } from "../../storage/db";
import { createLivingProject } from "../../storage/focus-sessions";
import { countPageUnorganizedMessages, getProjectPage, getProjectPageRun, listProjectPages } from "../../storage/project-pages";
import { saveAgentMarkdown } from "../../storage/sidecar-projects";
import { createProjectPages } from "./project-pages";

const fixtureSpec = (title: string, cite: string[] = ["m0001"]): ProjectPageSpec => ({
  version: 1, kind: "study", title, subtitle: "", summary: "Context",
  sections: [{ id: "notes", heading: "Notes", type: "prose", body: title, cite }],
});
const draft = (title: string, cite?: string[]) => ({ ok: true, markdown: JSON.stringify(fixtureSpec(title, cite)) } as const);
type Agent = NonNullable<Parameters<typeof createProjectPages>[0]>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const db = await getDatabase();
  const sourceId = crypto.randomUUID(), other = crypto.randomUUID();
  const now = Date.now();
  for (const id of [sourceId, other]) await db.put("conversations", {
    id, title: id, platform: "claude", url: "", messageCount: 1, updatedAt: now, importState: "complete", hydrationState: "hydrated",
  });
  const put = (index: number, content: string, chat = sourceId) => db.put("messages", {
    id: chat + "-" + index, conversationId: chat, role: "user", content, preview: content, contentHash: content,
    messageIndex: index, createdAt: now + index, updatedAt: now + index,
  });
  const project = await createLivingProject("Study notes", "Review the evidence", "en", [sourceId, other]);
  const projectId = projectIdentity(project);
  const set = vi.fn(async () => {});
  vi.stubGlobal("chrome", { storage: { local: { set } } });
  const generate = { type: "ATLAS_PAGE_GENERATE", projectId, agent: "codex", sourceMode: "conversations", sourceIds: [sourceId] } as const;
  return { db, sourceId, project, projectId, other, put, set, generate: { ...generate, sourceIds: [...generate.sourceIds] } };
}
const settled = (id: string, status: "idle" | "failed") => vi.waitFor(async () => {
  expect(await getProjectPageRun(id)).toMatchObject({ status });
}, { interval: 15 });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("generates from the confirmed scope, pins citations, emits progress and leaves a local version", async () => {
  const { db, put, sourceId, projectId, project, other, set, generate } = await fixture();
  await put(0, "An original derivation.");
  await put(1, "Ignored by the confirmed goal.");
  await put(0, "Private conversation.", other);
  await db.put("focusSessions", { ...project, sourceConversationIds: [sourceId], scope: { kind: "goal", blocks: [
    { conversationId: sourceId, title: "First block", messageIds: [sourceId + "-0"], messageSignatures: {} },
  ] } });
  const result = deferred<LocalAgentReply>();
  const agent = vi.fn<Agent>((_request, hooks) => {
    hooks.onProgress({ phase: "writing", charsGenerated: 73, previewTail: "Generating" });
    return result.promise;
  });
  const pages = createProjectPages(agent);
  expect(await pages.handle({ ...generate, sourceIds: [crypto.randomUUID()] })).toEqual({ ok: false, code: "source_scope" });
  expect(await pages.handle({ ...generate, instruction: "Highlight the derivation." })).toEqual({ ok: true });
  await vi.waitFor(async () => expect(await getProjectPageRun(projectId)).toMatchObject({ status: "running",
    progress: { phase: "writing", messageCount: 1, sourceCount: 1, charsGenerated: 73, previewTail: "Generating" } }), { interval: 15 });
  expect(await pages.handle(generate)).toEqual({ ok: false, code: "busy" });
  const prompt = agent.mock.calls[0][0].prompt;
  expect(prompt).toContain("### #m0001");
  expect(prompt).toContain("An original derivation.");
  expect(prompt).toContain('"userInstruction":"Highlight the derivation."');
  expect(prompt).not.toMatch(/Private conversation|Ignored by the confirmed goal/u);
  result.resolve({ ok: true, markdown: "```json\n" + draft("Initial", ["m0001", "m0432"]).markdown + "\n```" });
  await settled(projectId, "idle");
  const [page] = await listProjectPages(projectId);
  expect(page).toMatchObject({ version: 1, title: "Initial", sourceIds: [sourceId],
    warnings: [{ code: "unresolved_citations", references: ["m0432"] }], metrics: { messageCount: 1, citationCount: 1 },
    evidence: [{ id: "m0001", conversationId: sourceId, messageId: sourceId + "-0" }] });
  expect(page.html).toContain("An original derivation.");
  expect(page.html).not.toContain("m0432");
  expect(await db.get("agentMarkdownHandoffs", page.handoffId!)).toMatchObject({ projectId, sources: [{ messageIds: [sourceId + "-0"] }] });
  expect((await db.get("sourceVersions", page.evidence[0].sourceVersionId!))?.messages.map(message => message.content)).toEqual(["An original derivation."]);
  expect(set).toHaveBeenCalledWith({ [PROJECT_PAGE_SIGNAL]: expect.objectContaining({ projectId }) });
});

it("uses the saved project document and keeps its pinned original references", async () => {
  const { put, projectId, project, sourceId, other, generate } = await fixture();
  await put(0, "A quoted detail.");
  await put(0, "Unrelated raw text.", other);
  const exportText = await exportAgentMarkdown(project, [sourceId], false);
  const marker = /<!-- chatatlas-handoff:v1 [\w-]+ -->/u.exec(exportText)![0];
  const markdown = await previewAgentMarkdown(project, "# Project document\n\nCurrent summary. [Detail](atlas-sources.md#m0001)\n\n" + marker, "project.md");
  await saveAgentMarkdown(project, markdown, false);
  await put(1, "Still unorganized.");
  const agent = vi.fn<Agent>().mockResolvedValue(draft("From document"));
  const pages = createProjectPages(agent);
  expect(await pages.handle({ ...generate, sourceMode: "project_doc", sourceIds: [] })).toEqual({ ok: true });
  await settled(projectId, "idle");
  const prompt = agent.mock.calls[0][0].prompt;
  expect(prompt).toContain("Current summary. [Detail](#m0001)");
  expect(prompt).not.toMatch(/Unrelated raw text|Still unorganized|A quoted detail/u);
  const [page] = await listProjectPages(projectId);
  expect(page).toMatchObject({ sourceMode: "project_doc", sourceIds: [sourceId], evidence: [{ id: "m0001", excerpt: "A quoted detail." }] });
  expect(await (await getDatabase()).get("agentMarkdownHandoffs", page.handoffId!)).toMatchObject({
    includesCurrentDocument: true, sources: [{ conversationId: sourceId }],
  });
  expect(await countPageUnorganizedMessages(page, project)).toBe(1);
});

it("sends only added and edited messages on incremental updates, then refines without reopening sources", async () => {
  const { put, projectId, project, sourceId, generate } = await fixture();
  await put(0, "Keep this earlier quote.");
  await put(1, "Old statement.");
  const agent = vi.fn<Agent>()
    .mockResolvedValueOnce(draft("Initial"))
    .mockResolvedValueOnce(draft("Revised", ["m0001", "m0002", "m0003"]))
    .mockResolvedValueOnce(draft("Concise", []));
  const pages = createProjectPages(agent);
  await pages.handle(generate);
  await settled(projectId, "idle");
  const [original] = await listProjectPages(projectId);
  await put(1, "Edited statement.");
  await put(2, "New statement.");
  expect(await countPageUnorganizedMessages(original, project)).toBe(1);
  const update = { type: "ATLAS_PAGE_UPDATE", projectId, pageId: original.id, agent: "claude", mode: "incremental" } as const;
  expect(await pages.handle(update)).toEqual({ ok: true });
  await settled(projectId, "idle");
  const prompt = agent.mock.calls[1][0].prompt;
  expect(prompt).toContain('"existingSpec":');
  expect(prompt).toMatch(/Edited statement.*New statement/u);
  expect(prompt).not.toMatch(/Keep this earlier quote|Old statement/u);
  const [updated, old] = await listProjectPages(projectId);
  expect(old).toEqual(original);
  expect(updated).toMatchObject({ version: 2, previousId: original.id, evidence: [
    original.evidence[0], { id: "m0002", messageId: sourceId + "-1" }, { id: "m0003", messageId: sourceId + "-2" },
  ] });
  expect(await countPageUnorganizedMessages(updated, project)).toBe(0);
  await put(3, "Unsent later statement.");
  expect(await pages.handle({ ...update, pageId: updated.id, mode: "refine", instruction: "  Make it concise.  " })).toEqual({ ok: true });
  await settled(projectId, "idle");
  expect(agent.mock.calls[2][0].prompt).toContain('"userInstruction":"Make it concise."');
  expect(agent.mock.calls[2][0].prompt).toContain('"sourceExcerpt":[]');
  expect(agent.mock.calls[2][0].prompt).not.toContain("Unsent later statement.");
  const [refined] = await listProjectPages(projectId);
  expect(refined).toMatchObject({ version: 3, previousId: updated.id, covered: updated.covered, evidence: updated.evidence });
  expect(await pages.handle({ type: "ATLAS_PAGE_DELETE", projectId: "different-project", pageId: original.id })).toEqual({ ok: false, code: "page_missing" });
  expect(await pages.handle({ type: "ATLAS_PAGE_DELETE", projectId, pageId: original.id })).toEqual({ ok: true });
  expect(await getProjectPage(original.id)).toBeUndefined();
  expect(await getProjectPage(refined.id)).toEqual(refined);
});

it("cancels using the native run ID and silently resets the state", async () => {
  const { put, projectId, generate, set } = await fixture();
  await put(0, "A source.");
  const postMessage = vi.fn(), disconnect = vi.fn();
  let receive: ((reply: NativeAgentReply) => void) | undefined;
  const connectNative = vi.fn(() => ({ postMessage, disconnect,
    onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
    onDisconnect: { addListener: vi.fn() },
  }));
  vi.stubGlobal("chrome", { storage: { local: { set } }, runtime: { connectNative } });
  const pages = createProjectPages();
  expect(await pages.handle(generate)).toEqual({ ok: true });
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "run", runId: expect.any(String) })));
  const runId = postMessage.mock.calls[0][0].runId;
  expect(await pages.handle({ type: "ATLAS_PAGE_CANCEL", projectId })).toEqual({ ok: true });
  expect(postMessage).toHaveBeenLastCalledWith({ type: "run_cancel", runId });
  expect(disconnect).toHaveBeenCalledTimes(1);
  receive!(draft("Stale result"));
  const state = await getProjectPageRun(projectId);
  expect(state).toMatchObject({ status: "idle" });
  expect(state?.failure).toBeUndefined();
  expect(state?.progress).toBeUndefined();
  expect(await listProjectPages(projectId)).toEqual([]);
});

it("preserves earlier pages on invalid JSON and declines to publish a result after source changes", async () => {
  const { put, projectId, generate } = await fixture();
  await put(0, "Initial.");
  const last = deferred<LocalAgentReply>();
  const agent = vi.fn<Agent>()
    .mockResolvedValueOnce(draft("Saved"))
    .mockResolvedValueOnce({ ok: true, markdown: "This is not valid JSON." })
    .mockReturnValueOnce(last.promise);
  const pages = createProjectPages(agent);
  await pages.handle(generate);
  await settled(projectId, "idle");
  const [original] = await listProjectPages(projectId);
  await put(1, "New content.");
  const update = { type: "ATLAS_PAGE_UPDATE", projectId, pageId: original.id, mode: "incremental", agent: "codex" } as const;
  await pages.handle(update);
  await settled(projectId, "failed");
  expect(await getProjectPageRun(projectId)).toMatchObject({ failure: "invalid_draft" });
  expect(await listProjectPages(projectId)).toEqual([original]);
  await pages.handle(update);
  await vi.waitFor(() => expect(agent).toHaveBeenCalledTimes(3));
  await put(2, "Arrived during generation.");
  last.resolve(draft("Stale", ["m0002"]));
  await settled(projectId, "failed");
  expect(await getProjectPageRun(projectId)).toMatchObject({ failure: "source_changed" });
  expect(await listProjectPages(projectId)).toEqual([original]);
});

it("recovers an interrupted run after background restart without removing pages", async () => {
  const { db, projectId } = await fixture();
  await db.put("projectPageRuns", { id: projectId, mode: "create", status: "running", agent: "codex", updatedAt: 1,
    progress: { phase: "writing", startedAt: 1, sourceCount: 1, messageCount: 1, promptChars: 60 } });
  await createProjectPages().restore();
  const run = await getProjectPageRun(projectId);
  expect(run).toMatchObject({ status: "failed", failure: "interrupted" });
  expect(run?.progress).toBeUndefined();
});
