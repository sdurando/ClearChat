import { projectDocumentBlocks } from "../../canvas/project-document-markdown";
import { AGENT_HOST, AGENT_HOST_FAILURE_CODES, LOCAL_AGENT_CAPABILITIES, type LocalAgent } from "../../shared/agent-update";
import {
  AGENT_TASK_SIGNAL, TASK_ACCEPTANCE_LIMIT, TASK_PICKER_LIMIT, TASK_RUNTIME_LIMIT, TASK_SOURCE_LIMIT, taskDraftKey,
  type AgentTask, type AgentTaskDraft, type AgentTaskMessage, type AgentTaskProgress, type AgentTaskSource, type NativeTaskReply, type NativeTaskRequest, type VerifyCodeTaskReply,
} from "../../shared/agent-task";
import type { FocusSession } from "../../shared/focus-session";
import { codeTaskPageMatches, LEGACY_CODE_TASK_TYPE, parseCodeTaskProposal } from "../../shared/gemini-codex-task";
import { handoffPageMatches } from "../../shared/handoff-page";
import { sourceMessageSignature } from "../../shared/source-signature";
import { webConversation } from "../../shared/web-capture";
import { getDatabase } from "../../storage/db";
import { projectHead } from "./agent-updates";
import { openNativeSidePanel } from "../side-panel";

type TaskConnection = { cancel?: () => boolean };

function nativeTask(request: NativeTaskRequest, onProgress?: (progress: AgentTaskProgress) => void, control?: TaskConnection): Promise<NativeTaskReply> {
  return new Promise(resolve => {
    let port: chrome.runtime.Port;
    try { port = chrome.runtime.connectNative(AGENT_HOST); }
    catch { resolve({ ok: false, code: "bridge" }); return; }
    let finished = false, connected = false;
    const finish = (value: NativeTaskReply) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (control) control.cancel = undefined;
      port.disconnect();
      resolve(value);
    };
    const timeout = request.type === "task_run" ? TASK_RUNTIME_LIMIT + 90_000 : request.type === "task_pick_repo" ? TASK_PICKER_LIMIT
      : request.type === "task_diff" || request.type === "task_cleanup" ? 120_000 : 10_000;
    const timer = setTimeout(() => finish({ ok: false, code: "timed_out" }), timeout);
    port.onMessage.addListener((value: NativeTaskReply | { ok: false; code: string }) => {
      connected = true;
      if (value?.ok && "progress" in value && value.progress && request.type === "task_run") {
        if (control && value.progress.cancellable === true) control.cancel = () => {
          try { port.postMessage({ type: "task_cancel", id: request.id } satisfies NativeTaskRequest); return true; }
          catch { return false; }
        };
        onProgress?.(value.progress);
        return;
      }
      if (value?.ok) {
        const valid = request.type === "task_run" ? "result" in value
          : request.type === "task_list_repositories" ? "repositories" in value && Array.isArray(value.repositories)
          : request.type === "task_list_agents" ? "agents" in value && Array.isArray(value.agents)
          : request.type === "task_diff" ? "diff" in value
          : request.type === "task_cleanup" ? "cleaned" in value && value.cleaned === true
          : "repository" in value && typeof value.repository === "string";
        if (valid) {
          finish(request.type === "task_list_agents" && "agents" in value ? { ok: true, agents: value.agents.filter(agent =>
            Object.hasOwn(LOCAL_AGENT_CAPABILITIES, agent) && LOCAL_AGENT_CAPABILITIES[agent].supportsCodeTask) } : value);
          return;
        }
      }
      if (request.type !== "task_run" && value?.ok === false && value.code === "agent_failed") { finish({ ok: false, code: "upgrade" }); return; }
      if (value?.ok === false && [...AGENT_HOST_FAILURE_CODES, "repository", "worktree", "cancelled", "picker", "busy", "dirty"].includes(value.code)) {
        finish(value as NativeTaskReply); return;
      }
      finish({ ok: false, code: "upgrade" });
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish({ ok: false, code: connected && request.type === "task_run" ? "interrupted" : "bridge" });
    });
    try { port.postMessage(request); } catch { finish({ ok: false, code: "bridge" }); }
  });
}

function announceTask() {
  return chrome.storage.local.set({ [AGENT_TASK_SIGNAL]: crypto.randomUUID() }).catch(() => undefined);
}

async function prepareTask(message: Extract<AgentTaskMessage, { type: "ATLAS_TASK_PREPARE" }>, sender: chrome.runtime.MessageSender) {
  const { source } = message;
  const tabId = sender.tab?.id, url = sender.url;
  if (sender.frameId !== 0 || tabId === undefined || !sender.tab?.active || !url || typeof source?.conversationId !== "string"
    || !source.conversationId || !handoffPageMatches(url, source.conversationId)
    || typeof source?.text !== "string" || !source.text.trim() || source.text.length > TASK_SOURCE_LIMIT
    || typeof source.title !== "string" || !Number.isSafeInteger(message.position) || message.position < 0) return { ok: false };
  const opened = openNativeSidePanel(tabId, url, sender.tab.windowId).catch(() => ({ ok: false }));
  const platformMessageId = typeof source.platformMessageId === "string" ? source.platformMessageId.slice(0, 512) : undefined;
  const address = new URL(url);
  const conversation = webConversation(url);
  const proposal = parseCodeTaskProposal(source.text);
  const draft: AgentTaskDraft = { id: crypto.randomUUID(), createdAt: Date.now(), url: conversation?.url ?? `${address.origin}${address.pathname}`, title: source.title.slice(0, 300),
    conversationId: source.conversationId, text: source.text, platformMessageId,
    messageId: platformMessageId ?? `assistant:${message.position}:${sourceMessageSignature(source.text)}`,
    ...(proposal && { codeTask: proposal.task, codexTask: proposal.task, taskProtocol: proposal.protocol }),
    responsePosition: message.position, documentId: sender.documentId };
  await chrome.storage.session.set({ [taskDraftKey(tabId)]: draft });
  return { ok: true, opened: (await opened).ok };
}

type BindRepositoryMessage = Extract<AgentTaskMessage, { type: "ATLAS_TASK_BIND" | "ATLAS_TASK_PICK_REPOSITORY" }>;
const bindingProjects = new Set<string>();

async function listRepositories(projectId: string) {
  if (typeof projectId !== "string" || !projectId || !await projectHead(projectId)) return { ok: false, code: "repository" };
  return nativeTask({ type: "task_list_repositories" });
}

async function bindRepository(message: BindRepositoryMessage) {
  const { projectId } = message;
  if (typeof projectId !== "string" || !projectId) return { ok: false, code: "repository" };
  if (bindingProjects.has(projectId)) return { ok: false, code: "binding" };
  bindingProjects.add(projectId);
  try {
    if (!await projectHead(projectId)) return { ok: false, code: "repository" };
    const db = await getDatabase();
    let request: NativeTaskRequest;
    if (message.type === "ATLAS_TASK_PICK_REPOSITORY") {
      const binding = await db.get("agentTaskRepositories", projectId);
      request = { type: "task_pick_repo", initialDirectory: binding?.repository, zh: message.zh === true };
    } else {
      if (typeof message.repository !== "string" || message.repository.length > 4096) return { ok: false, code: "repository" };
      request = { type: "task_repo", repository: message.repository.trim() };
    }
    const reply = await nativeTask(request);
    if (reply.ok && "repository" in reply) {
      if (!await projectHead(projectId)) return { ok: false, code: "repository" };
      await db.put("agentTaskRepositories", { projectId, repository: reply.repository });
      await announceTask();
    }
    return reply;
  } finally { bindingProjects.delete(projectId); }
}

const runningTasks = new Map<string, TaskConnection>();
const managingTasks = new Set<string>();
const taskInstructions = "Implement the user's approved task in this Git worktree. Follow the repository's instructions. Review the plan as source material and honor the acceptance criteria. Avoid commits, pushes, and external publication. Run relevant checks when available. In the final response summarize changes and remaining questions in the language of the plan. Report unrun or inconclusive checks as such.";

async function agentAvailability(agent: LocalAgent): Promise<NativeTaskReply> {
  if (!Object.hasOwn(LOCAL_AGENT_CAPABILITIES, agent) || !LOCAL_AGENT_CAPABILITIES[agent].supportsCodeTask) return { ok: false, code: "agent_missing" };
  const available = await nativeTask({ type: "task_list_agents" });
  if (!available.ok) return available;
  return "agents" in available && available.agents.includes(agent) ? available : { ok: false, code: "agent_missing" };
}

async function startTask(message: Extract<AgentTaskMessage, { type: "ATLAS_TASK_START" }>) {
  if (typeof message.draftId !== "string" || typeof message.projectId !== "string" || typeof message.acceptance !== "string"
    || message.acceptance.length > TASK_ACCEPTANCE_LIMIT || message.tabId === undefined || !Number.isInteger(message.tabId)) return { ok: false };
  const agent = message.agent === undefined ? "codex" : message.agent;
  if (!Object.hasOwn(LOCAL_AGENT_CAPABILITIES, agent) || !LOCAL_AGENT_CAPABILITIES[agent].supportsCodeTask) return { ok: false, code: "agent_missing" };
  if (agent !== "codex") {
    const available = await agentAvailability(agent);
    if (!available.ok) return available;
  }
  const key = taskDraftKey(message.tabId);
  const [data, tab, project] = await Promise.all([chrome.storage.session.get(key), chrome.tabs.get(message.tabId), projectHead(message.projectId)]);
  const draft = data[key] as AgentTaskDraft | undefined;
  if (!draft || draft.id !== message.draftId || !tab.active || !codeTaskPageMatches(tab.url, draft.url)) return { ok: false, code: "source_changed" };
  if (!project || project.id !== message.versionId || project.updatedAt !== message.versionUpdatedAt) return { ok: false, code: "version_changed" };
  const position = draft.responsePosition ?? Number(/^assistant:(\d+):/u.exec(draft.messageId)?.[1]);
  if (!Number.isSafeInteger(position) && !draft.platformMessageId) return { ok: false, code: "source_changed" };
  const legacyGemini = webConversation(draft.url)?.site.id === "gemini" && (draft.taskProtocol === LEGACY_CODE_TASK_TYPE || !draft.codeTask && Boolean(draft.codexTask));
  const verified = await chrome.tabs.sendMessage(message.tabId, {
    type: legacyGemini ? "ATLAS_TASK_VERIFY_GEMINI" : "ATLAS_TASK_VERIFY_REPLY", conversationId: draft.conversationId, sourceUrl: draft.url,
    text: draft.text, platformMessageId: draft.platformMessageId, position: Number.isSafeInteger(position) ? position : 0,
  } satisfies VerifyCodeTaskReply, draft.documentId ? { documentId: draft.documentId } : { frameId: 0 }).catch(() => undefined);
  if (verified?.ok !== true) return { ok: false, code: "source_changed" };
  const latest = await projectHead(message.projectId);
  if (latest?.id !== project.id || latest.updatedAt !== project.updatedAt) return { ok: false, code: "version_changed" };
  const proposal = draft.codeTask ?? draft.codexTask;
  const source = { conversationId: draft.conversationId, title: draft.title, url: draft.url, messageId: draft.messageId, platformMessageId: draft.platformMessageId, text: draft.text,
    ...(proposal && { codeTask: proposal, codexTask: proposal, taskProtocol: draft.taskProtocol ?? LEGACY_CODE_TASK_TYPE }) };
  const body = projectDocumentBlocks(project).map(({ body }) => body).join("\n\n");
  const acceptance = message.acceptance.trim();
  const prompt = [taskInstructions, JSON.stringify({ project: project.title, goal: project.goal, documentVersion: project.id,
    document: body.slice(0, TASK_SOURCE_LIMIT), documentIsExcerpt: body.length > TASK_SOURCE_LIMIT,
    ...(proposal && { taskTitle: proposal.title }), reviewedPlan: proposal?.instruction ?? draft.text, acceptance, sourceUrl: draft.url })].join("\n\n");
  const queued = await queueTask({ id: draft.id, projectId: message.projectId, project, source, acceptance, agent, prompt,
    repository: message.repository, confirmRepository: Boolean(proposal) || message.repository !== undefined });
  if (!queued.ok || !queued.started) return queued.ok ? { ok: true } : queued;
  const current = (await chrome.storage.session.get(key))[key] as AgentTaskDraft | undefined;
  if (current?.id === draft.id) await chrome.storage.session.remove(key);
  return { ok: true };
}

async function startDirectTask(message: Extract<AgentTaskMessage, { type: "ATLAS_TASK_START_DIRECT" }>) {
  if (typeof message.projectId !== "string" || typeof message.instruction !== "string" || !message.instruction.trim() ||
    typeof message.acceptance !== "string" || message.title !== undefined && typeof message.title !== "string" ||
    message.includeProjectDoc !== undefined && typeof message.includeProjectDoc !== "boolean" ||
    message.conversationId !== undefined && (typeof message.conversationId !== "string" || message.conversationId.length > 512) ||
    message.repository !== undefined && typeof message.repository !== "string") return { ok: false, code: "invalid_task" };
  if (message.instruction.length > TASK_SOURCE_LIMIT || message.acceptance.length > TASK_ACCEPTANCE_LIMIT) return { ok: false, code: "too_large" };
  const project = await projectHead(message.projectId);
  if (!project || project.id !== message.versionId || project.updatedAt !== message.versionUpdatedAt) return { ok: false, code: "version_changed" };
  const body = message.includeProjectDoc === false ? "" : projectDocumentBlocks(project).map(({ body }) => body).join("\n\n");
  if (body.length > TASK_SOURCE_LIMIT) return { ok: false, code: "too_large" };
  const instruction = message.instruction, acceptance = message.acceptance.trim();
  const title = (message.title?.trim() || instruction.trim().split(/\r?\n/u, 1)[0]).slice(0, 120);
  const prompt = [taskInstructions, JSON.stringify({ project: project.title, goal: project.goal, documentVersion: project.id,
    taskTitle: title, instruction, ...(acceptance && { acceptance }), ...(body.trim() && { document: body }) })].join("\n\n");
  if (prompt.length > 1_500_000) return { ok: false, code: "too_large" };
  const db = await getDatabase();
  const binding = await db.get("agentTaskRepositories", message.projectId);
  if (!binding) return { ok: false, code: "repository" };
  if (message.repository !== undefined && message.repository !== binding.repository) return { ok: false, code: "repository_changed" };
  const agent = message.agent === undefined ? "codex" : message.agent;
  const available = await agentAvailability(agent);
  if (!available.ok) return available;
  const repository = await nativeTask({ type: "task_repo", repository: binding.repository });
  if (!repository.ok) return repository;
  if (!("repository" in repository) || repository.repository !== binding.repository) return { ok: false, code: "repository_changed" };
  const latest = await projectHead(message.projectId);
  if (latest?.id !== project.id || latest.updatedAt !== project.updatedAt) return { ok: false, code: "version_changed" };
  const taskId = crypto.randomUUID();
  const source = { conversationId: message.conversationId ?? "", title, text: instruction, messageId: `direct:${taskId}`, url: "" };
  const queued = await queueTask({ id: taskId, projectId: message.projectId, project, source, acceptance, agent, prompt,
    repository: binding.repository, confirmRepository: true });
  return queued.ok ? { ok: true, taskId } : queued;
}

async function queueTask({ id, projectId, project, source, acceptance, agent, prompt, repository, confirmRepository }: {
  id: string; projectId: string; project: FocusSession; source: AgentTaskSource; acceptance: string; agent: LocalAgent; prompt: string;
  repository?: string; confirmRepository: boolean;
}) {
  const db = await getDatabase();
  const tx = db.transaction(["agentTasks", "agentTaskRepositories"], "readwrite");
  const store = tx.objectStore("agentTasks");
  const [existing, binding, projectTasks] = await Promise.all([store.get(id), tx.objectStore("agentTaskRepositories").get(projectId), store.index("by-project").getAll(projectId)]);
  if (existing) { await tx.done; return { ok: true, started: false } as const; }
  if (!binding || projectTasks.some(task => task.status === "running" || runningTasks.has(task.id))) {
    await tx.done;
    return { ok: false, code: binding ? "busy" : "repository" } as const;
  }
  if (confirmRepository && binding.repository !== repository) { await tx.done; return { ok: false, code: "repository_changed" } as const; }
  const now = Date.now();
  const task: AgentTask = { id, projectId, projectTitle: project.title, versionId: project.id, versionUpdatedAt: project.updatedAt,
    repository: binding.repository, source, acceptance, createdAt: now, updatedAt: now, status: "running", agent };
  const connection: TaskConnection = {};
  runningTasks.set(task.id, connection);
  try {
    await store.add(task);
    await tx.done;
  } catch (error) { runningTasks.delete(task.id); throw error; }
  void announceTask();
  let progressWrite = Promise.resolve();
  const save = async (patch: Partial<AgentTask>) => {
    const tx = db.transaction("agentTasks", "readwrite");
    const current = await tx.store.get(task.id);
    if (current?.status === "running") await tx.store.put({ ...current, ...patch, updatedAt: Date.now() });
    await tx.done;
    await announceTask();
  };
  void nativeTask({ type: "task_run", id: task.id, repository: binding.repository, prompt, agent }, progress => {
    progressWrite = progressWrite.then(() => save({ progress })).catch(() => undefined);
  }, connection).then(async result => {
    await progressWrite;
    const completed = result.ok && "result" in result;
    await save({ status: completed ? "completed" : !result.ok && result.code === "cancelled" ? "cancelled" : "failed",
      result: "result" in result ? result.result : undefined,
      failure: result.ok ? undefined : result.code === "picker" || result.code === "busy" || result.code === "dirty" ? "agent_failed" : result.code });
  }).catch(() => undefined).finally(() => runningTasks.delete(task.id));
  return { ok: true, started: true } as const;
}

async function manageTask(message: Extract<AgentTaskMessage, { type: "ATLAS_TASK_CANCEL" | "ATLAS_TASK_DIFF" | "ATLAS_TASK_CLEANUP" }>) {
  if (typeof message.taskId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(message.taskId)
    || typeof message.projectId !== "string" || !await projectHead(message.projectId)) return { ok: false, code: "worktree" };
  const db = await getDatabase();
  const task = await db.get("agentTasks", message.taskId);
  if (!task || task.projectId !== message.projectId) return { ok: false, code: "worktree" };
  const active = runningTasks.get(task.id);
  if (message.type === "ATLAS_TASK_CANCEL") {
    if (task.status !== "running" || !active) return { ok: false, code: "interrupted" };
    if (task.cancelRequestedAt !== undefined) return { ok: true };
    if (!active.cancel) return { ok: false, code: task.progress ? "upgrade" : "busy" };
    if (!active.cancel()) return { ok: false, code: "bridge" };
    const tx = db.transaction("agentTasks", "readwrite");
    const latest = await tx.store.get(task.id);
    if (latest?.status === "running" || latest?.status === "cancelled") await tx.store.put({ ...latest, cancelRequestedAt: Date.now() });
    await tx.done;
    await announceTask();
    return { ok: true };
  }
  if (task.cleanedAt !== undefined) return message.type === "ATLAS_TASK_CLEANUP" ? { ok: true, cleaned: true } : { ok: false, code: "worktree" };
  if (managingTasks.has(task.id) || message.type === "ATLAS_TASK_CLEANUP" && (active || task.status === "running")) return { ok: false, code: "busy" };
  const base = task.result?.base ?? task.progress?.base;
  managingTasks.add(task.id);
  try {
    const target = { id: task.id, repository: task.repository, base };
    if (message.type === "ATLAS_TASK_DIFF") return await nativeTask({ type: "task_diff", ...target });
    if (message.type !== "ATLAS_TASK_CLEANUP" || message.discardChanges !== undefined && typeof message.discardChanges !== "boolean") return { ok: false, code: "worktree" };
    const reply = await nativeTask({ type: "task_cleanup", ...target, discardChanges: message.discardChanges });
    if (reply.ok && "cleaned" in reply) {
      const tx = db.transaction("agentTasks", "readwrite");
      const latest = await tx.store.get(task.id);
      const now = Date.now();
      if (latest) await tx.store.put({ ...latest, cleanedAt: now, updatedAt: now });
      await tx.done;
      await announceTask();
    }
    return reply;
  } finally { managingTasks.delete(task.id); }
}

export async function recoverAgentTasks() {
  const db = await getDatabase();
  const tx = db.transaction("agentTasks", "readwrite");
  let changed = false;
  for (const task of await tx.store.getAll()) {
    if (task.status === "running" && !runningTasks.has(task.id)) {
      await tx.store.put({ ...task, status: "failed", failure: "interrupted", updatedAt: Date.now() });
      changed = true;
    }
  }
  await tx.done;
  if (changed) await announceTask();
}

export function handleAgentTask(message: AgentTaskMessage, sender: chrome.runtime.MessageSender) {
  if (sender.id !== chrome.runtime.id) return Promise.resolve({ ok: false });
  if (message.type === "ATLAS_TASK_PREPARE") return prepareTask(message, sender);
  const page = sender.url?.split(/[?#]/u, 1)[0];
  const sidecar = page === chrome.runtime.getURL("sidecar.html");
  const trustedPage = sidecar || page === chrome.runtime.getURL("atlas.html");
  if (message.type === "ATLAS_TASK_START_DIRECT") return trustedPage ? startDirectTask(message) : Promise.resolve({ ok: false });
  if (message.type === "ATLAS_TASK_CANCEL" || message.type === "ATLAS_TASK_DIFF" || message.type === "ATLAS_TASK_CLEANUP")
    return trustedPage ? manageTask(message) : Promise.resolve({ ok: false });
  if (!sidecar) return Promise.resolve({ ok: false });
  if (message.type === "ATLAS_TASK_LIST_REPOSITORIES") return listRepositories(message.projectId);
  if (message.type === "ATLAS_TASK_LIST_AGENTS") return projectHead(message.projectId).then((project): NativeTaskReply | Promise<NativeTaskReply> =>
    project ? nativeTask({ type: "task_list_agents" }) : { ok: false, code: "repository" });
  return message.type === "ATLAS_TASK_START" ? startTask(message) : bindRepository(message);
}
