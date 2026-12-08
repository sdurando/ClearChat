import { ArrowUpRight, Ban, Check, CheckCircle2, Clipboard, Code2, FileCode2, FileDiff, FolderGit2, LoaderCircle, Square, Terminal, Trash2, XCircle } from "lucide-react";
import { useState } from "react";
import { taskReviewText, type AgentTask, type AgentTaskDiff, type AgentTaskMessage } from "../../shared/agent-task";
import { LOCAL_AGENTS } from "../../shared/agent-update";
import { ReaderGuide } from "./ReaderGuide";

const taskFailureCopy: Record<string, [string, string]> = {
  bridge: ["本地连接程序未连接，请先在设置中检查连接。", "The local bridge is unavailable. Check Local data in Settings."],
  upgrade: ["请更新本地连接程序以支持此操作。", "Update the local bridge to use this action."],
  dirty: ["工作树存在未提交改动或未合并提交，请确认是否丢弃。", "This worktree has uncommitted changes or unmerged commits. Confirm before discarding."],
  worktree: ["无法访问该任务工作树，可能已被手动删除。", "Could not access this worktree. It may have been removed manually."],
};

function cleanTaskPlanDisplay(text: string) {
  return text
    .replace(/^\s*(?:#{1,6}\s*)?(?:Gemini|ChatGPT|Claude|DeepSeek|Kimi|Qwen|Grok|Perplexity|元宝|豆包|通义千问|文心一言)\s*(?:说|回复|回答|said|replied)\s*[:：]?\s*/iu, "")
    .trimStart();
}

function sendTaskMessage(message: AgentTaskMessage): Promise<{ ok?: boolean; code?: string; diff?: AgentTaskDiff } | undefined> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return Promise.resolve({ ok: false, code: "bridge" });
  }
  return chrome.runtime.sendMessage(message) as Promise<{ ok?: boolean; code?: string; diff?: AgentTaskDiff } | undefined>;
}

export function ProjectCodingTasks({ projectName, repository, tasks, zh }: {
  projectName: string;
  repository: string;
  tasks: AgentTask[];
  zh: boolean;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const [copiedId, setCopiedId] = useState<string>();
  const [diffs, setDiffs] = useState<Record<string, AgentTaskDiff>>({});
  const [busyKey, setBusyKey] = useState<string>();
  const [dirtyCleanupId, setDirtyCleanupId] = useState<string>();
  const [notice, setNotice] = useState("");

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(current => current === id ? undefined : current), 1800);
    } catch {
      /* Clipboard access is optional. */
    }
  };

  const formatTime = (timestamp: number) => new Intl.DateTimeFormat(zh ? "zh-CN" : "en", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(timestamp);

  const errorFor = (code?: string) => (taskFailureCopy[code ?? "bridge"] ?? taskFailureCopy.bridge)[zh ? 0 : 1];

  const handleCancel = async (task: AgentTask) => {
    if (busyKey) return;
    setBusyKey(`cancel:${task.id}`);
    setNotice("");
    try {
      const reply = await sendTaskMessage({ type: "ATLAS_TASK_CANCEL", projectId: task.projectId, taskId: task.id });
      if (!reply?.ok) setNotice(errorFor(reply?.code));
      else setNotice(t("已发送取消请求。", "Cancellation requested."));
    } catch {
      setNotice(errorFor("bridge"));
    } finally {
      setBusyKey(undefined);
    }
  };

  const handleDiff = async (task: AgentTask) => {
    if (diffs[task.id]) {
      setDiffs(current => { const next = { ...current }; delete next[task.id]; return next; });
      return;
    }
    if (busyKey) return;
    setBusyKey(`diff:${task.id}`);
    setNotice("");
    try {
      const reply = await sendTaskMessage({ type: "ATLAS_TASK_DIFF", projectId: task.projectId, taskId: task.id });
      const diffData = reply?.ok ? reply.diff : undefined;
      if (diffData) setDiffs(current => ({ ...current, [task.id]: diffData }));
      else setNotice(errorFor(reply?.code));
    } catch {
      setNotice(errorFor("bridge"));
    } finally {
      setBusyKey(undefined);
    }
  };

  const handleCleanup = async (task: AgentTask, discardChanges = false) => {
    if (busyKey) return;
    setBusyKey(`cleanup:${task.id}`);
    setNotice("");
    try {
      const reply = await sendTaskMessage({
        type: "ATLAS_TASK_CLEANUP",
        projectId: task.projectId,
        taskId: task.id,
        ...(discardChanges ? { discardChanges: true } : {}),
      });
      if (reply?.ok) {
        setDirtyCleanupId(undefined);
        setDiffs(current => { const next = { ...current }; delete next[task.id]; return next; });
        setNotice(t("已清理任务工作树。", "Task worktree cleaned."));
      } else if (reply?.code === "dirty") {
        setDirtyCleanupId(task.id);
        setNotice(errorFor("dirty"));
      } else {
        setNotice(errorFor(reply?.code));
      }
    } catch {
      setNotice(errorFor("bridge"));
    } finally {
      setBusyKey(undefined);
    }
  };

  return <article className="document-overview project-coding-tasks" aria-label={t("Coding 任务", "Coding tasks")}>
    <header className="document-overview-heading wiki-document-heading">
      <div className="wiki-document-location project-markdown-bar">
        <span>{t("Coding 任务", "Coding tasks")}</span>
        {repository ? <button type="button" className="wiki-chapter-tool project-repo-pill" title={repository} onClick={() => void copy("repo", repository)}>
          <FolderGit2 size={14} aria-hidden="true" />
          <span>{repository}</span>
          {copiedId === "repo" ? <Check size={13} aria-hidden="true" /> : <Clipboard size={13} aria-hidden="true" />}
        </button> : null}
      </div>
      <h1>{projectName}</h1>
    </header>

    {notice ? <p className="project-task-notice" role="status">{notice}</p> : null}

    {!tasks.length ? <section className="project-empty-state project-tasks-empty">
      <span className="project-empty-icon"><Code2 size={21} aria-hidden="true" /></span>
      <div className="project-empty-copy">
        <h2>{t("还没有代码交办任务", "No coding tasks yet")}</h2>
        <p>{t("在 AI 对话回复下方发起代码交办，或在侧边栏「代码任务」中绑定本地 Git 仓库后选择 Codex 或 Claude Code 运行。执行进度、Diff 预览与验证结果会自动汇集在这里。", "Start a code task from an AI reply, or bind a local Git repository in the sidebar and run with Codex or Claude Code. Progress, diff previews, and verification results will appear here.")}</p>
      </div>
    </section> : <ul className="project-task-list">
      {tasks.map(task => {
        const proposal = task.source.codeTask ?? task.source.codexTask;
        const title = proposal?.title ?? task.source.title;
        const agentLabel = LOCAL_AGENTS[task.agent ?? "codex"];
        const statusLabel = task.status === "completed" ? t("已完成", "Done")
          : task.status === "running" ? (task.cancelRequestedAt ? t("正在取消", "Cancelling") : t("运行中", "Running"))
            : task.status === "cancelled" ? t("已取消", "Cancelled") : t("未完成", "Incomplete");
        const worktree = task.result?.worktree ?? task.progress?.worktree;
        const diff = diffs[task.id];
        return <li key={task.id} className="project-task-card" data-status={task.status}>
          <header className="project-task-card-header">
            <div className="project-task-title-wrap">
              <span className="project-task-status" data-status={task.status}>
                {task.status === "running" ? <LoaderCircle size={12} className="spin" aria-hidden="true" />
                  : task.status === "completed" ? <CheckCircle2 size={12} aria-hidden="true" />
                    : task.status === "cancelled" ? <Ban size={12} aria-hidden="true" />
                      : <XCircle size={12} aria-hidden="true" />}
                {statusLabel}
              </span>
              <span className="project-task-agent-pill">{agentLabel}</span>
              <h2>{title}</h2>
            </div>
            <time dateTime={new Date(task.createdAt).toISOString()}>{formatTime(task.createdAt)}</time>
          </header>

          {task.status === "running" && task.progress ? (
            <div className="project-task-live-bar" role="status">
              <div className="project-task-live-info">
                <span className="project-task-live-step">{task.progress.lastStep || t("正在隔离 Worktree 中执行…", "Running in isolated worktree…")}</span>
                {task.progress.lastCommand ? <code className="project-task-live-cmd"><Terminal size={12} aria-hidden="true" />{task.progress.lastCommand}</code> : null}
              </div>
              {task.progress.cancellable !== false ? (
                <button type="button" className="project-task-action-link is-danger" disabled={Boolean(task.cancelRequestedAt) || busyKey === `cancel:${task.id}`} onClick={() => void handleCancel(task)}>
                  <Square size={12} aria-hidden="true" />
                  <span>{task.cancelRequestedAt || busyKey === `cancel:${task.id}` ? t("取消中…", "Cancelling…") : t("取消任务", "Cancel task")}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="project-task-meta-row">
            {task.source.url ? <a className="project-task-action-link" href={task.source.url} target="_blank" rel="noreferrer">
              <ArrowUpRight size={13} aria-hidden="true" />{t("打开原对话", "Open source chat")}
            </a> : null}
            {worktree && !task.cleanedAt ? <button type="button" className="project-task-action-link" title={worktree} onClick={() => void copy(`wt:${task.id}`, worktree)}>
              <FolderGit2 size={13} aria-hidden="true" />
              <span>{copiedId === `wt:${task.id}` ? t("已复制 Worktree 路径", "Worktree path copied") : worktree}</span>
            </button> : null}
            {worktree && !task.cleanedAt ? <button type="button" className="project-task-action-link" disabled={busyKey === `diff:${task.id}`} onClick={() => void handleDiff(task)}>
              <FileDiff size={13} aria-hidden="true" />
              <span>{busyKey === `diff:${task.id}` ? t("读取 Diff…", "Loading diff…") : diff ? t("收起 Diff", "Hide diff") : t("查看 Diff", "View diff")}</span>
            </button> : null}
            {worktree && task.status !== "running" ? (
              task.cleanedAt ? (
                <span className="project-task-cleaned-tag">{t("工作树已清理", "Worktree cleaned")}</span>
              ) : (
                <button type="button" className="project-task-action-link" disabled={busyKey === `cleanup:${task.id}`} onClick={() => void handleCleanup(task, false)}>
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{busyKey === `cleanup:${task.id}` ? t("清理中…", "Cleaning…") : t("清理工作树", "Clean worktree")}</span>
                </button>
              )
            ) : null}
            {task.status === "completed" && task.result ? <button type="button" className="project-task-action-link is-accent" onClick={() => void copy(`res:${task.id}`, taskReviewText(task, zh))}>
              {copiedId === `res:${task.id}` ? <Check size={13} aria-hidden="true" /> : <Clipboard size={13} aria-hidden="true" />}
              <span>{copiedId === `res:${task.id}` ? t("已复制回执", "Result copied") : t("复制回执", "Copy result")}</span>
            </button> : null}
          </div>

          {dirtyCleanupId === task.id && !task.cleanedAt ? (
            <div className="project-task-dirty-alert" role="alert">
              <span>{t("此工作树包含未提交改动或未合并提交。是否丢弃改动并删除工作树？", "This worktree has uncommitted changes or unmerged commits. Discard changes and remove it?")}</span>
              <div className="project-task-dirty-actions">
                <button type="button" className="project-task-action-link" onClick={() => setDirtyCleanupId(undefined)}>{t("保留", "Keep")}</button>
                <button type="button" className="project-task-action-link is-danger" disabled={busyKey === `cleanup:${task.id}`} onClick={() => void handleCleanup(task, true)}>
                  {t("丢弃改动并清理", "Discard & clean")}
                </button>
              </div>
            </div>
          ) : null}

          {diff ? (
            <section className="project-task-diff-viewer" aria-label={t("代码变更预览", "Code diff preview")}>
              {diff.stat ? <pre className="project-task-diff-stat">{diff.stat}</pre> : null}
              {diff.untrackedFiles.length ? <div className="project-task-diff-untracked">
                <strong>{t("新增未跟踪文件：", "Untracked files:")}</strong>
                {diff.untrackedFiles.map(file => <code key={file}>{file}</code>)}
              </div> : null}
              {diff.patch ? <pre className="project-task-diff-patch">{diff.patch}</pre> : <p className="muted">{t("暂无可显示的补丁差异。", "No patch diff available.")}</p>}
              {diff.truncated ? <small className="muted">{t("补丁内容较长，已截断显示。", "Diff output was truncated.")}</small> : null}
            </section>
          ) : null}

          {task.result ? <div className="project-task-evidence">
            <div className="project-task-evidence-block">
              <h3><FileCode2 size={14} aria-hidden="true" />{t("改动文件", "Changed files")} <small>{task.result.files.length + (task.result.filesOmitted ?? 0)}</small></h3>
              {task.result.files.length ? <ul className="project-task-files">
                {task.result.files.map(file => <li key={file}><code>{file}</code></li>)}
              </ul> : <p className="muted">{t("Git 未记录文件改动。", "No changed files recorded.")}</p>}
            </div>

            <div className="project-task-evidence-block">
              <h3><Terminal size={14} aria-hidden="true" />{t("验证命令", "Verification commands")}</h3>
              {task.result.checks.length ? <ul className="project-task-checks">
                {task.result.checks.map((check, index) => <li key={index} data-passed={check.exitCode === 0}>
                  <span>{check.exitCode === 0 ? t("通过", "Passed") : `${t("失败", "Failed")} (${check.exitCode})`}</span>
                  <code>{check.command}</code>
                </li>)}
              </ul> : <p className="muted">{t("未捕获独立的测试或检查命令。", "No standalone check command captured.")}</p>}
            </div>

            {task.result.summary ? <details className="project-task-disclosure" open={task.status === "completed"}>
              <summary>{t(`${agentLabel} 执行说明`, `${agentLabel} summary`)}</summary>
              <div className="project-task-disclosure-body"><ReaderGuide content={task.result.summary} complete document zh={zh} /></div>
            </details> : null}
          </div> : null}

          <details className="project-task-disclosure">
            <summary>{t("交办的原方案", "Source plan")}</summary>
            <div className="project-task-disclosure-body"><ReaderGuide content={cleanTaskPlanDisplay(task.source.text)} complete document zh={zh} /></div>
          </details>
        </li>;
      })}
    </ul>}
  </article>;
}
