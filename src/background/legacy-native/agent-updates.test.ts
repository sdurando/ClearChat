import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { AGENT_AUTO_MIN_NEW_MESSAGES, AGENT_HOST_RESPONSE_TIMEOUT, AGENT_INSTRUCTION_LIMIT, AGENT_UPDATE_DELAY,
  type LocalAgentReply, type LocalAgentRequest, type NativeAgentReply } from "../../shared/agent-update";
import { projectIdentity } from "../../shared/project-continuation";
import { getDatabase } from "../../storage/db";
import { createLivingProject } from "../../storage/focus-sessions";
import { applyLocalAgentDraft, saveProjectMarkdownText } from "../../storage/sidecar-projects";
import { createAgentUpdates } from "./agent-updates";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("preserves Host detection details and sends explicit picker and path changes", async () => {
  const path = "C:/Fixture/codex.exe";
  const details = { ok: true, agents: ["codex", "gemini"], agentDetails: {
    codex: { available: true, source: "desktop", path, supportsSummarize: true, supportsCodeTask: true },
  } };
  let reply: unknown = details;
  const post = vi.fn<(message: LocalAgentRequest) => void>();
  const connectNative = vi.fn(() => {
    let receive: (value: unknown) => void = () => {};
    return { disconnect: vi.fn(), onDisconnect: { addListener: vi.fn() }, onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      postMessage: (message: LocalAgentRequest) => { post(message); receive(reply); } };
  });
  vi.stubGlobal("chrome", { runtime: { connectNative } });
  const updates = createAgentUpdates();
  expect(await updates.handle({ type: "ATLAS_AGENT_CONNECT" })).toEqual(details);
  reply = { ok: true, agents: ["codex"] };
  expect(await updates.handle({ type: "ATLAS_AGENT_CONNECT" })).toEqual(reply);
  reply = { ok: true, path };
  expect(await updates.handle({ type: "ATLAS_AGENT_PICK_PATH", agent: "codex", zh: true })).toEqual(reply);
  expect(post).toHaveBeenLastCalledWith({ type: "agent_pick_path", agent: "codex", zh: true });
  reply = details;
  expect(await updates.handle({ type: "ATLAS_AGENT_SET_PATH", agent: "codex", path })).toEqual(details);
  expect(post).toHaveBeenLastCalledWith({ type: "agent_set_path", agent: "codex", path });
  expect(await updates.handle({ type: "ATLAS_AGENT_SET_PATH", agent: "codex", path: "" })).toEqual(details);
  expect(post).toHaveBeenLastCalledWith({ type: "agent_set_path", agent: "codex", path: "" });
  reply = { ok: false, code: "invalid_path" };
  expect(await updates.handle({ type: "ATLAS_AGENT_SET_PATH", agent: "codex", path })).toEqual(reply);
  reply = { ok: false, code: "agent_failed" };
  expect(await updates.handle({ type: "ATLAS_AGENT_PICK_PATH" })).toEqual({ ok: false, code: "upgrade" });
});

it("sends only authorized changes to the chosen CLI, keeps originals pinned and rejects a stale draft", async () => {
  const db = await getDatabase();
  let time = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => time);
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}), create: async () => {} } });
  for (const id of ["allowed-agent-source", "excluded-agent-source"]) {
    await db.put("conversations", { id, platform: "claude", title: id, url: "", updatedAt: time,
      messageCount: 1, importState: "complete", hydrationState: "hydrated" });
  }
  const message = (conversationId: string, index: number, content: string) => db.put("messages", {
    id: `${conversationId}-${index}`, conversationId, role: "user", messageIndex: index, content, preview: content,
    contentHash: content, createdAt: time + index, updatedAt: time + index,
  });
  const allowed = "allowed-agent-source", excluded = "excluded-agent-source";
  await message(allowed, 0, "Earlier proposal was Thursday.");
  await message(allowed, 1, "Agreed to release on Friday.");
  await message(excluded, 0, "Private unrelated note.");
  const project = await createLivingProject("Release", "", "en", [allowed, excluded]);
  const id = projectIdentity(project);
  const mock = vi.fn<(request: LocalAgentRequest) => Promise<LocalAgentReply>>().mockResolvedValue({
    ok: true, markdown: "# Release\n\nAgreed to release on Friday. [Decision](atlas-sources.md#m0002)",
  });
  const updates = createAgentUpdates(mock);
  const configure = (projectId: string, agent: "codex" | "claude", run: boolean, instruction?: string) => updates.handle({
    type: "ATLAS_AGENT_CONFIGURE", projectId, agent, sourceIds: [allowed], auto: true, run, instruction,
  });
  expect(await configure(project.id, "codex", true, "x".repeat(AGENT_INSTRUCTION_LIMIT + 1))).toEqual({ ok: false, code: "too_large" });
  expect(await configure(project.id, "codex", true, "  Highlight decisions.  ")).toEqual({ ok: true });
  await vi.waitFor(async () => expect((await db.get("agentUpdates", id))?.status).toBe("ready"));
  const first = (await db.get("agentUpdates", id))!.draft!;
  const oldCitation = first.update.evidence[0];
  expect(mock.mock.calls[0][0]).toMatchObject({ type: "run", agent: "codex", runId: first.token, prompt: expect.stringContaining("Agreed to release on Friday.") });
  expect(mock.mock.calls[0][0]).toMatchObject({ prompt: expect.stringContaining('"userInstruction":"Highlight decisions."') });
  expect(mock.mock.calls[0][0]).not.toEqual(expect.objectContaining({ prompt: expect.stringContaining("Private unrelated note.") }));
  expect((await db.get("focusSessions", project.id))?.sections).toEqual([]);
  const saved = await applyLocalAgentDraft(project, first.token, false);
  expect(saved.previousSessionId).toBe(project.id);

  expect(await configure(saved.id, "claude", false)).toEqual({ ok: true });
  await updates.onCapture(excluded);
  expect((await db.get("agentUpdates", id))?.dueAt).toBeUndefined();
  await message(allowed, 2, "Compatibility check by Wednesday.");
  await updates.onCapture(allowed);
  time += AGENT_UPDATE_DELAY;
  await updates.onAlarm();
  expect(mock).toHaveBeenCalledTimes(1);
  mock.mockResolvedValueOnce({ ok: true, markdown: `${saved.sections[0].body}\n\nCompatibility check by Wednesday. [Test](atlas-sources.md#m0002)` });
  expect(await configure(saved.id, "claude", true)).toEqual({ ok: true });
  await vi.waitFor(async () => expect((await db.get("agentUpdates", id))?.status).toBe("ready"));
  const request = mock.mock.calls[1][0];
  expect(request).toMatchObject({ type: "run", agent: "claude", prompt: expect.stringContaining("Compatibility check by Wednesday.") });
  expect(request).not.toEqual(expect.objectContaining({ prompt: expect.stringContaining("Earlier proposal was Thursday.") }));
  expect(request).not.toEqual(expect.objectContaining({ prompt: expect.stringContaining("Highlight decisions.") }));
  const second = (await db.get("agentUpdates", id))!.draft!;
  expect(second.update.evidence).toContainEqual(oldCitation);
  expect(second.update.evidence.at(-1)?.messageId).toBe(`${allowed}-2`);
  expect(second.warnings).toEqual([]);
  expect(second).toMatchObject({ origin: "manual", metrics: { sourceCount: 1, messageCount: 1, citationCount: 2 } });
  await message(allowed, 2, "Compatibility check moved to Thursday.");
  await expect(applyLocalAgentDraft(saved, second.token, false)).rejects.toThrow("The document or its sources changed");
  expect((await db.get("agentUpdates", id))?.draft?.token).toBe(second.token);
  await updates.handle({ type: "ATLAS_AGENT_PAUSE", projectId: id });
  await updates.onCapture(allowed);
  expect(await db.get("agentUpdates", id)).toMatchObject({ auto: false, status: "ready" });
  expect((await db.get("agentUpdates", id))?.dueAt).toBeUndefined();
});

it("starts a sidebar draft with the explicitly linked current chat and preserves the request ID", async () => {
  const db = await getDatabase();
  const allowed = "sidebar-current-source", other = "sidebar-other-source";
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}) } });
  for (const id of [allowed, other]) {
    await db.put("conversations", { id, platform: "gemini", title: id, url: "", updatedAt: 1, messageCount: 1 });
    await db.put("messages", { id: id + "-message", conversationId: id, role: "user", messageIndex: 0,
      content: id + " contents", preview: id, contentHash: id, createdAt: 1, updatedAt: 1 });
  }
  const project = await createLivingProject("Sidebar run", "", "en", [allowed, other]);
  const projectId = projectIdentity(project);
  const runner = vi.fn<(request: LocalAgentRequest) => Promise<LocalAgentReply>>().mockResolvedValue({
    ok: true, markdown: "# Progress\n\nA new decision. [Source](atlas-sources.md#m0001)",
  });
  const updates = createAgentUpdates(runner);
  const request = { type: "ATLAS_AGENT_SIDECAR_RUN" as const, projectId, versionId: project.id, updatedAt: project.updatedAt,
    conversationId: allowed, requestId: crypto.randomUUID(), instruction: "Lead with the decision." };
  expect(await updates.runFromSidecar({ ...request, conversationId: "unrelated" })).toEqual({ ok: false, code: "source_changed" });
  expect(await updates.runFromSidecar(request)).toEqual({ ok: true });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", projectId)).toMatchObject({
    status: "ready", requestId: request.requestId, sourceIds: [allowed], draft: { baseId: project.id },
  }));
  expect(runner).toHaveBeenCalledTimes(1);
  expect(runner.mock.calls[0][0]).toMatchObject({ type: "run", agent: "codex", prompt: expect.stringContaining(allowed + " contents") });
  expect(runner.mock.calls[0][0]).toMatchObject({ prompt: expect.stringContaining('"userInstruction":"Lead with the decision."') });
  expect(JSON.stringify(runner.mock.calls[0])).not.toContain(other + " contents");
  expect((await db.get("focusSessions", project.id))?.sections).toEqual([]);
});

async function updateProject(name: string) {
  const db = await getDatabase();
  const source = `${name}-source`;
  await db.put("conversations", { id: source, platform: "claude", title: name, url: "", updatedAt: 1, messageCount: 2 });
  const message = (index: number, content: string) => db.put("messages", { id: `${source}-${index}`, conversationId: source,
    role: "user", messageIndex: index, content, preview: content, contentHash: content, createdAt: 1, updatedAt: 1 });
  await message(0, "Earlier context.");
  const project = await createLivingProject(name, "", "en", [source]);
  const configure = (updates: ReturnType<typeof createAgentUpdates>, projectId = project.id, instruction?: string) => updates.handle({
    type: "ATLAS_AGENT_CONFIGURE", projectId, agent: "codex", sourceIds: [source], auto: false, run: true, instruction,
  });
  return { db, project, source, message, configure };
}

it("keeps the native port open for progress, cancels silently, and still accepts a legacy terminal-only reply", async () => {
  const { db, project, configure } = await updateProject("document-progress");
  const id = projectIdentity(project);
  const sent = vi.fn<(request: LocalAgentRequest) => void>();
  const received: Array<(reply: NativeAgentReply) => void> = [];
  const disconnect = vi.fn();
  vi.stubGlobal("chrome", { storage: { local: { set: vi.fn(async () => {}) } }, alarms: { get: async () => ({}) }, runtime: {
    connectNative: () => ({ disconnect, postMessage: sent, onDisconnect: { addListener: vi.fn() },
      onMessage: { addListener: (listener: (reply: NativeAgentReply) => void) => received.push(listener) } }),
  } });
  const updates = createAgentUpdates();
  expect(await configure(updates)).toEqual({ ok: true });
  await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  const request = sent.mock.calls[0][0];
  expect(request.type).toBe("run");
  if (request.type !== "run") throw Error("Unexpected Host request");
  expect(await db.get("agentUpdates", id)).toMatchObject({ runTrigger: "manual", progress: {
    phase: "preparing", startedAt: expect.any(Number), sourceCount: 1, messageCount: 1, promptChars: request.prompt.length,
  } });
  received[0]({ ok: true, progress: { phase: "thinking", cancellable: true } });
  await vi.waitFor(async () => expect((await db.get("agentUpdates", id))?.progress?.phase).toBe("thinking"));
  received[0]({ ok: true, progress: { phase: "writing", charsGenerated: 750, latestHeading: "Review", previewTail: "x".repeat(750) } });
  await vi.waitFor(async () => expect((await db.get("agentUpdates", id))?.progress).toMatchObject({
    phase: "writing", charsGenerated: 750, latestHeading: "Review", previewTail: "x".repeat(600), sourceCount: 1,
  }), { timeout: 1500 });
  expect(disconnect).not.toHaveBeenCalled();
  expect(await updates.handle({ type: "ATLAS_AGENT_CANCEL", projectId: id })).toEqual({ ok: true });
  expect(sent).toHaveBeenLastCalledWith({ type: "run_cancel", runId: request.runId });
  expect(disconnect).toHaveBeenCalledOnce();
  received[0]({ ok: true, markdown: "# Late body" });
  expect(await db.get("agentUpdates", id)).toMatchObject({ status: "current", failure: undefined, progress: undefined, running: undefined });
  expect((await db.get("agentUpdates", id))?.draft).toBeUndefined();

  expect(await configure(updates)).toEqual({ ok: true });
  await vi.waitFor(() => expect(received).toHaveLength(2));
  received[1]({ ok: true, markdown: "# Review\n\nA decision. [Source](atlas-sources.md#m0001)" });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", id)).toMatchObject({ status: "ready", progress: undefined, draft: {
    origin: "manual", metrics: { durationMs: expect.any(Number), sourceCount: 1, messageCount: 1, citationCount: 1 },
  } }));
});

it("debounces auto capture, gates small increments and replaces auto drafts only after a successful refresh", async () => {
  const { db, project, message, source } = await updateProject("automatic-refresh");
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}) } });
  const id = projectIdentity(project);
  const runner = vi.fn<(request: LocalAgentRequest) => Promise<LocalAgentReply>>().mockResolvedValue({ ok: true, markdown: "# Auto draft\n\nFirst decisions." });
  const updates = createAgentUpdates(runner);
  expect(await updates.handle({ type: "ATLAS_AGENT_CONFIGURE", projectId: project.id, agent: "codex", sourceIds: [source], auto: true, run: false })).toEqual({ ok: true });
  const captured = () => updates.onCapture(source);
  const trigger = async () => { now += AGENT_UPDATE_DELAY; await updates.onAlarm(); };
  for (let i = 1; i < AGENT_AUTO_MIN_NEW_MESSAGES - 1; i++) await message(i, `Saved message ${i}`);
  await captured();
  now += AGENT_UPDATE_DELAY - 1;
  await captured();
  now += 1;
  await updates.onAlarm();
  expect(await db.get("agentUpdates", id)).toMatchObject({ status: "queued", dueAt: now + AGENT_UPDATE_DELAY - 1 });
  await trigger();
  expect(runner).not.toHaveBeenCalled();
  expect(await db.get("agentUpdates", id)).toMatchObject({ status: "current", dueAt: undefined, failure: undefined });

  await message(9, "Tenth saved message");
  await captured();
  await trigger();
  const original = (await db.get("agentUpdates", id))!.draft!;
  expect(original).toMatchObject({ origin: "auto", metrics: { messageCount: 10 } });
  expect(runner).toHaveBeenCalledTimes(1);
  for (let i = 10; i < 19; i++) await message(i, `Follow-up ${i}`);
  await captured();
  await trigger();
  expect(runner).toHaveBeenCalledTimes(1);
  expect(await db.get("agentUpdates", id)).toMatchObject({ status: "ready", dueAt: undefined, draft: { token: original.token } });

  let complete: (reply: LocalAgentReply) => void = () => {};
  runner.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await message(19, "Tenth follow-up");
  await captured();
  const refreshing = trigger();
  await vi.waitFor(async () => expect(await db.get("agentUpdates", id)).toMatchObject({ status: "running", draft: { token: original.token } }));
  await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(2));
  complete({ ok: false, code: "agent_failed" });
  await refreshing;
  expect(await db.get("agentUpdates", id)).toMatchObject({ status: "ready", draft: { token: original.token } });

  runner.mockResolvedValueOnce({ ok: true, markdown: "# Refreshed\n\nAll decisions." });
  await message(20, "Last follow-up");
  await captured();
  await trigger();
  expect(await db.get("agentUpdates", id)).toMatchObject({ status: "ready", draft: {
    token: expect.not.stringMatching(original.token), origin: "auto", metrics: { messageCount: 21 },
  } });
  expect(runner.mock.calls[2][0]).toMatchObject({ prompt: expect.stringContaining("Earlier context.") });
  expect((await db.get("focusSessions", project.id))?.sections).toEqual([]);

  const state = (await db.get("agentUpdates", id))!;
  for (const origin of [undefined, "manual"] as const) {
    await db.put("agentUpdates", { ...state, draft: { ...state.draft!, origin } });
    for (let i = 21; i < 31; i++) await message(i, `More content ${i}`);
    await captured();
    await trigger();
    expect(runner).toHaveBeenCalledTimes(3);
    expect((await db.get("agentUpdates", id))?.draft?.token).toBe(state.draft!.token);
  }
  await updates.handle({ type: "ATLAS_AGENT_PAUSE", projectId: id });
});

it("keeps a reviewable draft with unresolved citations and warns when only neighboring context is cited", async () => {
  const { db, project, source, message, configure } = await updateProject("warning-draft");
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}) } });
  const runner = vi.fn<(request: LocalAgentRequest) => Promise<LocalAgentReply>>().mockResolvedValueOnce({
    ok: true, markdown: "# Summary\n\nEarlier context. [Source](atlas-sources.md#m0001)",
  }).mockResolvedValueOnce({ ok: true, markdown: ["<!-- chatatlas-handoff:v1 agent-echo -->", "# Summary",
    "Earlier context. [Context](project-sources.md#m0001)\n\nDraft update. [Missing](project-sources.md#m9999)"].join("\n\n") });
  const updates = createAgentUpdates(runner);
  const id = projectIdentity(project);
  expect(await configure(updates)).toEqual({ ok: true });
  await vi.waitFor(async () => expect((await db.get("agentUpdates", id))?.status).toBe("ready"));
  const first = (await db.get("agentUpdates", id))!.draft!;
  const saved = await applyLocalAgentDraft(project, first.token, false);

  await message(1, "New decision.");
  expect(await configure(updates, saved.id)).toEqual({ ok: true });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", id)).toMatchObject({
    status: "ready", draft: { warnings: [{ code: "unresolved_citations", references: ["m9999"] }, { code: "no_new_message_citations" }],
      update: { handoffFound: true, evidence: [{ messageId: `${source}-0` }] } },
  }));
  const state = (await db.get("agentUpdates", id))!;
  expect(state.covered?.[0].messages).not.toHaveProperty(`${source}-1`);
  expect(state.draft?.update.sections[0].body).toContain("Draft update.");
  expect((await applyLocalAgentDraft(saved, state.draft!.token, false)).previousSessionId).toBe(saved.id);
  expect((await db.get("agentUpdates", id))?.covered?.[0].messages).toHaveProperty(`${source}-1`);
});

it("allows instruction-only revisions and keeps an unchanged preview without marking new messages covered", async () => {
  const { db, project, source, message, configure } = await updateProject("instruction-revision");
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}) } });
  const document = "# Summary\n\nSaved edit.";
  const saved = await saveProjectMarkdownText(project, "Summary", document, false);
  const id = projectIdentity(saved);
  const runner = vi.fn<(request: LocalAgentRequest) => Promise<LocalAgentReply>>().mockResolvedValue({ ok: true, markdown: document });
  const updates = createAgentUpdates(runner);
  expect(await configure(updates, saved.id)).toEqual({ ok: true });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", id)).toMatchObject({
    status: "ready", draft: { warnings: [{ code: "no_new_message_citations" }] },
  }));
  const first = (await db.get("agentUpdates", id))!;
  expect(first.covered).toBeUndefined();
  await applyLocalAgentDraft(saved, first.draft!.token, false);

  expect(await configure(updates, saved.id, "Keep the wording.")).toEqual({ ok: true });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", id)).toMatchObject({ status: "ready", draft: { warnings: [] } }));
  expect(runner.mock.calls[1][0]).toMatchObject({ prompt: expect.stringContaining('"userInstruction":"Keep the wording."') });
  expect(runner.mock.calls[1][0]).toMatchObject({ prompt: expect.stringContaining('"sourceExcerpt":""') });
  const second = (await db.get("agentUpdates", id))!;
  expect(second.instruction).toBeUndefined();
  await updates.handle({ type: "ATLAS_AGENT_DISCARD", projectId: id, token: second.draft!.token });
  await message(1, "Another message.");
  expect((await db.get("agentUpdates", id))?.covered?.[0].messages).not.toHaveProperty(`${source}-1`);
});

it("preserves a classified native Host failure and its detail within the extended response window", async () => {
  const { db, project, configure } = await updateProject("native-failure");
  const timeout = vi.spyOn(globalThis, "setTimeout");
  let receive: (reply: LocalAgentReply) => void = () => {};
  let closed = () => {};
  const disconnect = vi.fn(() => closed());
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}) }, runtime: {
    connectNative: () => ({ disconnect, onDisconnect: { addListener: (listener: typeof closed) => { closed = listener; } },
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      postMessage: () => receive({ ok: false, code: "auth_required", detail: "Sign in to the local agent first." }),
    }),
  } });
  expect(await configure(createAgentUpdates())).toEqual({ ok: true });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", projectIdentity(project))).toMatchObject({
    status: "failed", failure: "auth_required", failureDetail: "Sign in to the local agent first.",
  }));
  expect(timeout).toHaveBeenCalledWith(expect.any(Function), AGENT_HOST_RESPONSE_TIMEOUT);
  expect(disconnect).toHaveBeenCalledTimes(1);
});

it("does not publish a draft when an authorized source is edited during a manual run", async () => {
  const { db, project, message, configure } = await updateProject("source-edit-during-draft");
  vi.stubGlobal("chrome", { storage: { local: { set: async () => {} } }, alarms: { get: async () => ({}) } });
  let complete: (value: LocalAgentReply) => void = () => {};
  const pending = new Promise<LocalAgentReply>(resolve => { complete = resolve; });
  const runner = vi.fn(() => pending);
  expect(await configure(createAgentUpdates(runner))).toEqual({ ok: true });
  await vi.waitFor(() => expect(runner).toHaveBeenCalledOnce());
  await message(0, "Edited after the Agent started.");
  complete({ ok: true, markdown: "# Summary\n\nEarlier context. [Source](atlas-sources.md#m0001)" });
  await vi.waitFor(async () => expect(await db.get("agentUpdates", projectIdentity(project))).toMatchObject({
    status: "failed", failure: "source_changed",
  }));
  expect((await db.get("agentUpdates", projectIdentity(project)))?.draft).toBeUndefined();
});
