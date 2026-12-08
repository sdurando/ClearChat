import { Download, ExternalLink, Globe, MoreHorizontal, Pencil, RefreshCw, Shield, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatAgentFailureText } from "../canvas/agent-draft-warnings";
import { AgentRunProgress, formatAgentDraftMetrics } from "../canvas/components/AgentRunProgress";
import { agentIntegrationAvailable } from "../canvas/hooks/useAgentUpdates";
import { groupProjectPageVersions, useProjectPages } from "../canvas/hooks/useProjectPages";
import { downloadFile } from "../export/download-file";
import { AGENT_INSTRUCTION_LIMIT, LOCAL_AGENTS, type AgentUpdateMessage, type LocalAgent, type LocalAgentReply } from "../shared/agent-update";
import type { FocusSession } from "../shared/focus-session";
import { projectIdentity } from "../shared/project-continuation";
import { compileProjectPageHtml } from "../shared/project-page-compiler";
import type { ProjectPage, ProjectPageKind, ProjectPageMessage, ProjectPageReply } from "../shared/project-pages";
import { agentProjectSourceIds, currentAgentMarkdown } from "../storage/agent-markdown";
import { countPageUnorganizedMessages } from "../storage/project-pages";
import { sendSidecarMessage } from "./host";

const KIND_LABELS: Record<ProjectPageKind, [string, string]> = {
  auto: ["自动匹配", "Auto"],
  study: ["互动复习", "Study"],
  architecture: ["架构全景", "Architecture"],
  comparison: ["对比决策", "Comparison"],
  timeline: ["路线清单", "Timeline"],
  gallery: ["多版画廊", "Gallery"],
};

function pageFilename(title: string, redacted = false): string {
  const safe = title.trim().replace(/[\\/:*?"<>|\r\n]+/gu, "-").replace(/\s+/gu, "-").slice(0, 64) || "specleaf-page";
  return `${safe}${redacted ? "-clean" : ""}.html`;
}

function pageReplyError(code: string | undefined, zh: boolean): string {
  switch (code) {
    case "busy": return zh ? "当前项目正在生成互动网页，请稍候或先取消。" : "A page is already generating for this project.";
    case "source_scope": return zh ? "没有可用于生成的对话或项目正文，请先同步对话。" : "No synced conversations or project document available.";
    case "page_missing": return zh ? "该互动网页已不存在，请刷新。" : "This page no longer exists.";
    case "project_missing": return zh ? "项目已变更，请刷新后重试。" : "Project changed. Refresh and retry.";
    default: return zh ? "无法发起生成，请检查本地连接器与 Agent 状态。" : "Could not start generation. Check the local bridge and agent.";
  }
}

export function ProjectPages({
  project,
  conversationId,
  zh,
  onNotify,
}: {
  project: FocusSession;
  conversationId: string;
  zh: boolean;
  onNotify?: (notice: { kind: "info" | "error"; text: string } | null) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const projectId = projectIdentity(project);
  const { pages, run } = useProjectPages(true, projectId);
  const groups = useMemo(() => groupProjectPageVersions(pages), [pages]);
  const hasDoc = Boolean(currentAgentMarkdown(project).trim());
  const projectSources = useMemo(() => agentProjectSourceIds(project), [project]);
  const currentLinked = Boolean(conversationId && projectSources.includes(conversationId));

  const [sourceChoice, setSourceChoice] = useState<"project_doc" | "current" | "all">(
    hasDoc ? "project_doc" : currentLinked ? "current" : "all",
  );
  const [kind, setKind] = useState<ProjectPageKind>("auto");
  const [agent, setAgent] = useState<LocalAgent>("codex");
  const [availableAgents, setAvailableAgents] = useState<LocalAgent[]>();
  const [instruction, setInstruction] = useState("");
  const [showOptions, setShowOptions] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [refiningId, setRefiningId] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [refineText, setRefineText] = useState("");
  const [unorganizedByPage, setUnorganizedByPage] = useState<Record<string, number>>({});
  const lastFailureRef = useRef<string>("");

  const report = (kindNotice: "info" | "error", text: string) => onNotify?.({ kind: kindNotice, text });

  useEffect(() => {
    if (!hasDoc && sourceChoice === "project_doc") {
      setSourceChoice(currentLinked ? "current" : "all");
    } else if (!currentLinked && sourceChoice === "current") {
      setSourceChoice(hasDoc ? "project_doc" : "all");
    }
  }, [hasDoc, currentLinked, sourceChoice]);

  useEffect(() => {
    if (!agentIntegrationAvailable() || typeof chrome === "undefined" || !chrome.permissions?.contains) return;
    let live = true;
    void chrome.permissions.contains({ permissions: ["nativeMessaging"] }).then(async granted => {
      if (!granted || !live) return;
      const reply = await chrome.runtime.sendMessage({ type: "ATLAS_AGENT_CONNECT" } satisfies AgentUpdateMessage) as LocalAgentReply;
      if (live && reply?.ok && "agents" in reply) {
        setAvailableAgents(reply.agents);
        if (reply.agents.length) setAgent(prev => reply.agents.includes(prev) ? prev : reply.agents[0]);
      }
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (run?.status !== "failed" || !run.failure) return;
    const key = `${run.updatedAt}:${run.failure}:${run.failureDetail ?? ""}`;
    if (lastFailureRef.current === key) return;
    lastFailureRef.current = key;
    onNotify?.({ kind: "error", text: formatAgentFailureText(run.failure, run.failureDetail, LOCAL_AGENTS[run.agent], zh) });
  }, [run?.status, run?.failure, run?.failureDetail, run?.updatedAt, run?.agent, zh, onNotify]);

  useEffect(() => {
    let live = true;
    if (!groups.length) {
      setUnorganizedByPage(prev => Object.keys(prev).length ? {} : prev);
      return;
    }
    void Promise.all(groups.map(async ({ latest }) => [latest.id, await countPageUnorganizedMessages(latest, project)] as const))
      .then(entries => {
        if (live) setUnorganizedByPage(Object.fromEntries(entries));
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [groups, project]);

  const running = run?.status === "running";
  const canGenerate = agentIntegrationAvailable() && (hasDoc || projectSources.length > 0);
  const pageDate = useMemo(
    () => new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    [zh],
  );

  const ensureBridge = async () => {
    if (!await chrome.permissions.request({ permissions: ["nativeMessaging"] })) {
      throw new Error(t("请允许连接本地 Agent。", "Allow access to the local agent."));
    }
  };

  const generate = async () => {
    if (!canGenerate || submitting || running) return;
    onNotify?.(null);
    setSubmitting(true);
    try {
      await ensureBridge();
      const sourceMode = sourceChoice === "project_doc" ? "project_doc" : "conversations";
      const sourceIds = sourceChoice === "current" && currentLinked
        ? [conversationId]
        : projectSources;
      const trimmed = instruction.trim();
      const reply = await chrome.runtime.sendMessage({
        type: "ATLAS_PAGE_GENERATE",
        projectId,
        agent,
        sourceMode,
        sourceIds,
        kind,
        ...(trimmed ? { instruction: trimmed } : {}),
      } satisfies ProjectPageMessage) as ProjectPageReply;
      if (!reply?.ok) throw new Error(pageReplyError(reply?.code, zh));
      if (trimmed) setInstruction("");
      setShowOptions(false);
    } catch (failure) {
      report("error", failure instanceof Error ? failure.message : t("无法开始生成。", "Could not start page generation."));
    } finally {
      setSubmitting(false);
    }
  };

  const updatePage = async (page: ProjectPage, mode: "incremental" | "refine", customInstruction?: string) => {
    if (submitting || running) return;
    onNotify?.(null);
    setSubmitting(true);
    try {
      await ensureBridge();
      const trimmed = customInstruction?.trim();
      const reply = await chrome.runtime.sendMessage({
        type: "ATLAS_PAGE_UPDATE",
        projectId,
        pageId: page.id,
        agent,
        mode,
        ...(trimmed ? { instruction: trimmed } : {}),
      } satisfies ProjectPageMessage) as ProjectPageReply;
      if (!reply?.ok) throw new Error(pageReplyError(reply?.code, zh));
      if (mode === "refine") {
        setRefiningId(undefined);
        setRefineText("");
      }
    } catch (failure) {
      report("error", failure instanceof Error ? failure.message : t("无法更新网页。", "Could not update this page."));
    } finally {
      setSubmitting(false);
    }
  };

  const cancelRun = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await chrome.runtime.sendMessage({ type: "ATLAS_PAGE_CANCEL", projectId } satisfies ProjectPageMessage);
      report("info", t("已取消本次网页生成。", "Page generation cancelled."));
    } catch {
      report("error", t("取消请求失败，请稍后重试。", "Could not cancel generation."));
    } finally {
      setCancelling(false);
    }
  };

  const openPage = async (page: ProjectPage) => {
    try {
      const result = await sendSidecarMessage({ type: "ATLAS_OPEN_PAGE", pageId: page.id });
      if (!result?.ok) throw new Error();
    } catch {
      report("error", t("无法打开互动网页标签页，请重试。", "Could not open the page tab."));
    }
  };

  const downloadPage = (page: ProjectPage, redacted = false) => {
    const html = redacted && page.spec
      ? compileProjectPageHtml(page.spec, { citations: {}, mode: "export", includeExcerpts: false, zh })
      : page.html;
    downloadFile(html, pageFilename(page.title, redacted), "text/html;charset=utf-8");
    report("info", redacted
      ? t(`已导出脱敏网页「${page.title}.html」，可直接发给他人。`, `Exported clean HTML "${page.title}.html".`)
      : t(`已下载「${page.title}.html」，双击即可离线打开。`, `Downloaded "${page.title}.html".`));
  };

  const removePage = async (page: ProjectPage) => {
    setConfirmDeleteId(undefined);
    const reply = await chrome.runtime.sendMessage({
      type: "ATLAS_PAGE_DELETE",
      projectId,
      pageId: page.id,
    } satisfies ProjectPageMessage) as ProjectPageReply;
    if (reply?.ok) report("info", t("已删除该互动网页。", "Page deleted."));
    else report("error", pageReplyError(reply?.code, zh));
  };

  return (
    <section className="native-pages" aria-label={t("互动网页", "Interactive pages")}>
      <article className="native-context-card native-pages-creator">
        <div className="native-pages-creator-head">
          <div className="native-pages-icon"><Globe size={15} aria-hidden="true" /></div>
          <div className="native-pages-creator-copy">
            <h2>{t("对话转互动网页", "Interactive HTML page")}</h2>
            <p>{t("生成可交互单文件 HTML，点击单独打开或直接分享", "Generate a standalone interactive HTML file to review or share")}</p>
          </div>
        </div>

        {canGenerate && !running ? (
          <>
            <div className="native-pages-source-pills" role="group" aria-label={t("生成来源", "Source scope")}>
              {hasDoc ? (
                <button type="button" className={sourceChoice === "project_doc" ? "is-active" : undefined} onClick={() => setSourceChoice("project_doc")}>
                  {t("项目进展.md", "Progress MD")}
                </button>
              ) : null}
              {currentLinked ? (
                <button type="button" className={sourceChoice === "current" ? "is-active" : undefined} onClick={() => setSourceChoice("current")}>
                  {t("当前对话", "Current chat")}
                </button>
              ) : null}
              {projectSources.length > 0 ? (
                <button type="button" className={sourceChoice === "all" ? "is-active" : undefined} onClick={() => setSourceChoice("all")}>
                  {t(`全部对话 (${projectSources.length})`, `All chats (${projectSources.length})`)}
                </button>
              ) : null}
            </div>

            <div className="native-pages-guidance">
              <button
                type="button"
                className={`native-guidance-toggle${instruction.trim() || kind !== "auto" ? " has-value" : ""}`}
                aria-expanded={showOptions}
                onClick={() => setShowOptions(open => !open)}
              >
                <Pencil size={12} aria-hidden="true" />
                <span>{instruction.trim()
                  ? t("已填定制要求", "Custom guidance set")
                  : kind !== "auto"
                    ? t(`形态：${KIND_LABELS[kind][0]}`, `Kind: ${KIND_LABELS[kind][1]}`)
                    : t("指定形态或补充要求（可选）", "Kind & guidance (optional)")}</span>
              </button>
              {showOptions ? (
                <div className="native-pages-options">
                  <div className="native-pages-kind-row" role="group" aria-label={t("网页形态", "Page kind")}>
                    {(Object.entries(KIND_LABELS) as Array<[ProjectPageKind, [string, string]]>).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={kind === value ? "is-active" : undefined}
                        onClick={() => setKind(value)}
                      >
                        {label[zh ? 0 : 1]}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    maxLength={AGENT_INSTRUCTION_LIMIT}
                    value={instruction}
                    disabled={submitting}
                    aria-label={t("网页定制要求", "Page instructions")}
                    placeholder={t("例如：把复变映射做成可拖动滑块演示，最后加 3 道自测题…", "e.g. Add a slider demo and 3 quiz questions…")}
                    onChange={event => setInstruction(event.target.value)}
                  />
                </div>
              ) : null}
            </div>

            <div className="native-pages-submit-row">
              <select
                className="native-agent-mini-select"
                aria-label={t("执行 Agent", "Local agent")}
                value={agent}
                disabled={submitting}
                onChange={event => setAgent(event.target.value as LocalAgent)}
              >
                {Object.entries(LOCAL_AGENTS).map(([id, label]) => {
                  const missing = availableAgents && !availableAgents.includes(id as LocalAgent);
                  return <option key={id} value={id}>{missing ? `${label} (${t("未安装", "Missing")})` : label}</option>;
                })}
              </select>
              <button
                type="button"
                className="native-primary native-pages-generate-btn"
                disabled={submitting}
                onClick={() => void generate()}
              >
                <Sparkles size={14} aria-hidden="true" />
                {submitting ? t("启动中…", "Starting…") : t("生成互动网页", "Generate HTML")}
              </button>
            </div>
          </>
        ) : !canGenerate ? (
          <p className="native-progress-status">
            {t("先将当前对话加入此项目，即可一键生成互动网页。", "Add a conversation to this project to generate an interactive HTML page.")}
          </p>
        ) : null}

        {running && run ? (
          <AgentRunProgress
            compact
            agentName={LOCAL_AGENTS[run.agent] ?? run.agent}
            status="running"
            progress={run.progress}
            zh={zh}
            onCancel={() => void cancelRun()}
            cancelling={cancelling}
          />
        ) : null}
      </article>

      {groups.length > 0 ? (
        <ul className="native-pages-list" aria-label={t("已生成的互动网页", "Generated interactive pages")}>
          {groups.map(({ latest, versions }) => {
            const unorganized = unorganizedByPage[latest.id] ?? 0;
            const unorganizedTurns = unorganized >= 2 ? Math.ceil(unorganized / 2) : unorganized;
            const kindLabel = latest.kind === "custom" ? t("独立网页", "HTML") : KIND_LABELS[latest.kind]?.[zh ? 0 : 1] ?? latest.kind;
            const metricsLabel = formatAgentDraftMetrics(latest.metrics, zh);
            const isRefining = refiningId === latest.id;
            return (
              <li key={latest.id} className="native-page-card">
                <div className="native-page-row">
                  <button
                    type="button"
                    className="native-page-open"
                    title={t("在新标签页打开完整互动网页", "Open interactive HTML in a new tab")}
                    onClick={() => void openPage(latest)}
                  >
                    <span className="native-page-file-badge" aria-hidden="true">HTML</span>
                    <span className="native-page-copy">
                      <strong>
                        <span>{latest.title}.html</span>
                        {versions.length > 1 ? <small className="native-page-version">v{latest.version}</small> : null}
                      </strong>
                      <small className="native-page-meta">
                        <span>{kindLabel}</span>
                        <span aria-hidden="true">·</span>
                        <time dateTime={new Date(latest.updatedAt).toISOString()}>{pageDate.format(latest.updatedAt)}</time>
                        {unorganized > 0 ? (
                          <em className="native-page-delta">{t(`+${unorganizedTurns} 轮可合并`, `+${unorganizedTurns} turns`)}</em>
                        ) : null}
                      </small>
                      {metricsLabel ? <small className="native-page-metrics">{metricsLabel}</small> : null}
                    </span>
                    <ExternalLink size={13} className="native-page-ext-icon" aria-hidden="true" />
                  </button>
                  <div className="native-page-actions">
                    <button
                      type="button"
                      className="native-tool native-page-icon-btn"
                      aria-label={t(`下载 ${latest.title}.html`, `Download ${latest.title}.html`)}
                      title={t("下载单文件 HTML（可直接发给他人离线打开）", "Download standalone HTML to share")}
                      onClick={() => downloadPage(latest, false)}
                    >
                      <Download size={13} aria-hidden="true" />
                    </button>
                    <details className="native-hero-more native-page-more">
                      <summary className="native-tool" aria-label={t("更多操作", "More actions")}>
                        <MoreHorizontal size={14} aria-hidden="true" />
                      </summary>
                      <div className="native-hero-more-popover">
                        {latest.sourceIds.length > 0 ? (
                          <button type="button" className="native-tool" disabled={running || submitting} onClick={event => {
                            event.currentTarget.closest("details")?.removeAttribute("open");
                            void updatePage(latest, "incremental");
                          }}>
                            <RefreshCw size={13} aria-hidden="true" />{t("增量更新", "Incremental update")}
                          </button>
                        ) : null}
                        <button type="button" className="native-tool" disabled={running || submitting} onClick={event => {
                          event.currentTarget.closest("details")?.removeAttribute("open");
                          setRefiningId(id => id === latest.id ? undefined : latest.id);
                          setRefineText("");
                        }}>
                          <Pencil size={13} aria-hidden="true" />{t("一句话微调", "Refine page")}
                        </button>
                        <button type="button" className="native-tool" onClick={event => {
                          event.currentTarget.closest("details")?.removeAttribute("open");
                          downloadPage(latest, true);
                        }}>
                          <Shield size={13} aria-hidden="true" />{t("脱敏导出 .html", "Clean export .html")}
                        </button>
                        <button type="button" className="native-tool sidecar-menu-danger" disabled={running || submitting} onClick={event => {
                          event.currentTarget.closest("details")?.removeAttribute("open");
                          setConfirmDeleteId(latest.id);
                        }}>
                          <Trash2 size={13} aria-hidden="true" />{t("删除", "Delete")}
                        </button>
                      </div>
                    </details>
                  </div>
                </div>
                {confirmDeleteId === latest.id ? (
                  <div className="native-inline-confirm-row" role="alert">
                    <span>{t("删除该互动网页？", "Delete this interactive page?")}</span>
                    <div className="native-inline-confirm-actions">
                      <button type="button" className="native-tool native-inline-danger" disabled={running || submitting} onClick={() => void removePage(latest)}>{t("确认删除", "Delete")}</button>
                      <button type="button" className="native-tool" onClick={() => setConfirmDeleteId(undefined)}>{t("取消", "Cancel")}</button>
                    </div>
                  </div>
                ) : null}
                {isRefining ? (
                  <form className="native-page-refine-form" onSubmit={event => {
                    event.preventDefault();
                    if (!refineText.trim()) return;
                    void updatePage(latest, "refine", refineText);
                  }}>
                    <input
                      autoFocus
                      type="text"
                      maxLength={AGENT_INSTRUCTION_LIMIT}
                      value={refineText}
                      disabled={submitting || running}
                      placeholder={t("输入微调要求，如：给第 2 题加提示 / 放大演示图…", "Describe a targeted edit…")}
                      onChange={event => setRefineText(event.target.value)}
                    />
                    <div className="native-page-refine-actions">
                      <button type="button" className="native-tool" onClick={() => setRefiningId(undefined)}>{t("取消", "Cancel")}</button>
                      <button type="submit" className="native-primary" disabled={!refineText.trim() || submitting || running}>{t("开始微调", "Apply")}</button>
                    </div>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : !running ? (
        <p className="native-pages-empty">
          {t("还没有互动网页。点击上方按钮，把讨论变成可离线分享的交互网页。", "No interactive pages yet. Generate one above to turn this chat into a shareable HTML page.")}
        </p>
      ) : null}
    </section>
  );
}
