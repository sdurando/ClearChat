import skill from "./project-page-spec.md?raw";
import {
  AGENT_HOST, AGENT_HOST_FAILURE_CODES, AGENT_HOST_RESPONSE_TIMEOUT, LOCAL_AGENT_CAPABILITIES, isAgentInstruction,
  type AgentDraftWarning, type AgentFailure, type AgentUpdateProgress, type LocalAgentProgress, type LocalAgentReply, type LocalAgentRequest,
} from "../../shared/agent-update";
import { compileProjectPageHtml } from "../../shared/project-page-compiler";
import { PROJECT_PAGE_KINDS, PROJECT_PAGE_PREVIEW_LIMIT, PROJECT_PAGE_SIGNAL, parseProjectPageSpec, projectPageCitedItems,
  type ProjectPage, type ProjectPageMessage, type ProjectPageReply, type ProjectPageRun, type ProjectPageSignal } from "../../shared/project-pages";
import { agentProjectSourceIds } from "../../storage/agent-markdown";
import { getDatabase } from "../../storage/db";
import { deleteProjectPage, getProjectPage, prepareProjectPageMaterial, saveProjectPage } from "../../storage/project-pages";
import { projectHead } from "./agent-updates";

type Request = Extract<LocalAgentRequest, { type: "run" }> & { runId: string };
type Hooks = { signal: AbortSignal; onProgress: (progress: LocalAgentProgress) => void };
type RunAgent = (request: Request, hooks: Hooks) => Promise<LocalAgentReply>;
type StartMessage = Extract<ProjectPageMessage, { type: "ATLAS_PAGE_UPDATE" | "ATLAS_PAGE_GENERATE" }>;

const nativeRun: RunAgent = (request, { signal, onProgress }) => new Promise(resolve => {
  if (signal.aborted) { resolve({ ok: false, code: "cancelled" }); return; }
  let port: chrome.runtime.Port;
  try { port = chrome.runtime.connectNative(AGENT_HOST); }
  catch { resolve({ ok: false, code: "bridge" }); return; }

  let finished = false;
  const finish = (reply: LocalAgentReply) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    try { port.disconnect(); } catch { /* The host closed its side. */ }
    resolve(reply);
  };
  const cancel = () => {
    try { port.postMessage({ type: "run_cancel", runId: request.runId } satisfies LocalAgentRequest); }
    catch { /* Disconnect also closes the native run. */ }
    finish({ ok: false, code: "cancelled" });
  };
  const timer = setTimeout(() => finish({ ok: false, code: "timed_out" }), AGENT_HOST_RESPONSE_TIMEOUT);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    finish({ ok: false, code: "interrupted" });
  });
  port.onMessage.addListener(reply => {
    if (finished) return;
    if (reply?.ok === true && reply.progress) {
      const { phase, charsGenerated, latestHeading, previewTail, cancellable } = reply.progress;
      if (phase === "thinking" || phase === "writing") onProgress({ phase,
        ...(Number.isSafeInteger(charsGenerated) && charsGenerated >= 0 && { charsGenerated }),
        ...(typeof latestHeading === "string" && { latestHeading: latestHeading.slice(0, 160) }),
        ...(typeof previewTail === "string" && { previewTail: previewTail.slice(-600) }),
        ...(typeof cancellable === "boolean" && { cancellable }),
      });
      return;
    }
    if (reply?.ok === true && typeof reply.markdown === "string") { finish({ ok: true, markdown: reply.markdown }); return; }
    const code = reply?.ok === false && (reply.code === "cancelled" ? "cancelled"
      : AGENT_HOST_FAILURE_CODES.find(candidate => candidate === reply.code));
    const detail = code && typeof reply.detail === "string" ? reply.detail.slice(0, 160).trim() : undefined;
    finish({ ok: false, code: code || "agent_failed", ...(detail && { detail }) });
  });
  signal.addEventListener("abort", cancel, { once: true });
  try { port.postMessage(request); }
  catch { finish({ ok: false, code: "bridge" }); }
});

function notify(projectId: string) {
  try {
    const signal: ProjectPageSignal = { projectId, updatedAt: Date.now(), nonce: crypto.randomUUID() };
    void chrome.storage.local.set({ [PROJECT_PAGE_SIGNAL]: signal }).catch(() => undefined);
  } catch { /* IndexedDB remains the source of truth if the extension is closing. */ }
}

type ActiveRun = { controller: AbortController; pageId?: string };

export function createProjectPages(runAgent: RunAgent = nativeRun) {
  const active = new Map<string, ActiveRun>();
  let restorePromise: Promise<void> | undefined;
  const restore = () => restorePromise ??= recoverInterruptedRuns().catch(error => {
    restorePromise = undefined;
    throw error;
  });

  async function recoverInterruptedRuns() {
    const tx = (await getDatabase()).transaction("projectPageRuns", "readwrite");
    const ids: string[] = [];
    for (const run of await tx.store.getAll()) {
      if (run.status !== "running" || active.has(run.id)) continue;
      await tx.store.put({ id: run.id, pageId: run.pageId, mode: run.mode, agent: run.agent,
        status: "failed", failure: "interrupted", updatedAt: Date.now() });
      ids.push(run.id);
    }
    await tx.done;
    ids.forEach(notify);
  }

  async function execute(message: StartMessage, project: NonNullable<Awaited<ReturnType<typeof projectHead>>>,
    sourceMode: ProjectPage["sourceMode"], sourceIds: string[], state: ProjectPageRun, run: ActiveRun, base?: ProjectPage) {
    const id = message.projectId, { signal } = run.controller;
    const db = await getDatabase();
    const initial = state.progress!;
    let progress = initial;
    let terminal = false;
    let writes = Promise.resolve();

    const idle = (): ProjectPageRun => ({ id, mode: state.mode, agent: state.agent, pageId: state.pageId, status: "idle", updatedAt: Date.now() });
    const publish = async (value: ProjectPageRun) => {
      if (active.get(id) !== run || signal.aborted) return;
      await db.put("projectPageRuns", value);
      notify(id);
    };
    const report = (change: Partial<AgentUpdateProgress>) => {
      if (signal.aborted || terminal) return;
      progress = { ...progress, ...change };
      const next = progress;
      writes = writes.then(() => publish({ ...state, progress: next, updatedAt: Date.now() })).catch(() => undefined);
    };
    const fail = async (failure: AgentFailure, failureDetail?: string) => {
      terminal = true;
      await writes;
      await publish({ ...idle(), status: "failed", failure, ...(failureDetail && { failureDetail }) });
    };

    try {
      const refine = state.mode === "refine";
      const material = await prepareProjectPageMaterial(project, sourceMode, sourceIds, base, refine);
      if (signal.aborted) return;
      if ((!base && !material.document?.trim() && !material.excerpts.length) ||
        (state.mode === "update" && !material.excerpts.length)) { await fail("empty"); return; }
      const zh = project.locale === "zh-CN";
      const kind = base?.kind ?? (message.type === "ATLAS_PAGE_GENERATE" ? message.kind : undefined) ?? "auto";
      const prompt = [
        skill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "").trim(),
        JSON.stringify({ language: zh ? "zh-CN" : "en", mode: state.mode, kind, projectTitle: project.title, projectGoal: project.goal,
          existingSpec: base?.spec, userInstruction: message.instruction?.trim() || undefined,
          projectDocument: material.document, sourceExcerpt: material.excerpts,
          availableAliases: material.evidence.map(ref => ref.id),
        }),
      ].join("\n\n");
      if (new TextEncoder().encode(JSON.stringify(prompt)).length > 8 * 1024 * 1024) { await fail("too_large"); return; }
      const sourceCount = material.document === undefined ? material.handoff?.sources.length ?? 0 : 1;
      const messageCount = material.excerpts.length;
      report({ phase: "thinking", sourceCount, messageCount, promptChars: prompt.length });
      await writes;
      if (signal.aborted) return;
      const reply = await runAgent({ type: "run", agent: message.agent, runId: crypto.randomUUID(), prompt }, {
        signal, onProgress: event => report(event),
      });
      if (signal.aborted) return;
      if (!reply.ok) {
        if (reply.code === "cancelled") { terminal = true; await writes; await publish(idle()); }
        else await fail(reply.code, "detail" in reply ? reply.detail : undefined);
        return;
      }
      if (!("markdown" in reply) || !reply.markdown.trim()) { await fail("empty"); return; }
      report({ phase: "verifying", cancellable: true });
      terminal = true;
      await writes;
      if (signal.aborted) return;
      const spec = parseProjectPageSpec(reply.markdown);
      if (!spec || message.type === "ATLAS_PAGE_GENERATE" && kind !== "auto" && spec.kind !== kind) {
        await fail("invalid_draft", zh ? "本地 Agent 返回的 JSON 不符合页面格式。" : "The local agent returned JSON that does not match the page schema.");
        return;
      }
      const refs = new Map(material.evidence.map(ref => [ref.id, ref]));
      const cited = new Set<string>(), unresolved = new Set<string>();
      for (const section of spec.sections) for (const item of projectPageCitedItems(section)) {
        if (!item.cite) continue;
        item.cite = [...new Set(item.cite)].filter(alias => {
          if (refs.has(alias)) { cited.add(alias); return true; }
          unresolved.add(alias);
          return false;
        });
        if (!item.cite.length) delete item.cite;
      }
      const retained = new Set(base?.evidence.map(ref => ref.id));
      const warnings: AgentDraftWarning[] = [];
      if (unresolved.size) warnings.push({ code: "unresolved_citations", references: [...unresolved] });
      if (material.excerpts.length && ![...cited].some(alias => !retained.has(alias))) warnings.push({ code: "no_new_message_citations" });
      const evidence = material.evidence.filter(ref => cited.has(ref.id) || retained.has(ref.id));
      const citations = Object.fromEntries(evidence.map(ref => [ref.id, ref]));
      const html = compileProjectPageHtml(spec, { citations, mode: "export", zh });
      // The export also contains title and excerpt text; its length bounds the sandbox payload.
      if (html.length > PROJECT_PAGE_PREVIEW_LIMIT) {
        await fail("too_large");
        return;
      }
      const now = Date.now();
      const page: ProjectPage = { id: crypto.randomUUID(), projectId: id, title: spec.title, kind: spec.kind,
        version: (base?.version ?? 0) + 1, previousId: base?.id, spec, html, sourceMode, sourceIds: material.sourceIds,
        covered: material.covered, handoffId: material.handoff?.id ?? base?.handoffId, evidence,
        ...(warnings.length && { warnings }), agent: message.agent,
        metrics: { durationMs: Math.max(0, now - initial.startedAt), sourceCount, messageCount, citationCount: cited.size },
        createdAt: now, updatedAt: now,
      };
      if (!await saveProjectPage(page, idle(), project, material, signal)) { if (!signal.aborted) await fail("source_changed"); return; }
      notify(id);
    } catch {
      await fail("agent_failed");
    } finally {
      if (active.get(id) === run && !signal.aborted) active.delete(id);
    }
  }

  async function handle(message: ProjectPageMessage): Promise<ProjectPageReply> {
    const { projectId } = message;
    if (!validId(projectId)) return { ok: false, code: "invalid_request" };
    await restore();
    if (message.type === "ATLAS_PAGE_CANCEL") {
      const run = active.get(projectId);
      if (!run) return { ok: true };
      run.controller.abort();
      try {
        const db = await getDatabase();
        const state = await db.get("projectPageRuns", projectId);
        if (state?.status === "running") {
          await db.put("projectPageRuns", { id: projectId, pageId: state.pageId, mode: state.mode, agent: state.agent,
            status: "idle", updatedAt: Date.now() });
          notify(projectId);
        }
      } finally {
        if (active.get(projectId) === run) active.delete(projectId);
      }
      return { ok: true };
    }
    if (message.type === "ATLAS_PAGE_DELETE") {
      if (!validId(message.pageId)) return { ok: false, code: "invalid_request" };
      if (active.get(projectId)?.pageId === message.pageId) return { ok: false, code: "busy" };
      if (!await deleteProjectPage(message.pageId, projectId)) return { ok: false, code: "page_missing" };
      notify(projectId);
      return { ok: true };
    }
    if (!isAgentInstruction(message.instruction) || typeof message.agent !== "string" ||
      !Object.hasOwn(LOCAL_AGENT_CAPABILITIES, message.agent) || !LOCAL_AGENT_CAPABILITIES[message.agent].supportsSummarize) {
      return { ok: false, code: "invalid_request" };
    }
    const create = message.type === "ATLAS_PAGE_GENERATE";
    if (create ? !["conversations", "project_doc"].includes(message.sourceMode) ||
      !Array.isArray(message.sourceIds) || message.sourceIds.length > 500 || !message.sourceIds.every(validId) ||
      (message.kind !== undefined && !PROJECT_PAGE_KINDS.includes(message.kind))
      : !validId(message.pageId) || !["incremental", "refine"].includes(message.mode) || message.mode === "refine" && !message.instruction?.trim()) {
      return { ok: false, code: "invalid_request" };
    }
    const project = await projectHead(projectId);
    if (!project) return { ok: false, code: "project_missing" };
    const base = create ? undefined : await getProjectPage(message.pageId);
    if (!create && base?.projectId !== projectId) return { ok: false, code: "page_missing" };
    const sourceMode = create ? message.sourceMode : base!.sourceMode;
    const sourceIds = create ? [...new Set(message.sourceIds)] : base!.sourceIds;
    const mode = create ? "create" : message.mode === "refine" ? "refine" : "update";
    const allowed = new Set(agentProjectSourceIds(project));
    if (mode !== "refine" && (sourceMode === "conversations" && !sourceIds.length || sourceIds.some(id => !allowed.has(id)))) {
      return { ok: false, code: "source_scope" };
    }
    if (active.has(projectId)) return { ok: false, code: "busy" };
    const run: ActiveRun = { controller: new AbortController(), pageId: base?.id };
    active.set(projectId, run);
    const now = Date.now();
    const state: ProjectPageRun = { id: projectId, pageId: base?.id, mode, agent: message.agent, status: "running", updatedAt: now,
      progress: { phase: "preparing", startedAt: now, sourceCount: sourceIds.length, messageCount: 0, promptChars: 0, cancellable: true } };
    try { await (await getDatabase()).put("projectPageRuns", state); }
    catch (error) { if (active.get(projectId) === run) active.delete(projectId); throw error; }
    if (!run.controller.signal.aborted) {
      notify(projectId);
      void execute(message, project, sourceMode, sourceIds, state, run, base).catch(() => {
        if (active.get(projectId) === run && !run.controller.signal.aborted) active.delete(projectId);
      });
    }
    return { ok: true };
  }

  return { handle, restore };
}

const validId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 2048;
