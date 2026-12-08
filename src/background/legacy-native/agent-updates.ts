import { AGENT_AUTO_MIN_NEW_MESSAGES, AGENT_HOST, AGENT_HOST_FAILURE_CODES, AGENT_HOST_RESPONSE_TIMEOUT, AGENT_UPDATE_ALARM, AGENT_UPDATE_DELAY, LOCAL_AGENTS,
  isAgentInstruction, type AgentDraftWarning, type AgentFailure, type AgentUpdate, type AgentUpdateMessage,
  type AgentUpdateProgress, type AgentSourceSnapshot, type LocalAgentPathFailure, type LocalAgentProgress,
  type LocalAgentReply, type LocalAgentRequest, type NativeAgentReply, type SidecarAgentRun } from "../../shared/agent-update";
import { TASK_PICKER_LIMIT } from "../../shared/agent-task";
import type { FocusSession } from "../../shared/focus-session";
import { projectIdentity } from "../../shared/project-continuation";
import { agentDraftSourcesMatch, agentProjectSourceIds, agentSourceSnapshot, agentUpdateBaseline, countUnorganizedAgentMessages, prepareAgentUpdate, previewAgentMarkdown } from "../../storage/agent-markdown";
import { updateAgentState } from "../../storage/agent-updates";
import { getDatabase } from "../../storage/db";
import { getSidecarProjectHead as projectHead } from "../../storage/sidecar-projects";
export { projectHead };

type RegularAgentRequest = Extract<LocalAgentRequest, { type: "hello" | "run" }>;
type AgentRunHooks = { signal: AbortSignal; onProgress: (progress: LocalAgentProgress) => void };
const pathFailures: LocalAgentPathFailure[] = ["invalid_path", "settings_unavailable", "cancelled", "picker", "upgrade"];

function contactAgent(request: RegularAgentRequest, hooks?: AgentRunHooks): Promise<LocalAgentReply>;
function contactAgent(request: LocalAgentRequest, hooks?: AgentRunHooks): Promise<NativeAgentReply>;
function contactAgent(request: LocalAgentRequest, hooks?: AgentRunHooks): Promise<NativeAgentReply> {
  return new Promise(resolve => {
    if (hooks?.signal.aborted) { resolve({ ok: false, code: "cancelled" }); return; }
    let port: chrome.runtime.Port;
    try { port = chrome.runtime.connectNative(AGENT_HOST); }
    catch { resolve({ ok: false, code: "bridge" }); return; }
    let finished = false;
    const finish = (reply: NativeAgentReply) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      hooks?.signal.removeEventListener("abort", cancel);
      port.disconnect();
      resolve(reply);
    };
    const cancel = () => {
      if (request.type === "run" && request.runId) {
        try { port.postMessage({ type: "run_cancel", runId: request.runId } satisfies LocalAgentRequest); } catch { /* The port is already closed. */ }
      }
      finish({ ok: false, code: "cancelled" });
    };
    const timeout = request.type === "agent_pick_path" ? TASK_PICKER_LIMIT : request.type === "run" ? AGENT_HOST_RESPONSE_TIMEOUT : 5000;
    const pathRequest = request.type === "agent_pick_path" || request.type === "agent_set_path";
    const timer = setTimeout(() => finish({ ok: false, code: request.type === "hello" ? "bridge" : "timed_out" }), timeout);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish({ ok: false, code: request.type === "run" ? "interrupted" : "bridge" });
    });
    port.onMessage.addListener(reply => {
      if (finished) return;
      if (request.type === "run" && reply?.ok === true && reply.progress) {
        const { phase, charsGenerated, latestHeading, previewTail, cancellable } = reply.progress;
        if (phase === "thinking" || phase === "writing") hooks?.onProgress({ phase,
          ...(Number.isSafeInteger(charsGenerated) && charsGenerated >= 0 && { charsGenerated }),
          ...(typeof latestHeading === "string" && { latestHeading: latestHeading.slice(0, 160) }),
          ...(typeof previewTail === "string" && { previewTail: previewTail.slice(-600) }),
          ...(typeof cancellable === "boolean" && { cancellable }),
        });
        return;
      }
      const shape = request.type === "run" ? typeof reply?.markdown === "string" : request.type === "agent_pick_path"
        ? typeof reply?.path === "string" && reply.path.length > 0 && reply.path.length <= 4096 : Array.isArray(reply?.agents);
      if (reply?.ok === true && shape) {
        finish(reply);
        return;
      }
      if (pathRequest) {
        const code = reply?.ok === false && pathFailures.find(candidate => candidate === reply.code);
        finish({ ok: false, code: code || "upgrade" });
        return;
      }
      const code = reply?.ok === false && (request.type === "run" && reply.code === "cancelled" ? "cancelled"
        : AGENT_HOST_FAILURE_CODES.find(candidate => candidate === reply.code));
      const detail = code && typeof reply.detail === "string" && reply.detail.length <= 160 ? reply.detail.trim() : undefined;
      finish({ ok: false, code: code || "agent_failed", ...(detail && { detail }) });
    });
    hooks?.signal.addEventListener("abort", cancel, { once: true });
    try { port.postMessage(request); }
    catch { finish({ ok: false, code: "bridge" }); }
  });
}

const triggerFor = (state: AgentUpdate) => state.runTrigger ?? (state.requestId || !state.auto ? "manual" : "auto");
const idleStatus = (state: AgentUpdate) => state.dueAt !== undefined ? "queued" : state.draft ? "ready" : "current";
const refreshable = (state: AgentUpdate) => !state.draft || state.draft.origin === "auto" && triggerFor(state) === "auto";

async function hasAutoIncrement(project: FocusSession, ids: string[], covered: AgentSourceSnapshot[]) {
  const db = await getDatabase();
  const read = db.transaction(["conversations", "messages"], "readonly");
  const snapshots = await Promise.all(ids.map(async id => {
    const [conversation, messages] = await Promise.all([read.objectStore("conversations").getKey(id),
      read.objectStore("messages").index("by-conversation").getAll(id)]);
    return conversation === undefined ? [] : [agentSourceSnapshot(project, id, messages)];
  }));
  await read.done;
  return countUnorganizedAgentMessages(snapshots.flat(), covered) >= AGENT_AUTO_MIN_NEW_MESSAGES;
}

export function createAgentUpdates(agent: (request: RegularAgentRequest, hooks?: AgentRunHooks) => Promise<LocalAgentReply> = contactAgent) {
  let draining = false;
  const activeRuns = new Map<string, { token: string; controller: AbortController }>();
  const ensureAlarm = async () => {
    if (!await chrome.alarms.get(AGENT_UPDATE_ALARM)) await chrome.alarms.create(AGENT_UPDATE_ALARM, { periodInMinutes: 1 });
  };
  const requestDrain = () => { void drain().catch(() => undefined); };

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      const db = await getDatabase();
      const jobs = await db.getAll("agentUpdates");
      for (const item of jobs) {
        const lease = item.running;
        const job = lease && lease.expiresAt <= Date.now() ? await updateAgentState(item.id, state => {
          if (state?.running?.token !== lease.token) return state;
          if (state.dueAt !== undefined) return { ...state, running: undefined, progress: undefined, runTrigger: "auto", status: "queued" };
          return { ...state, running: undefined, progress: undefined, runTrigger: undefined,
            status: state.draft ? "ready" : "failed", failure: "interrupted", failureDetail: undefined, instruction: undefined };
        }) : item;
        if (job?.dueAt !== undefined && job.dueAt <= Date.now() && !job.running && refreshable(job)) await run(job.id);
      }
    } finally { draining = false; }
  }

  async function run(id: string) {
    const token = crypto.randomUUID();
    const controller = new AbortController();
    const startedAt = Date.now();
    const preparing: AgentUpdateProgress = { phase: "preparing", startedAt, sourceCount: 0, messageCount: 0, promptChars: 0, cancellable: true };
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    let latestProgress: LocalAgentProgress | undefined;
    let lastPublished = -Infinity;
    const storeProgress = (progress: AgentUpdateProgress, guard?: (previous: AgentUpdateProgress | undefined) => boolean) => updateAgentState(id,
      state => state?.running?.token === token && (!guard || guard(state.progress)) ? { ...state, progress } : state);
    const finish = (patch: Partial<AgentUpdate>) => updateAgentState(id, state => {
      if (state?.running?.token !== token) return state;
      if (state.dueAt !== undefined) return { ...state, status: "queued", running: undefined, progress: undefined, runTrigger: "auto", instruction: undefined };
      return { ...state, ...patch, status: patch.draft || state.draft ? "ready" : patch.status ?? "current",
        running: undefined, progress: undefined, runTrigger: undefined, instruction: undefined };
    });
    const fail = (failure: AgentFailure, failureDetail?: string) => finish({ failure, failureDetail, status: "failed" });
    try {
      const job = await updateAgentState(id, state => {
        if (!state || state.running || !refreshable(state) || state.dueAt === undefined || state.dueAt > Date.now()) return state;
        activeRuns.set(id, { token, controller });
        return { ...state, status: "running", dueAt: undefined, failure: undefined, failureDetail: undefined,
          runTrigger: triggerFor(state), progress: preparing, running: { token, expiresAt: startedAt + AGENT_HOST_RESPONSE_TIMEOUT + 30_000 } };
      });
      if (job?.running?.token !== token || controller.signal.aborted) return;
      const head = await projectHead(id);
      if (!head || job.sourceIds.some(source => !agentProjectSourceIds(head).includes(source))) {
        await fail("source_changed");
        return;
      }
      const covered = job.covered ?? await agentUpdateBaseline(head);
      const automatic = job.runTrigger === "auto";
      const thresholdBase = job.draft?.origin === "auto" ? job.draft.sources : covered;
      if (automatic && !await hasAutoIncrement(head, job.sourceIds, thresholdBase)) { await finish({}); return; }
      if (controller.signal.aborted) return;
      // A replacement still summarizes every change since the adopted document.
      const input = await prepareAgentUpdate(head, job.sourceIds, covered, { skipKey: job.lastAttempt, instruction: job.instruction });
      const key = input.key;
      if ("empty" in input) { await fail("empty"); return; }
      if (!input.prompt) { await finish({ status: "current" }); return; }
      if (new TextEncoder().encode(input.prompt).length > 8 * 1024 * 1024) { await fail("too_large"); return; }
      const baseProgress = { ...preparing, sourceCount: input.changedMessages.size,
        messageCount: [...input.changedMessages.values()].reduce((count, ids) => count + ids.size, 0), promptChars: input.prompt.length };
      await storeProgress(baseProgress);
      const beforeSend = await projectHead(id);
      if (!beforeSend || beforeSend.id !== head.id || beforeSend.updatedAt !== head.updatedAt) { await fail("source_changed"); return; }
      const active = await (await getDatabase()).get("agentUpdates", id);
      if (active?.running?.token !== token || active.dueAt !== undefined) { await finish({ status: "current" }); return; }
      const publish = () => {
        progressTimer = undefined;
        lastPublished = Date.now();
        if (latestProgress && !controller.signal.aborted) void storeProgress({ ...baseProgress, ...latestProgress }, previous => previous?.phase !== "verifying").catch(() => undefined);
      };
      const reply = await agent({ type: "run", agent: job.agent, prompt: input.prompt, runId: token }, { signal: controller.signal, onProgress(progress) {
        if (controller.signal.aborted || latestProgress?.phase === "writing" && progress.phase === "thinking") return;
        latestProgress = { ...latestProgress, ...progress };
        const remaining = 400 - (Date.now() - lastPublished);
        if (remaining <= 0 && progressTimer === undefined) publish();
        else progressTimer ??= setTimeout(publish, Math.max(0, remaining));
      } });
      clearTimeout(progressTimer);
      if (controller.signal.aborted) return;
      if (!reply.ok) {
        if (reply.code === "cancelled") await finish({});
        else await fail(reply.code, reply.detail);
        return;
      }
      if (!("markdown" in reply)) { await fail("agent_failed"); return; }
      await storeProgress({ ...baseProgress, ...latestProgress, phase: "verifying", cancellable: true });
      const latest = await projectHead(id);
      if (!latest || latest.id !== head.id || latest.updatedAt !== head.updatedAt) { await fail("source_changed"); return; }
      const body = reply.markdown.trim().replace(/^```(?:markdown|md)?\s*\n([\s\S]+)\n```$/iu, "$1");
      if (!body.trim()) { await fail("empty"); return; }
      const update = await previewAgentMarkdown(head, body, "summary.md", true, input.handoffId ?? null);
      if (!update.sections.length) { await fail("invalid_draft"); return; }
      const db = await getDatabase();
      if (!await agentDraftSourcesMatch(head, input.sources, source => db.getAllFromIndex("messages", "by-conversation", source))) {
        await fail("source_changed");
        return;
      }
      const warnings: AgentDraftWarning[] = [];
      if (update.unresolved.length) warnings.push({ code: "unresolved_citations", references: update.unresolved });
      if (input.changedMessages.size && !update.evidence.some(ref => ref.id.startsWith(`agent-markdown:${input.handoffId}:`)
        && input.changedMessages.get(ref.conversationId)?.has(ref.messageId))) warnings.push({ code: "no_new_message_citations" });
      await finish({ status: "ready", lastAttempt: key,
        draft: { token, baseId: head.id, baseUpdatedAt: head.updatedAt, update, sources: input.sources, warnings, origin: automatic ? "auto" : "manual",
          metrics: { durationMs: Math.max(0, Date.now() - startedAt), sourceCount: baseProgress.sourceCount,
            messageCount: baseProgress.messageCount, citationCount: update.evidence.length } } });
    } catch {
      await fail("agent_failed");
    } finally {
      clearTimeout(progressTimer);
      if (activeRuns.get(id)?.token === token) activeRuns.delete(id);
    }
  }

  return {
    async runFromSidecar(message: SidecarAgentRun) {
      if (typeof message.projectId !== "string" || typeof message.conversationId !== "string" ||
        typeof message.requestId !== "string" || !/^[\da-f-]{36}$/iu.test(message.requestId)) return { ok: false, code: "source_changed" };
      const instruction = message.instruction;
      if (!isAgentInstruction(instruction)) return { ok: false, code: "too_large" };
      const head = await projectHead(message.projectId);
      if (!head || head.id !== message.versionId || head.updatedAt !== message.updatedAt) return { ok: false, code: "source_changed" };
      const allowed = agentProjectSourceIds(head);
      if (!allowed.includes(message.conversationId)) return { ok: false, code: "source_changed" };
      let blocked: "busy" | "source_changed" | undefined;
      await updateAgentState(message.projectId, state => {
        if (state?.running || state?.draft || state?.status === "queued" && triggerFor(state) === "manual") { blocked = "busy"; return state; }
        const sourceIds = state?.sourceIds.length ? state.sourceIds : [message.conversationId];
        if (sourceIds.some(id => !allowed.includes(id))) { blocked = "source_changed"; return state; }
        return { ...state, id: message.projectId, agent: state?.agent ?? "codex", auto: state?.auto ?? false,
          sourceIds, requestId: message.requestId, status: "queued", runTrigger: "manual", dueAt: Date.now(), failure: undefined, failureDetail: undefined, lastAttempt: undefined,
          instruction: instruction === undefined ? state?.instruction : instruction.trim() || undefined };
      });
      if (blocked) return { ok: false, code: blocked };
      await ensureAlarm();
      requestDrain();
      return { ok: true };
    },
    async restore() {
      if ((await (await getDatabase()).getAll("agentUpdates")).some(item => item.auto || item.running || item.dueAt)) await ensureAlarm();
    },
    onAlarm: drain,
    async onCapture(conversationId: string) {
      const updates = await (await getDatabase()).getAll("agentUpdates");
      const dueAt = Date.now() + AGENT_UPDATE_DELAY;
      for (const update of updates.filter(item => item.auto && item.sourceIds.includes(conversationId))) {
        await updateAgentState(update.id, state => {
          if (!state?.auto || !state.sourceIds.includes(conversationId)) return state;
          if (state.status === "queued" && triggerFor(state) === "manual") return state;
          return { ...state, requestId: state.draft || state.running ? state.requestId : undefined, dueAt,
            runTrigger: state.running ? state.runTrigger : "auto", status: state.draft || state.running ? state.status : "queued" };
        });
      }
      if (updates.some(item => item.auto)) await ensureAlarm();
    },
    async handle(message: AgentUpdateMessage) {
      if (message.type === "ATLAS_AGENT_CONNECT") return agent({ type: "hello" });
      if (message.type === "ATLAS_AGENT_PICK_PATH") {
        if (message.agent !== undefined && !Object.hasOwn(LOCAL_AGENTS, message.agent)) return { ok: false, code: "invalid_path" } as const;
        return contactAgent({ type: "agent_pick_path", agent: message.agent, zh: message.zh === true });
      }
      if (message.type === "ATLAS_AGENT_SET_PATH") {
        if (!Object.hasOwn(LOCAL_AGENTS, message.agent) || typeof message.path !== "string" || message.path.length > 4096) return { ok: false, code: "invalid_path" } as const;
        return contactAgent({ type: "agent_set_path", agent: message.agent, path: message.path });
      }
      if (message.type === "ATLAS_AGENT_CANCEL") {
        if (typeof message.projectId !== "string") return { ok: false };
        let controller: AbortController | undefined;
        await updateAgentState(message.projectId, state => {
          const active = activeRuns.get(message.projectId);
          if (!state?.running || active && active.token !== state.running.token) return state;
          controller = active?.controller;
          return { ...state, status: idleStatus(state), running: undefined, progress: undefined, instruction: undefined,
            failure: undefined, failureDetail: undefined, runTrigger: state.dueAt === undefined ? undefined : "auto" };
        });
        controller?.abort();
        return { ok: true };
      }
      if (message.type === "ATLAS_AGENT_PAUSE") {
        if (typeof message.projectId !== "string") return { ok: false };
        await updateAgentState(message.projectId, state => {
          if (!state) return state;
          if (state.status === "queued" && triggerFor(state) === "manual") return { ...state, auto: false };
          return { ...state, auto: false, dueAt: undefined, runTrigger: state.running ? state.runTrigger : undefined,
            status: state.status === "queued" ? state.draft ? "ready" : "current" : state.status };
        });
        return { ok: true };
      }
      if (message.type === "ATLAS_AGENT_DISCARD") {
        if (typeof message.projectId !== "string" || typeof message.token !== "string") return { ok: false };
        await updateAgentState(message.projectId, state => state?.draft?.token === message.token
          ? { ...state, draft: undefined, requestId: undefined, status: state.running ? "running" : state.dueAt !== undefined ? "queued" : "current" } : state);
        requestDrain();
        return { ok: true };
      }
      if (typeof message.projectId !== "string" || !Object.hasOwn(LOCAL_AGENTS, message.agent)
        || !Array.isArray(message.sourceIds) || message.sourceIds.some(id => typeof id !== "string")
        || typeof message.auto !== "boolean" || typeof message.run !== "boolean") return { ok: false };
      const instruction = message.instruction;
      if (!isAgentInstruction(instruction)) return { ok: false, code: "too_large" };
      const version = await (await getDatabase()).get("focusSessions", message.projectId);
      const project = version && await projectHead(projectIdentity(version));
      const sourceIds = [...new Set(message.sourceIds)].sort();
      if (!project || project.id !== version?.id || !sourceIds.length || sourceIds.some(id => !agentProjectSourceIds(project).includes(id)))
        return { ok: false, code: "source_changed" };
      let busy = false;
      await updateAgentState(projectIdentity(project), state => {
        if (state?.running || state?.draft || state?.status === "queued" && triggerFor(state) === "manual") { busy = true; return state; }
        const dueAt = message.run ? Date.now() : message.auto ? state?.dueAt : undefined;
        return { ...state, id: projectIdentity(project), agent: message.agent, sourceIds, auto: message.auto,
          status: dueAt !== undefined ? "queued" : "current", failure: undefined, failureDetail: undefined, requestId: undefined, dueAt,
          runTrigger: message.run ? "manual" : dueAt !== undefined ? "auto" : undefined,
          instruction: instruction === undefined ? state?.instruction : instruction.trim() || undefined,
          lastAttempt: message.run ? undefined : state?.lastAttempt };
      });
      if (busy) return { ok: false, code: "busy" };
      if (message.auto || message.run) await ensureAlarm();
      if (message.run) requestDrain();
      return { ok: true };
    },
  };
}
