import { ArrowLeft, ArrowUpRight, Check, ChevronRight, Clipboard, Download, FileDiff, FolderGit2, LoaderCircle, Play, RefreshCw, Sparkles, Square, Terminal, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { downloadAgentInstaller } from "../export/agent-installer";
import { AGENT_TASK_SIGNAL, TASK_ACCEPTANCE_LIMIT, taskReviewText, type AgentTask, type AgentTaskDiff, type AgentTaskDraft, type CodexRepository } from "../shared/agent-task";
import { LOCAL_AGENTS, type LocalAgent } from "../shared/agent-update";
import type { FocusSession } from "../shared/focus-session";
import { projectIdentity } from "../shared/project-continuation";
import { getDatabase } from "../storage/db";
import { appendProjectConclusion } from "../storage/sidecar-projects";
import { ReaderGuide } from "../canvas/components/ReaderGuide";
import { sendSidecarMessage } from "./host";

const failureText: Record<string, [string, string]> = {
  bridge: ["本地连接程序未连接。请安装或更新后重试。", "The local bridge is unavailable. Install or update it and try again."],
  upgrade: ["本地连接程序需要更新才能使用此功能。", "Update the local bridge to use this feature."],
  agent_missing: ["本机未找到所选 Agent CLI。请安装并登录后重试。", "The selected agent CLI was not found. Install and sign in, then try again."],
  auth_required: ["请先登录本地 Agent CLI 或刷新登录凭据。", "Sign in to the local agent CLI or refresh its credentials."],
  rate_limited: ["本地 Agent 已达到速率或用量限制，请稍后重试。", "The agent reached a rate or usage limit. Try again later."],
  too_large: ["任务上下文超过单次大小限制，请精简后再试。", "The task context exceeds the size limit. Shorten it and retry."],
  repository: ["请选择已有提交的本地 Git 仓库。", "Choose a local Git repository with at least one commit."],
  repository_changed: ["项目绑定的仓库已变化。请核对后重试。", "The linked repository changed. Review it and try again."],
  picker: ["无法打开系统选择窗口，可以改用路径绑定。", "The system picker could not open. You can enter the path instead."],
  binding: ["这个项目正在选择仓库。", "A repository picker is already open for this project."],
  worktree: ["无法准备工作树或读取改动。请查看任务路径。", "Could not prepare the worktree or read its changes. Check the task path."],
  agent_failed: ["Agent 执行未完成。已生成的改动可在任务工作树查看。", "The agent did not complete. Inspect any changes in the task worktree."],
  interrupted: ["连接已中断。可在任务工作树检查已产生的改动。", "The connection was interrupted. Inspect any changes in the task worktree."],
  timed_out: ["任务已超时。可在任务工作树检查已产生的改动。", "The task timed out. Inspect any changes in the task worktree."],
  cancelled: ["任务已取消。若已产生部分改动，可在工作树查看或清理。", "Task cancelled. Inspect or clean any partial changes in the worktree."],
  dirty: ["工作树有未提交改动或未合并提交。请先检查，或确认丢弃改动后清理。", "This worktree has uncommitted changes or unmerged commits. Inspect first or confirm discard."],
  source_changed: ["原对话或选中的回复已变化，请回到回复重新交办。", "The source chat or reply changed. Open the handoff again from the reply."],
  version_changed: ["项目正文已更新。请确认当前版本后再次运行。", "The document updated. Review the current version before running."],
  busy: ["此项目已有任务在运行。", "This project already has a running task."],
};

function useProjectTasks(projectId?: string) {
  const [state, setState] = useState<{ projectId?: string; repository: string; tasks: AgentTask[] }>({ repository: "", tasks: [] });
  useEffect(() => {
    if (!projectId) return;
    let active = true, revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const db = await getDatabase();
      const [binding, tasks] = await Promise.all([db.get("agentTaskRepositories", projectId), db.getAllFromIndex("agentTasks", "by-project", projectId)]);
      if (active && request === revision) setState({ projectId, repository: binding?.repository ?? "", tasks: tasks.sort((a, b) => b.createdAt - a.createdAt) });
    };
    const load = () => void refresh().catch(() => undefined);
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local" && changes[AGENT_TASK_SIGNAL]) load(); };
    chrome.storage?.onChanged?.addListener(changed);
    load();
    return () => { active = false; chrome.storage?.onChanged?.removeListener(changed); };
  }, [projectId]);
  return state.projectId === projectId ? state : { repository: "", tasks: [] };
}

function TaskRepository({ projectId, repository, zh, draft, onBusy }: { projectId: string; repository: string; zh: boolean; draft: boolean; onBusy: (busy: boolean) => void }) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const windows = /^Win/u.test(navigator.platform);
  const [path, setPath] = useState(repository);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [codexProjects, setCodexProjects] = useState<CodexRepository[]>();
  const [installHint, setInstallHint] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const showError = (code?: string) => {
    setError((failureText[code ?? "bridge"] ?? failureText.bridge)[zh ? 0 : 1]);
    setInstallHint(!code || code === "bridge" || code === "upgrade");
  };
  useEffect(() => {
    if (!draft || repository || !chrome.permissions?.contains) return;
    let live = true;
    void chrome.permissions.contains({ permissions: ["nativeMessaging"] }).then(async granted => {
      if (!granted || !live) return;
      const result = await sendSidecarMessage({ type: "ATLAS_TASK_LIST_REPOSITORIES", projectId });
      if (live && result?.ok && Array.isArray(result.repositories)) setCodexProjects(result.repositories);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [draft, projectId, repository]);
  const listProjects = async () => {
    setLoadingProjects(true); setError(""); setInstallHint(false);
    try {
      if (!await chrome.permissions.request({ permissions: ["nativeMessaging"] })) return showError("bridge");
      const result = await sendSidecarMessage({ type: "ATLAS_TASK_LIST_REPOSITORIES", projectId });
      if (result?.ok && Array.isArray(result.repositories)) setCodexProjects(result.repositories);
      else showError(result?.code);
    } catch { showError("bridge"); }
    finally { setLoadingProjects(false); }
  };
  const choose = async (repositoryPath?: string) => {
    setBusy(true); onBusy(true); setError(""); setInstallHint(false); setDownloaded(false);
    try {
      if (!await chrome.permissions.request({ permissions: ["nativeMessaging"] })) return showError("bridge");
      const result = await sendSidecarMessage(repositoryPath === undefined ? { type: "ATLAS_TASK_PICK_REPOSITORY", projectId, zh } : { type: "ATLAS_TASK_BIND", projectId, repository: repositoryPath });
      if (result?.ok) { setPath(result.repository); setManual(false); setCodexProjects(undefined); }
      else if (result?.code !== "cancelled") showError(result?.code);
    } catch { showError("bridge"); }
    finally { setBusy(false); onBusy(false); }
  };
  const download = async () => {
    try { await downloadAgentInstaller(zh); setDownloaded(true); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  };
  const repoName = repository ? repository.split(/[\\/]/u).filter(Boolean).at(-1) ?? repository : "";
  return <div className={`native-task-binding native-repo-card${repository ? " is-linked" : ""}`}>
    <div className="native-repo-row">
      <span className={`native-repo-icon${repository ? " is-linked" : ""}`} aria-hidden="true"><FolderGit2 size={15} /></span>
      {repository ? (
        <div className="native-repo-meta" title={repository}>
          <div className="native-repo-title-line">
            <strong>{repoName}</strong>
            <span className="native-repo-dot is-linked" aria-hidden="true" />
          </div>
          <small>{repository}</small>
        </div>
      ) : (
        <div className="native-repo-meta">
          <strong>{draft ? t("选择 Git 仓库", "Choose Git repository") : t("未绑定代码仓库", "No repository linked")}</strong>
          <small>{t("绑定本地 Git 仓库后可执行任务", "Link a local Git repo to run tasks")}</small>
        </div>
      )}
      <button type="button" className="native-tool native-repo-switch-btn" disabled={busy || loadingProjects} onClick={() => void listProjects()}>
        {loadingProjects ? t("读取中…", "Loading…") : repository ? t("切换", "Switch") : t("绑定仓库", "Link repo")}
      </button>
    </div>
    {codexProjects && (codexProjects.length ? <ul className="native-task-repositories" aria-label={t("本地 Git 仓库", "Local Git repositories")}>
      {codexProjects.map(item => <li key={item.repository}><button type="button" disabled={busy || item.repository === repository} onClick={() => void choose(item.repository)} title={item.repository}>
        <FolderGit2 size={14} aria-hidden="true" /><span><strong>{item.name}</strong><small>{item.repository}</small></span><ChevronRight size={13} aria-hidden="true" />
      </button></li>)}
    </ul> : <p role="status" className="native-repo-status">{t("未找到可用本地仓库，可浏览文件夹或输入路径。", "No local Git repo found. Browse or enter a path.")}</p>)}
    {error && <p role="alert" className="native-repo-error">{error}</p>}
    {(!repository || codexProjects || error) && <div className="native-task-actions">
      {installHint && windows && <button type="button" className="native-tool" onClick={() => void download()}><Download size={13} aria-hidden="true" />{t("更新连接程序", "Update bridge")}</button>}
      {windows && <button type="button" className="native-tool" disabled={busy} onClick={() => void choose()}>{t("浏览文件夹", "Browse")}</button>}
      <button type="button" className="native-tool" disabled={busy} onClick={() => setManual(value => !value)} aria-expanded={manual}>{t("输入路径", "Path")}</button>
    </div>}
    {downloaded && <p role="status" className="native-repo-status">{t("运行安装器更新后重试。", "Run the installer, then try again.")}</p>}
    {manual && <form className="native-task-settings" onSubmit={event => { event.preventDefault(); void choose(path.trim()); }}>
      <label>{t("本地 Git 仓库路径", "Local Git repository path")}<input required value={path} maxLength={4096} onChange={event => setPath(event.target.value)} /></label>
      <button type="submit" className="native-tool native-primary" disabled={busy || !path.trim()}>{t("绑定仓库", "Link repository")}</button>
    </form>}
  </div>;
}

function cleanTaskPlanDisplay(text: string) {
  return text
    .replace(/^\s*(?:#{1,6}\s*)?(?:Gemini|ChatGPT|Claude|DeepSeek|Kimi|Qwen|Grok|Perplexity|元宝|豆包|通义千问|文心一言)\s*(?:说|回复|回答|said|replied)\s*[:：]?\s*/iu, "")
    .trimStart();
}

function TaskText({ title, content, zh }: { title: string; content: string; zh: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="native-task-plan" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    {open && <ReaderGuide content={cleanTaskPlanDisplay(content)} complete document zh={zh} />}
  </details>;
}

function prefillConclusion(task: AgentTask, zh: boolean) {
  if (!task.result) return "";
  const proposal = task.source.codeTask ?? task.source.codexTask;
  const title = proposal?.title ?? task.source.title;
  const totalFiles = task.result.files.length + (task.result.filesOmitted ?? 0);
  const passed = task.result.checks.filter(item => item.exitCode === 0).length;
  const totalChecks = task.result.checks.length;
  const lines = [
    `### ${title}`,
    zh
      ? `- 改动文件：${totalFiles} 个${totalChecks ? ` · 验证命令：${passed}/${totalChecks} 通过` : ""}`
      : `- Changed files: ${totalFiles}${totalChecks ? ` · Verification: ${passed}/${totalChecks} passed` : ""}`,
  ];
  const summary = task.result.summary.trim();
  if (summary) lines.push(summary.length > 800 ? `${summary.slice(0, 800)}…` : summary);
  return lines.join("\n\n").slice(0, TASK_ACCEPTANCE_LIMIT);
}

export function ProjectAgentTasks({ project, projects = [], draft, closeDraft, conversationId, zh, onProject, bridgeAvailable = true, draftActionBusy = false, onDraftTaskPrompt, onNotify }: {
  project?: FocusSession; projects?: FocusSession[]; draft?: AgentTaskDraft; closeDraft?: () => void;
  conversationId: string; zh: boolean; onProject?: (id: string) => void;
  bridgeAvailable?: boolean; draftActionBusy?: boolean; onDraftTaskPrompt?: () => void;
  onNotify?: (notice: { kind: "info" | "error"; text: string } | null) => void;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const draftProposal = draft?.codeTask ?? draft?.codexTask;
  const [chosen, setChosen] = useState<string>();
  const [agent, setAgent] = useState<LocalAgent>("codex");
  const [detectedAgents, setDetectedAgents] = useState<LocalAgent[]>();
  const [checkingAgents, setCheckingAgents] = useState(false);
  const [selectingRepository, setSelectingRepository] = useState(false);
  const [acceptance, setAcceptance] = useState(() => draftProposal?.acceptanceCriteria.join("\n") ?? "");
  const [busy, setBusy] = useState(false);
  const [planExpanded, setPlanExpanded] = useState(false);
  const [localFeedback, setLocalFeedback] = useState("");
  const setFeedback = (text: string) => {
    if (onNotify) onNotify(text ? { kind: "info", text } : null);
    else setLocalFeedback(text);
  };
  const [adopting, setAdopting] = useState<string>();
  const [conclusion, setConclusion] = useState("");
  const [diffs, setDiffs] = useState<Record<string, AgentTaskDiff>>({});
  const [diffLoading, setDiffLoading] = useState<string>();
  const [dirtyCleanupId, setDirtyCleanupId] = useState<string>();
  const [taskActionBusy, setTaskActionBusy] = useState<string>();

  const scoped = draft ? projects.find(item => projectIdentity(item) === chosen) ?? project ?? (projects.length === 1 ? projects[0] : undefined) : project;
  const projectId = scoped && projectIdentity(scoped);
  const { repository, tasks } = useProjectTasks(projectId);
  const setup = projectId && <TaskRepository key={projectId} projectId={projectId} repository={repository} zh={zh} draft={Boolean(draft)} onBusy={setSelectingRepository} />;

  const detectAgents = async () => {
    if (!projectId || checkingAgents) return;
    setCheckingAgents(true);
    setFeedback("");
    try {
      if (chrome.permissions?.request && !await chrome.permissions.request({ permissions: ["nativeMessaging"] })) {
        setFeedback(failureText.bridge[zh ? 0 : 1]);
        return;
      }
      const reply = await sendSidecarMessage({ type: "ATLAS_TASK_LIST_AGENTS", projectId });
      if (reply?.ok && Array.isArray(reply.agents)) {
        setDetectedAgents(reply.agents);
        if (reply.agents.length && !reply.agents.includes(agent)) setAgent(reply.agents[0]);
      } else {
        setFeedback((failureText[reply?.code ?? "bridge"] ?? failureText.bridge)[zh ? 0 : 1]);
      }
    } catch {
      setFeedback(failureText.bridge[zh ? 0 : 1]);
    } finally {
      setCheckingAgents(false);
    }
  };

  const launch = async () => {
    if (!scoped || !projectId || !draft || busy || selectingRepository) return;
    setBusy(true); setFeedback("");
    try {
      const result = await sendSidecarMessage({
        type: "ATLAS_TASK_START",
        draftId: draft.id,
        projectId,
        versionId: scoped.id,
        versionUpdatedAt: scoped.updatedAt,
        acceptance,
        repository,
        ...(agent !== "codex" ? { agent } : {}),
      });
      if (result?.ok) { onProject?.(projectId); closeDraft?.(); }
      else setFeedback((failureText[result?.code] ?? failureText.bridge)[zh ? 0 : 1]);
    } catch { setFeedback(failureText.bridge[zh ? 0 : 1]); }
    finally { setBusy(false); }
  };

  const cancelTask = async (task: AgentTask) => {
    if (!projectId || taskActionBusy) return;
    setTaskActionBusy(`cancel:${task.id}`);
    setFeedback("");
    try {
      const result = await sendSidecarMessage({ type: "ATLAS_TASK_CANCEL", projectId, taskId: task.id });
      if (!result?.ok) setFeedback((failureText[result?.code ?? "bridge"] ?? failureText.bridge)[zh ? 0 : 1]);
      else setFeedback(t("已发送取消请求。", "Cancellation requested."));
    } catch {
      setFeedback(failureText.bridge[zh ? 0 : 1]);
    } finally {
      setTaskActionBusy(undefined);
    }
  };

  const toggleDiff = async (task: AgentTask) => {
    if (!projectId) return;
    if (diffs[task.id]) {
      setDiffs(current => { const next = { ...current }; delete next[task.id]; return next; });
      return;
    }
    setDiffLoading(task.id);
    setFeedback("");
    try {
      const result = await sendSidecarMessage({ type: "ATLAS_TASK_DIFF", projectId, taskId: task.id });
      if (result?.ok && result.diff) setDiffs(current => ({ ...current, [task.id]: result.diff }));
      else setFeedback((failureText[result?.code ?? "bridge"] ?? failureText.bridge)[zh ? 0 : 1]);
    } catch {
      setFeedback(failureText.bridge[zh ? 0 : 1]);
    } finally {
      setDiffLoading(undefined);
    }
  };

  const cleanupWorktree = async (task: AgentTask, discardChanges = false) => {
    if (!projectId || taskActionBusy) return;
    setTaskActionBusy(`cleanup:${task.id}`);
    setFeedback("");
    try {
      const result = await sendSidecarMessage({ type: "ATLAS_TASK_CLEANUP", projectId, taskId: task.id, ...(discardChanges ? { discardChanges: true } : {}) });
      if (result?.ok) {
        setDirtyCleanupId(undefined);
        setDiffs(current => { const next = { ...current }; delete next[task.id]; return next; });
        setFeedback(t("已清理任务工作树。", "Task worktree cleaned."));
      } else if (result?.code === "dirty") {
        setDirtyCleanupId(task.id);
        setFeedback(failureText.dirty[zh ? 0 : 1]);
      } else {
        setFeedback((failureText[result?.code ?? "bridge"] ?? failureText.bridge)[zh ? 0 : 1]);
      }
    } catch {
      setFeedback(failureText.bridge[zh ? 0 : 1]);
    } finally {
      setTaskActionBusy(undefined);
    }
  };

  const reuse = async (task: AgentTask, copy: boolean) => {
    if (busy) return;
    setBusy(true); setFeedback("");
    const text = taskReviewText(task, zh);
    try {
      if (copy) { await navigator.clipboard.writeText(text); setFeedback(t("已复制回执。", "Result copied.")); return; }
      const result = await sendSidecarMessage({ type: "ATLAS_SIDECAR_HANDOFF", conversationId: task.source.conversationId, text,
        ...(task.source.conversationId.startsWith("gemini:") && { geminiSourceUrl: task.source.url }) });
      setFeedback(result?.ok ? t("已填入原对话，确认后发送。", "Added to the source chat. Review it before sending.")
        : result?.reason === "draft" ? t("输入框已有草稿。可复制回执后粘贴。", "The composer already has a draft. Copy and paste the result when ready.")
          : t("当前无法填入。可复制回执。", "The result could not be inserted. Copy it to continue."));
    } catch { setFeedback(t("操作未完成，请确认原对话后重试。", "Could not complete the action. Check the source chat and try again.")); }
    finally { setBusy(false); }
  };

  const saveConclusion = async () => {
    if (!project || !conclusion.trim() || busy) return;
    setBusy(true); setFeedback("");
    try {
      await appendProjectConclusion(project, conclusion, zh);
      setAdopting(undefined); setConclusion("");
      setFeedback(t("已保存为新版项目正文。", "Saved a new version of the project document."));
    } catch (error) { setFeedback(error instanceof Error ? error.message : t("无法保存结论。", "Could not save the conclusion.")); }
    finally { setBusy(false); }
  };

  const agentName = LOCAL_AGENTS[agent];

  return <section className="native-agent-tasks" aria-label={t("Agent 任务", "Agent tasks")}>
    {draft ? <>
      <button type="button" className="native-tool native-task-back" disabled={busy} onClick={closeDraft}><ArrowLeft size={14} aria-hidden="true" />{t("返回", "Back")}</button>
      <header><h1>{draftProposal?.title ?? t("交办代码任务", "Send code task")}</h1></header>
      <p className="native-task-source" title={draft.title}>{draft.title}</p>
      <label className="native-task-field">{t("项目", "Project")}
        <select value={projectId ?? ""} disabled={selectingRepository || busy} onChange={event => { setChosen(event.target.value || undefined); setFeedback(""); }}>
          <option value="" disabled>{t("选择项目", "Choose a project")}</option>
          {projects.map(item => <option key={projectIdentity(item)} value={projectIdentity(item)}>{item.title}</option>)}
        </select>
      </label>
      {!projects.length && <p>{t("请先返回项目列表，新建一个项目。", "Return to the project list and create a project first.")}</p>}
      {setup}
      <div className="native-task-field">
        <div className="native-task-agent-row">
          <span>{t("执行 Agent", "Execution agent")}</span>
          {projectId ? <button type="button" className="native-task-detect-btn" disabled={checkingAgents || busy} onClick={() => void detectAgents()}>
            <RefreshCw size={11} className={checkingAgents ? "spin" : undefined} aria-hidden="true" />
            {checkingAgents ? t("检测中…", "Checking…") : t("检测本机", "Check local")}
          </button> : null}
        </div>
        <select
          className="native-task-agent-select"
          aria-label={t("选择执行 Agent", "Choose execution agent")}
          value={agent}
          disabled={busy || selectingRepository}
          onChange={event => setAgent(event.target.value as LocalAgent)}
        >
          {(Object.keys(LOCAL_AGENTS) as LocalAgent[]).map(id => {
            const installed = detectedAgents?.includes(id);
            const suffix = detectedAgents ? ` (${installed ? t("已就绪", "Ready") : t("未安装", "Missing")})` : "";
            return <option key={id} value={id}>{LOCAL_AGENTS[id]}{suffix}</option>;
          })}
        </select>
      </div>
      {draftProposal ? <>
        <div className="native-task-field">{t("任务指令", "Task instruction")}
          <p className="native-task-instruction" tabIndex={0}>{draftProposal.instruction}</p>
        </div>
        <TaskText title={t("查看原回复全文", "View full original reply")} content={draft.text} zh={zh} />
      </> : (
        <section className="native-task-source-card" aria-label={t("交办方案", "Task plan")}>
          <div className="native-task-source-card-head">
            <span>{t("交办方案", "Task plan")}</span>
            <button type="button" className="native-task-expand-btn" onClick={() => setPlanExpanded(value => !value)}>
              {planExpanded ? t("收起", "Collapse") : t("展开全文", "Expand")}
            </button>
          </div>
          <div className={`native-task-source-card-body${planExpanded ? " is-expanded" : ""}`}>
            <ReaderGuide content={cleanTaskPlanDisplay(draft.text)} complete document zh={zh} />
          </div>
        </section>
      )}
      <label className="native-task-field">{draftProposal ? t("验收条件", "Acceptance criteria") : t("补充验收条件", "Additional acceptance criteria")}
        <textarea rows={draftProposal ? 3 : 2} maxLength={TASK_ACCEPTANCE_LIMIT} value={acceptance} onChange={event => setAcceptance(event.target.value)}
          placeholder={t("可选，方案里已有的条件会随任务发送", "Optional. Criteria in the plan are already included.")} />
      </label>
      <button type="button" className="native-tool native-primary native-task-run" disabled={busy || !repository || selectingRepository} onClick={() => void launch()}>
        <Play size={14} aria-hidden="true" />{busy ? t("正在启动…", "Starting…") : draftProposal ? t(`确认并运行 ${agentName}`, `Confirm and run ${agentName}`) : t("运行任务", "Run task")}
      </button>
    </> : <>
      {bridgeAvailable ? setup : null}
      {!tasks.length ? (
        <section className="native-task-empty-minimal" aria-label={t("发起代码任务", "Start a code task")}>
          <p className="native-task-empty-copy">{t("暂无任务 · 生成提案后点回复下方入口即可运行", "No tasks yet · Draft a proposal, then launch from the reply")}</p>
          {onDraftTaskPrompt ? (
            <button type="button" className="native-primary native-hero-primary-btn" disabled={busy || draftActionBusy} onClick={onDraftTaskPrompt}>
              <Sparkles size={13} aria-hidden="true" />{t("让当前 AI 生成代码任务", "Ask AI to draft a code task")}
            </button>
          ) : null}
          {!bridgeAvailable ? <p className="native-task-bridge-note">{t("在设置中连接本地 Agent 后即可绑定仓库。", "Connect the local agent in Settings to link a repo.")}</p> : null}
        </section>
      ) : <>
        {onDraftTaskPrompt ? (
          <button type="button" className="native-tool native-task-prompt-btn" disabled={busy || draftActionBusy} onClick={onDraftTaskPrompt}>
            <Sparkles size={14} aria-hidden="true" />{t("让当前 AI 生成代码任务", "Ask AI to draft a code task")}
          </button>
        ) : null}
        <div className="native-task-section-label">
          <span>{t("任务记录", "Task runs")}</span>
          <small>{tasks.length}</small>
        </div>
      </>}
      {tasks.map((task, index) => {
        const proposal = task.source.codeTask ?? task.source.codexTask;
        const taskAgent = LOCAL_AGENTS[task.agent ?? "codex"];
        const worktree = task.result?.worktree ?? task.progress?.worktree;
        const statusText = task.status === "completed" ? t("已完成", "Done")
          : task.status === "running" ? (task.cancelRequestedAt ? t("取消中", "Cancelling") : t("运行中", "Running"))
            : task.status === "cancelled" ? t("已取消", "Cancelled") : t("未完成", "Incomplete");
        const diff = diffs[task.id];
        return <details className="native-task-item" key={task.id} open={index === 0 || undefined}>
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span>{proposal?.title ?? task.source.title}</span>
            <small className={`native-task-status is-${task.status}`}>{taskAgent} · {statusText}</small>
          </summary>
          <div className="native-task-result">
            {task.status === "running" && task.progress ? (
              <div className="native-task-live-progress" role="status">
                <div className="native-task-live-row">
                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                  <span>{task.progress.lastStep || t("正在执行代码任务…", "Running code task…")}</span>
                </div>
                {task.progress.lastCommand ? <code className="native-task-live-cmd"><Terminal size={11} aria-hidden="true" />{task.progress.lastCommand}</code> : null}
                {task.progress.cancellable !== false ? (
                  <button type="button" className="native-tool native-task-cancel-btn" disabled={Boolean(task.cancelRequestedAt) || taskActionBusy === `cancel:${task.id}`} onClick={() => void cancelTask(task)}>
                    <Square size={12} aria-hidden="true" />
                    {task.cancelRequestedAt || taskActionBusy === `cancel:${task.id}` ? t("正在取消…", "Cancelling…") : t("取消任务", "Cancel task")}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="native-task-actions">
              <a className="native-tool" href={task.source.url} target="_blank" rel="noreferrer"><ArrowUpRight size={13} aria-hidden="true" />{t("打开方案对话", "Open source chat")}</a>
              {worktree && !task.cleanedAt ? (
                <button type="button" className="native-tool" disabled={diffLoading === task.id} onClick={() => void toggleDiff(task)}>
                  <FileDiff size={13} aria-hidden="true" />
                  {diffLoading === task.id ? t("读取 Diff…", "Loading diff…") : diff ? t("收起 Diff", "Hide diff") : t("查看 Diff", "View diff")}
                </button>
              ) : null}
              {worktree && task.status !== "running" ? (
                task.cleanedAt ? (
                  <span className="native-task-cleaned-pill">{t("工作树已清理", "Cleaned")}</span>
                ) : (
                  <button type="button" className="native-tool" disabled={taskActionBusy === `cleanup:${task.id}`} onClick={() => void cleanupWorktree(task, false)}>
                    <Trash2 size={13} aria-hidden="true" />
                    {taskActionBusy === `cleanup:${task.id}` ? t("清理中…", "Cleaning…") : t("清理工作树", "Clean worktree")}
                  </button>
                )
              ) : null}
            </div>

            {dirtyCleanupId === task.id && !task.cleanedAt ? (
              <div className="native-task-dirty-guard" role="alert">
                <p>{t("该工作树包含未提交改动或未合并提交。确认丢弃这些改动并删除工作树？", "This worktree has uncommitted changes or unmerged commits. Discard them and remove the worktree?")}</p>
                <div className="native-task-actions">
                  <button type="button" className="native-tool" onClick={() => setDirtyCleanupId(undefined)}>{t("保留", "Keep")}</button>
                  <button type="button" className="native-tool is-danger" disabled={taskActionBusy === `cleanup:${task.id}`} onClick={() => void cleanupWorktree(task, true)}>
                    {t("丢弃改动并清理", "Discard & clean")}
                  </button>
                </div>
              </div>
            ) : null}

            {diff ? (
              <div className="native-task-diff-box">
                {diff.stat ? <pre className="native-task-diff-stat">{diff.stat}</pre> : null}
                {diff.untrackedFiles.length ? <p className="native-task-diff-untracked">
                  <strong>{t("未跟踪文件：", "Untracked: ")}</strong>{diff.untrackedFiles.join(", ")}
                </p> : null}
                {diff.patch ? <pre className="native-task-diff-patch">{diff.patch}</pre> : <p className="native-muted">{t("暂无可显示的补丁内容。", "No patch diff available.")}</p>}
                {diff.truncated ? <small className="native-muted">{t("补丁较长，已截断展示。", "Diff output truncated.")}</small> : null}
              </div>
            ) : null}

            <TaskText title={t("交办的方案", "Task source plan")} content={task.source.text} zh={zh} />
            {worktree && !task.cleanedAt && <p className="native-task-path" title={worktree}><FolderGit2 size={14} aria-hidden="true" />{worktree}</p>}
            {task.failure && <p role="status">{(failureText[task.failure] ?? failureText.agent_failed)[zh ? 0 : 1]}</p>}
            {task.result && <>
              <p><strong>{t("改动文件", "Changed files")}</strong> {task.result.files.length + (task.result.filesOmitted ?? 0)}</p>
              {task.result.files.length > 0 && <ul>{task.result.files.map(file => <li key={file}><code>{file}</code></li>)}</ul>}
              <p><strong>{t("验证命令", "Verification commands")}</strong></p>
              {task.result.checks.length ? <ul>{task.result.checks.map(({ command, exitCode }, i) => <li key={i}>{exitCode === 0 ? t("通过", "Passed") : `${t("失败", "Failed")} (${exitCode})`} <code>{command}</code></li>)}</ul>
                : <p>{t("未捕获独立的测试或检查命令。", "No standalone test or check command was captured.")}</p>}
              {task.result.summary && <TaskText title={t(`${taskAgent} 说明`, `${taskAgent} notes`)} content={task.result.summary} zh={zh} />}
              {task.status === "completed" && <><div className="native-task-actions">
                {task.source.conversationId === conversationId && <button className="native-tool native-primary" type="button" disabled={busy} onClick={() => void reuse(task, false)}><Check size={14} aria-hidden="true" />{conversationId.startsWith("gemini:") ? t("带回 Gemini", "Return to Gemini") : t("带回原对话", "Insert in source chat")}</button>}
                <button className="native-tool" type="button" disabled={busy} onClick={() => void reuse(task, true)}><Clipboard size={14} aria-hidden="true" />{t("复制回执", "Copy result")}</button>
                <button className="native-tool" type="button" disabled={busy} onClick={() => { setAdopting(task.id); setConclusion(prefillConclusion(task, zh)); }}>{t("采纳结论", "Adopt conclusion")}</button>
              </div>
              {adopting === task.id && <form className="native-task-settings" onSubmit={event => { event.preventDefault(); void saveConclusion(); }}>
                <label>{t("写入项目正文的结论", "Conclusion to save in the project document")}
                  <textarea required rows={3} maxLength={TASK_ACCEPTANCE_LIMIT} value={conclusion} onChange={event => setConclusion(event.target.value)} />
                </label>
                <div className="native-task-actions">
                  <button className="native-tool" type="button" disabled={busy} onClick={() => setAdopting(undefined)}>{t("取消", "Cancel")}</button>
                  <button className="native-tool native-primary" type="submit" disabled={busy || !conclusion.trim()}>{t("保存结论", "Save conclusion")}</button>
                </div>
              </form>}
              </>}
            </>}
          </div>
        </details>;
      })}
    </>}
    {!onNotify && localFeedback && <p className="native-context-feedback" role="status">{localFeedback}</p>}
  </section>;
}
