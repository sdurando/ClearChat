import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { handleAgentTask } from "./agent-tasks";
import { TASK_SOURCE_LIMIT, taskDraftKey, taskReviewText, type AgentTaskDraft, type NativeTaskReply, type NativeTaskRequest } from "../../shared/agent-task";
import { createLivingProject } from "../../storage/focus-sessions";
import { getDatabase } from "../../storage/db";
import { saveProjectMarkdownText } from "../../storage/sidecar-projects";

afterEach(() => vi.unstubAllGlobals());

it("starts direct tasks from trusted pages with optional project context and rejects invalid or competing starts", async () => {
  const db = await getDatabase();
  const first = await createLivingProject("Direct work", "Improve the guide", "en");
  const project = await saveProjectMarkdownText(first, "Current Guide", "# Current Guide\n\nPrivate about the project.", false);
  const projectId = project.canvasId!;
  const repository = "C:/Fixture/direct";
  await db.put("agentTaskRepositories", { projectId, repository });
  const web = { id: "fixture", url: "https://claude.ai/chat/fixture" };
  const sidecar = { id: "fixture", url: "chrome-extension://fixture/sidecar.html?native=1" };
  const atlas = { id: "fixture", url: "chrome-extension://fixture/atlas.html" };
  const progress = { worktree: "C:/Fixture/direct-worktree", branch: "specleaf/task-fixture", base: "a".repeat(40) };
  const result = { ...progress, files: ["README.md"], checks: [], summary: "Updated." };
  let repositoryReply: NativeTaskReply = { ok: true, repository };
  let installed: "codex" | "claude" = "codex";
  const runs: Array<{ request: Extract<NativeTaskRequest, { type: "task_run" }>; complete: () => void }> = [];
  const connectNative = vi.fn(() => {
    let receive: (reply: NativeTaskReply) => void = () => {};
    return { onMessage: { addListener: (fn: typeof receive) => { receive = fn; } }, onDisconnect: { addListener: vi.fn() }, disconnect: vi.fn(),
      postMessage: (request: NativeTaskRequest) => {
        if (request.type === "task_list_agents") receive({ ok: true, agents: [installed] });
        if (request.type === "task_repo") receive(repositoryReply);
        if (request.type === "task_run") {
          runs.push({ request, complete: () => receive({ ok: true, result }) });
          receive({ ok: true, progress });
        }
      },
    };
  });
  vi.stubGlobal("chrome", { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}`, connectNative },
    storage: { local: { set: async () => undefined } } });
  const start = { type: "ATLAS_TASK_START_DIRECT" as const, projectId, versionId: project.id, versionUpdatedAt: project.updatedAt,
    instruction: "Update the heading.\nKeep the examples.", acceptance: "Examples remain visible", repository };
  expect(await handleAgentTask(start, web)).toEqual({ ok: false });
  expect(await handleAgentTask({ ...start, instruction: " \n" }, atlas)).toMatchObject({ ok: false, code: "invalid_task" });
  expect(await handleAgentTask({ ...start, versionId: first.id }, atlas)).toMatchObject({ ok: false, code: "version_changed" });
  expect(await handleAgentTask({ ...start, repository: "C:/Other" }, sidecar)).toMatchObject({ ok: false, code: "repository_changed" });
  expect(connectNative).not.toHaveBeenCalled();
  installed = "claude";
  expect(await handleAgentTask(start, sidecar)).toMatchObject({ ok: false, code: "agent_missing" });
  installed = "codex";
  repositoryReply = { ok: false, code: "repository" };
  expect(await handleAgentTask(start, sidecar)).toMatchObject({ ok: false, code: "repository" });
  repositoryReply = { ok: true, repository };

  const replies = await Promise.all([handleAgentTask(start, atlas), handleAgentTask(start, sidecar)]);
  expect(replies).toContainEqual({ ok: false, code: "busy" });
  expect(runs).toHaveLength(1);
  const { request } = runs[0];
  expect(replies).toContainEqual({ ok: true, taskId: request.id });
  expect(request).toMatchObject({ type: "task_run", agent: "codex", repository });
  expect(request.prompt).toContain("Private about the project.");
  expect(request.prompt).toContain("Examples remain visible");
  await vi.waitFor(async () => expect(await db.get("agentTasks", request.id)).toMatchObject({ status: "running", progress, source: {
    conversationId: "", title: "Update the heading.", text: start.instruction, messageId: `direct:${request.id}`, url: "",
  } }));
  runs[0].complete();
  await vi.waitFor(async () => expect(await db.get("agentTasks", request.id)).toMatchObject({ status: "completed", result }));

  const oversized = await saveProjectMarkdownText(project, "Large document", "x".repeat(TASK_SOURCE_LIMIT + 1), false);
  const followup = { ...start, versionId: oversized.id, versionUpdatedAt: oversized.updatedAt, title: "  Short title  ", conversationId: "fixture-conversation" };
  expect(await handleAgentTask(followup, sidecar)).toMatchObject({ ok: false, code: "too_large" });
  expect(await handleAgentTask({ ...followup, includeProjectDoc: false }, sidecar)).toMatchObject({ ok: true, taskId: expect.any(String) });
  expect(runs[1].request.prompt).not.toContain('"document":');
  expect(await db.get("agentTasks", runs[1].request.id)).toMatchObject({ source: { title: "Short title", conversationId: "fixture-conversation" } });
  runs[1].complete();
  await vi.waitFor(async () => expect(await db.get("agentTasks", runs[1].request.id)).toMatchObject({ status: "completed" }));
});

it("opens a reviewed draft across supported sites and runs that draft at most once against the bound Git repository", async () => {
  const storage: Record<string, AgentTaskDraft> = {};
  const set = vi.fn(async (values: Record<string, AgentTaskDraft>) => { Object.assign(storage, values); });
  const opened = vi.fn(async () => undefined);
  const post = vi.fn<(request: NativeTaskRequest) => void>();
  const repo = "C:/Fixture/repo";
  let pickReply: NativeTaskReply = { ok: true, repository: repo };
  let listReply: NativeTaskReply = { ok: true, repositories: [{ name: "Release", repository: repo }] };
  const worktree = { worktree: "C:/Fixture/worktree", branch: "task-fixture", base: "abc" };
  const result = { ...worktree, files: ["README.md"], checks: [{ command: "npm test", exitCode: 1 }], summary: "One failed test remains." };
  const connectNative = vi.fn(() => {
    let receive: (value: NativeTaskReply) => void;
    return {
      onMessage: { addListener: (callback: typeof receive) => { receive = callback; } }, onDisconnect: { addListener: vi.fn() },
      postMessage: (request: NativeTaskRequest) => {
        post(request);
        if (request.type === "task_list_repositories") receive(listReply);
        else if (request.type === "task_repo") receive({ ok: true, repository: repo });
        else if (request.type === "task_pick_repo") receive(pickReply);
        else queueMicrotask(() => { receive({ ok: true, progress: worktree }); receive({ ok: true, result }); });
      },
      disconnect: vi.fn(),
    };
  });
  const verifySource = vi.fn(async () => ({ ok: true }));
  let url = "https://gemini.google.com/app/fixture";
  vi.stubGlobal("chrome", { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}`, connectNative },
    sidePanel: { open: opened }, tabs: { get: async () => ({ active: true, url }), sendMessage: verifySource }, storage: { local: { set: vi.fn(async () => undefined) }, session: {
      set, get: async (key: string) => ({ [key]: storage[key] }), remove: async (key: string) => { delete storage[key]; },
    } } });
  const sender = { id: "fixture", url: "chrome-extension://fixture/sidecar.html?native=1" };
  const project = await createLivingProject("Release", "", "en");
  const projectId = project.canvasId!;
  const list = { type: "ATLAS_TASK_LIST_REPOSITORIES" as const, projectId };
  expect(await handleAgentTask(list, { ...sender, url: "https://gemini.google.com/app/fixture" })).toEqual({ ok: false });
  expect(post).not.toHaveBeenCalled();
  expect(await handleAgentTask(list, sender)).toEqual(listReply);
  expect(post).toHaveBeenLastCalledWith({ type: "task_list_repositories" });
  expect(await (await getDatabase()).get("agentTaskRepositories", projectId)).toBeUndefined();
  listReply = { ok: false, code: "agent_failed" };
  expect(await handleAgentTask(list, sender)).toEqual({ ok: false, code: "upgrade" });
  const choose = { type: "ATLAS_TASK_PICK_REPOSITORY" as const, projectId, zh: false };
  expect(await handleAgentTask(choose, sender)).toEqual({ ok: true, repository: repo });
  expect(post).toHaveBeenLastCalledWith({ type: "task_pick_repo", zh: false });
  pickReply = { ok: false, code: "cancelled" };
  expect(await handleAgentTask(choose, sender)).toEqual({ ok: false, code: "cancelled" });
  expect(post).toHaveBeenLastCalledWith({ type: "task_pick_repo", zh: false, initialDirectory: repo });
  expect(await (await getDatabase()).get("agentTaskRepositories", projectId)).toEqual({ projectId, repository: repo });

  for (const [address, conversationId] of [
    ["https://chatgpt.com/c/fixture", "fixture"], ["https://claude.ai/chat/fixture", "claude:fixture"],
    ["https://chat.deepseek.com/a/chat/s/fixture", "deepseek:fixture"], ["https://www.doubao.com/chat/123", "doubao:123"],
    ["https://www.kimi.com/chat/fixture", "kimi:fixture"], ["https://chat.qwen.ai/c/fixture", "qwen:fixture"],
    ["https://gemini.google.com/app/fixture?authuser=1&other=discard", "gemini:fixture"],
  ]) {
    url = address;
    const source = { conversationId, title: "Reply", text: `Implement ${conversationId}`, platformMessageId: "answer" };
    const web = { id: "fixture", url, frameId: 0, tab: { id: 42, windowId: 9, active: true } as chrome.tabs.Tab };
    expect(await handleAgentTask({ type: "ATLAS_TASK_PREPARE", source, position: 1 }, web)).toEqual({ ok: true, opened: true });
    expect(storage[taskDraftKey(42)]).toMatchObject(source);
  }
  expect(opened).toHaveBeenCalledTimes(7);
  expect(storage[taskDraftKey(42)].codexTask).toBeUndefined();
  const task = { title: "Add a release note", instruction: "Update the existing release note.", acceptanceCriteria: ["Keep the changelog format."] };
  const text = `Unrelated preamble.\n\n\`\`\`json\n${JSON.stringify({ type: "specleaf.codex-task.v1", ...task })}\n\`\`\``;
  const web = { id: "fixture", url, frameId: 0, documentId: "original-document", tab: { id: 42, windowId: 9, active: true } as chrome.tabs.Tab };
  expect(await handleAgentTask({ type: "ATLAS_TASK_PREPARE", source: {
    conversationId: "gemini:fixture", title: "Release plan", text, platformMessageId: "answer",
  }, position: 1 }, web)).toEqual({ ok: true, opened: true });
  const draft = storage[taskDraftKey(42)];
  expect(draft.url).toBe("https://gemini.google.com/app/fixture?authuser=1");
  expect(draft.codexTask).toEqual(task);
  expect(post.mock.calls.some(([call]) => call.type === "task_run")).toBe(false);
  const start = { type: "ATLAS_TASK_START" as const, tabId: 42, draftId: draft.id, projectId, versionId: project.id,
    versionUpdatedAt: project.updatedAt, acceptance: "Tests must pass.", repository: repo };
  expect(await handleAgentTask(start, { ...sender, url })).toEqual({ ok: false });
  expect(await handleAgentTask({ ...start, versionId: "older" }, sender)).toMatchObject({ code: "version_changed" });
  url = "https://gemini.google.com/app/fixture?authuser=0";
  expect(await handleAgentTask(start, sender)).toMatchObject({ code: "source_changed" });
  expect(verifySource).not.toHaveBeenCalled();
  url = web.url;
  verifySource.mockResolvedValueOnce({ ok: false });
  expect(await handleAgentTask(start, sender)).toMatchObject({ code: "source_changed" });
  expect(verifySource).toHaveBeenLastCalledWith(42, { type: "ATLAS_TASK_VERIFY_GEMINI", position: 1,
    conversationId: "gemini:fixture", sourceUrl: draft.url, text, platformMessageId: "answer" }, { documentId: "original-document" });
  expect(await handleAgentTask({ ...start, repository: "C:/Other" }, sender)).toMatchObject({ code: "repository_changed" });
  await Promise.all([handleAgentTask(start, sender), handleAgentTask(start, sender)]);
  const db = await getDatabase();
  await vi.waitFor(async () => expect(await db.get("agentTasks", draft.id)).toMatchObject({
    status: "completed", source: { conversationId: "gemini:fixture", codexTask: task, text }, result,
  }));
  const runs = post.mock.calls.flatMap(([call]) => call.type === "task_run" ? [call] : []);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ id: draft.id, repository: repo, agent: "codex" });
  expect(runs[0].prompt).toContain(task.instruction);
  expect(runs[0].prompt).toContain("Tests must pass.");
  expect(runs[0].prompt).not.toMatch(/Unrelated preamble|Keep the changelog format/u);
  expect(taskReviewText((await db.get("agentTasks", draft.id))!, false)).toMatch(/Add a release note[\s\S]*Tests must pass\.[\s\S]*Failed \(1\)[\s\S]*specleaf\.codex-task\.v1/u);

});

it("revalidates structured Claude-page replies and exposes agent selection, cancellation, diff and cleanup", async () => {
  const db = await getDatabase();
  const project = await createLivingProject("Coding task lifecycle", "", "en");
  const projectId = project.canvasId!;
  const other = await createLivingProject("Other task project", "", "en");
  const repository = "C:/Fixture/lifecycle";
  await db.put("agentTaskRepositories", { projectId, repository });
  const url = "https://claude.ai/chat/approved-task";
  const sidecar = { id: "fixture", url: "chrome-extension://fixture/sidecar.html" };
  const page = { id: "fixture", url, frameId: 0, documentId: "source-document", tab: { id: 43, windowId: 9, active: true } as chrome.tabs.Tab };
  const key = taskDraftKey(43);
  let draft: AgentTaskDraft | undefined, supported = true;
  const source = { conversationId: "claude:approved-task", title: "Coding handoff", platformMessageId: "message",
    text: '```json\n{"type":"specleaf.code-task.v1","title":"Update text","instruction":"Update the README.","acceptanceCriteria":["Keep the heading."]}\n```' };
  const progress = { worktree: "C:/Fixture/worktree", branch: "specleaf/task-fixture", base: "a".repeat(40), startedAt: 123, lastStep: "editing", cancellable: true };
  const result = { worktree: progress.worktree, branch: progress.branch, base: progress.base, files: ["README.md"], checks: [], summary: "Partial changes." };
  const diff = { stat: "README.md | 1 +", patch: "+Updated", untrackedFiles: [], truncated: false };
  const post = vi.fn<(request: NativeTaskRequest) => void>();
  const verify = vi.fn(async () => ({ ok: true }));
  const connectNative = () => {
    let receive: (reply: NativeTaskReply) => void = () => {};
    return { onMessage: { addListener: (fn: typeof receive) => { receive = fn; } }, onDisconnect: { addListener: vi.fn() }, disconnect: vi.fn(),
      postMessage: (request: NativeTaskRequest) => {
        post(request);
        if (request.type === "task_list_agents") receive(supported ? { ok: true, agents: ["codex", "claude", "gemini", "opencode"] } : { ok: false, code: "agent_failed" });
        if (request.type === "task_run") receive({ ok: true, progress });
        if (request.type === "task_cancel") receive({ ok: false, code: "cancelled", result });
        if (request.type === "task_diff") receive({ ok: true, diff });
        if (request.type === "task_cleanup") receive(request.discardChanges ? { ok: true, cleaned: true } : { ok: false, code: "dirty" });
      },
    };
  };
  vi.stubGlobal("chrome", { runtime: { id: "fixture", getURL: (path: string) => `chrome-extension://fixture/${path}`, connectNative },
    sidePanel: { open: async () => undefined }, tabs: { get: async () => ({ active: true, url }), sendMessage: verify },
    storage: { local: { set: async () => undefined }, session: { set: async (values: Record<string, AgentTaskDraft>) => { draft = values[key]; },
      get: async () => ({ [key]: draft }), remove: async () => { draft = undefined; } } } });
  expect(await handleAgentTask({ type: "ATLAS_TASK_LIST_AGENTS", projectId }, sidecar)).toEqual({ ok: true, agents: ["codex", "claude", "gemini", "opencode"] });
  expect(await handleAgentTask({ type: "ATLAS_TASK_PREPARE", source, position: 2 }, page)).toEqual({ ok: true, opened: true });
  expect(draft).toMatchObject({ codeTask: { title: "Update text" }, taskProtocol: "specleaf.code-task.v1", responsePosition: 2 });
  const taskId = draft!.id;
  const start = { type: "ATLAS_TASK_START" as const, agent: "claude" as const, tabId: 43, draftId: taskId,
    projectId, versionId: project.id, versionUpdatedAt: project.updatedAt, acceptance: "Keep the heading.", repository };
  expect(await handleAgentTask({ ...start, agent: "cursor" }, sidecar)).toEqual({ ok: false, code: "agent_missing" });
  supported = false;
  expect(await handleAgentTask(start, sidecar)).toEqual({ ok: false, code: "upgrade" });
  expect(post.mock.calls.some(([request]) => request.type === "task_run")).toBe(false);
  supported = true;
  verify.mockResolvedValueOnce({ ok: false });
  expect(await handleAgentTask(start, sidecar)).toEqual({ ok: false, code: "source_changed" });
  expect(verify).toHaveBeenLastCalledWith(43, { type: "ATLAS_TASK_VERIFY_REPLY", position: 2, conversationId: source.conversationId,
    sourceUrl: url, text: source.text, platformMessageId: "message" }, { documentId: "source-document" });
  expect(await handleAgentTask(start, sidecar)).toEqual({ ok: true });
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "task_run", agent: "claude", id: taskId }));
  await vi.waitFor(async () => expect(await db.get("agentTasks", taskId)).toMatchObject({ status: "running", agent: "claude", progress }));
  const inspect = { type: "ATLAS_TASK_DIFF" as const, taskId, projectId };
  const cleanup = { type: "ATLAS_TASK_CLEANUP" as const, taskId, projectId };
  expect(await handleAgentTask(inspect, page)).toEqual({ ok: false });
  expect(await handleAgentTask({ ...inspect, projectId: other.canvasId! }, sidecar)).toEqual({ ok: false, code: "worktree" });
  expect(await handleAgentTask(inspect, sidecar)).toEqual({ ok: true, diff });
  expect(await handleAgentTask(cleanup, sidecar)).toEqual({ ok: false, code: "busy" });
  expect(await handleAgentTask({ type: "ATLAS_TASK_CANCEL", taskId, projectId }, sidecar)).toEqual({ ok: true });
  expect(post).toHaveBeenLastCalledWith({ type: "task_cancel", id: taskId });
  await vi.waitFor(async () => expect(await db.get("agentTasks", taskId)).toMatchObject({ status: "cancelled", failure: "cancelled", result, cancelRequestedAt: expect.any(Number) }));
  expect(await handleAgentTask(cleanup, sidecar)).toEqual({ ok: false, code: "dirty" });
  expect(await handleAgentTask({ ...cleanup, discardChanges: true }, sidecar)).toEqual({ ok: true, cleaned: true });
  expect(await db.get("agentTasks", taskId)).toMatchObject({ cleanedAt: expect.any(Number), result });
  expect(await handleAgentTask(inspect, sidecar)).toEqual({ ok: false, code: "worktree" });
});
