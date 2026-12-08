import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, ExternalLink, FileText, FolderOpen, Globe, MessageSquareText, Plus, Search, Sparkles, X } from "lucide-react";
import type { FocusSession } from "../../shared/focus-session";
import { LOCAL_WORKSPACE_SIGNAL, type WorkspaceRootStatus } from "../../shared/local-workspace";
import type { MessageSourceRange, ReaderSearchContext } from "../../shared/message-location";
import { PROJECT_PAGE_SIGNAL, type ProjectPage } from "../../shared/project-pages";
import type { Conversation, ConversationMessage, ImportJob } from "../../shared/types";
import { createLivingProject } from "../../storage/focus-sessions";
import { countWorkspaceUnsyncedMessages, ensureWorkspacePermission, getWorkspaceRootStatus, pickWorkspaceRoot } from "../../storage/local-workspace";
import { listProjectPages } from "../../storage/project-pages";
import { linkConversationsToProject } from "../../storage/sidecar-links";
import { groupFocusVersions, savedFocusProjects } from "../focus-versions";
import { groupProjectPageVersions } from "../hooks/useProjectPages";
import { usePreferences } from "../preferences";
import { relativeDay } from "../relative-day";
import { projectIdentity } from "../../shared/project-continuation";
import { useAgentUpdates } from "../hooks/useAgentUpdates";
import { AgentExportDialog } from "./AgentExportDialog";
import { HomeRecentProjects } from "./HomeRecentProjects";
import { WorkbenchDialog } from "./WorkbenchDialog";
import { WorkbenchSyncPanel } from "./WorkbenchSyncPanel";
import "../workbench-home.css";

interface HomeRecentPage {
  page: ProjectPage;
  projectTitle: string;
}

export function ReviewHome({ sessions, conversations, importJob, importSource, selectedIds, sourcesRequest, createProjectRequest, onPreviewAction,
  onSelectedIds, onReadConversation, onSession, onProjectCreated, onProjectsChanged, onScan, onHydrate, onZip, onPause, onResumeImport, onConnect, onPrioritize }: {
  sessions: FocusSession[]; conversations: Conversation[]; importJob: ImportJob | null; importSource: "web" | "zip";
  selectedIds: Set<string>; sourcesRequest?: number; createProjectRequest?: number; onSelectedIds: (ids: Set<string>) => void; onPreviewAction?: () => void;
  onReadConversation: (id: string, message?: ConversationMessage, range?: MessageSourceRange, search?: ReaderSearchContext) => void;
  onSession: (id: string) => void; onProjectCreated: (session: FocusSession) => void; onProjectsChanged: () => Promise<void>;
  onScan: () => void; onHydrate: (ids: string[], force?: boolean) => void | Promise<boolean>; onZip: (file: File) => void;
  onPause: () => void; onResumeImport: () => void; onConnect: () => void; onPrioritize: (id: string) => void | Promise<boolean>;
}) {
  const { locale } = usePreferences();
  const zh = locale === "zh-CN";
  const sources = useRef<HTMLDivElement>(null);
  const projectName = useRef<HTMLInputElement>(null);
  const [projectSources, setProjectSources] = useState<string[]>();
  const [exportSelection, setExportSelection] = useState<Set<string>>();
  const [exportHint, setExportHint] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceRootStatus>({ state: "unsupported" });
  const [signalTick, setSignalTick] = useState(0);
  const [pageCounts, setPageCounts] = useState<Map<string, number>>(() => new Map());
  const [unsyncedCounts, setUnsyncedCounts] = useState<Map<string, number>>(() => new Map());
  const [recentPages, setRecentPages] = useState<HomeRecentPage[]>([]);
  const [globalQuery, setGlobalQuery] = useState("");
  const saved = useMemo(() => sessions.filter(session => session.status !== "preview"), [sessions]);
  const projects = useMemo(() => savedFocusProjects(saved), [saved]);
  const agentUpdates = useAgentUpdates(!onPreviewAction);
  const readyIds = useMemo(() => new Set(agentUpdates.filter(item => item.draft).map(item => item.id)), [agentUpdates]);
  const reviewProjects = useMemo(() => projects.filter(project => readyIds.has(projectIdentity(project))), [projects, readyIds]);
  const olderReading = useMemo(() => groupFocusVersions(saved).filter(group => group.latest.mode !== "work"), [saved]);

  useEffect(() => {
    if (onPreviewAction) return;
    let live = true;
    void getWorkspaceRootStatus().then(next => { if (live) setWorkspaceStatus(next); }).catch(() => undefined);
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== "local") return;
      if (LOCAL_WORKSPACE_SIGNAL in changes || PROJECT_PAGE_SIGNAL in changes) {
        setSignalTick(tick => tick + 1);
        void getWorkspaceRootStatus().then(next => { if (live) setWorkspaceStatus(next); }).catch(() => undefined);
      }
    };
    const storageApi = typeof chrome !== "undefined" ? chrome.storage?.onChanged : undefined;
    storageApi?.addListener(onChanged);
    return () => {
      live = false;
      storageApi?.removeListener(onChanged);
    };
  }, [onPreviewAction]);

  useEffect(() => {
    if (onPreviewAction || !projects.length) {
      setPageCounts(new Map());
      setUnsyncedCounts(new Map());
      setRecentPages([]);
      return;
    }
    let live = true;
    const isWorkspaceReady = workspaceStatus.state === "ready";
    void Promise.all(projects.map(async project => {
      const id = projectIdentity(project);
      const [pages, unsynced] = await Promise.all([
        listProjectPages(id).catch(() => [] as ProjectPage[]),
        isWorkspaceReady ? countWorkspaceUnsyncedMessages(project).catch(() => 0) : Promise.resolve(0),
      ]);
      const latestPages = groupProjectPageVersions(pages).map(group => ({
        page: group.latest,
        projectTitle: project.title,
      }));
      return { id, pageCount: latestPages.length, unsynced, latestPages };
    })).then(results => {
      if (!live) return;
      const nextPages = new Map<string, number>();
      const nextUnsynced = new Map<string, number>();
      const allPages: HomeRecentPage[] = [];
      for (const item of results) {
        if (item.pageCount > 0) nextPages.set(item.id, item.pageCount);
        if (item.unsynced > 0) nextUnsynced.set(item.id, item.unsynced);
        allPages.push(...item.latestPages);
      }
      allPages.sort((a, b) => b.page.updatedAt - a.page.updatedAt);
      setPageCounts(nextPages);
      setUnsyncedCounts(nextUnsynced);
      setRecentPages(allPages.slice(0, 6));
    });
    return () => { live = false; };
  }, [onPreviewAction, projects, workspaceStatus.state, signalTick]);

  useEffect(() => { if (sourcesRequest) sources.current?.scrollIntoView?.({ block: "start" }); }, [sourcesRequest]);
  useEffect(() => {
    if (!createProjectRequest || onPreviewAction) return;
    setName("");
    setError("");
    setProjectSources([]);
  }, [createProjectRequest, onPreviewAction]);

  const start = (ids: string[]) => {
    if (onPreviewAction) { onPreviewAction(); return; }
    setName(""); setError(""); setProjectSources(ids);
  };
  const exportSelected = () => {
    if (onPreviewAction) { onPreviewAction(); return; }
    const ids = conversations.filter(source => selectedIds.has(source.id)).map(source => source.id);
    if (ids.length) { setExportSelection(new Set(ids)); setExportHint(false); return; }
    setExportHint(true);
    sources.current?.scrollIntoView?.({ block: "nearest" });
    const firstSource = sources.current?.querySelector<HTMLElement>('.workbench-sync-item input[type="checkbox"]');
    (firstSource ?? sources.current?.querySelector<HTMLElement>(".workbench-sync-controls button"))?.focus({ preventScroll: true });
  };
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const project = await createLivingProject(name, "", locale, projectSources);
      setProjectSources(undefined);
      onProjectCreated(project);
    } catch { setError(zh ? "项目创建失败，请重试。" : "Could not create the project. Try again."); }
    finally { setBusy(false); }
  };
  const handleWorkspaceAction = async () => {
    const next = workspaceStatus.state === "needs_permission"
      ? await ensureWorkspacePermission().catch(() => workspaceStatus)
      : await pickWorkspaceRoot().catch(() => workspaceStatus);
    setWorkspaceStatus(next);
  };
  const openPage = (pageId: string) => {
    const url = `${chrome.runtime?.getURL?.("atlas.html") ?? location.pathname}#${new URLSearchParams({ page: pageId })}`;
    window.open(url, "_blank", "noopener");
  };

  const normalizedQuery = globalQuery.trim().toLowerCase();
  const isFirstVisit = projects.length === 0 && conversations.length === 0;
  const filteredPages = useMemo(
    () => normalizedQuery
      ? recentPages.filter(({ page, projectTitle }) => `${page.title} ${projectTitle}`.toLowerCase().includes(normalizedQuery))
      : recentPages,
    [normalizedQuery, recentPages],
  );
  const recentDocs = useMemo(
    () => projects
      .filter(project => project.sections.some(sec => sec.body?.trim()))
      .filter(project => !normalizedQuery || project.title.toLowerCase().includes(normalizedQuery))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 4),
    [normalizedQuery, projects],
  );
  const filteredConversations = useMemo(
    () => normalizedQuery
      ? conversations.filter(item => `${item.title} ${item.platform}`.toLowerCase().includes(normalizedQuery))
      : conversations,
    [conversations, normalizedQuery],
  );
  const hasReviewItems = filteredPages.length > 0 || recentDocs.length > 0;

  return (
    <main className="review-home conversation-library home-minimal">
      <div className="review-home-inner">
        <div className="review-home-content">
          <div className="review-home-content-inner">
            <header className="home-workspace-header">
              <div className="home-workspace-intro">
                <h1>{zh ? "工作台" : "Workspace"}</h1>
              </div>
              {!isFirstVisit ? (
                <label className="home-global-search">
                  <Search size={14} aria-hidden="true" />
                  <span className="sr-only">{zh ? "搜索项目、互动网页或对话" : "Search projects, pages, or chats"}</span>
                  <input
                    type="search"
                    value={globalQuery}
                    onChange={event => setGlobalQuery(event.target.value)}
                    placeholder={zh ? "搜索项目、互动网页或对话标题…" : "Search projects, interactive pages, or chats…"}
                  />
                  {globalQuery ? (
                    <button type="button" className="home-global-search-clear" aria-label={zh ? "清空搜索" : "Clear search"} onClick={() => setGlobalQuery("")}>
                      <X size={13} aria-hidden="true" />
                    </button>
                  ) : null}
                </label>
              ) : null}
              <div className="home-workspace-actions">
                {!onPreviewAction && workspaceStatus.state !== "unsupported" ? (
                  workspaceStatus.state === "unconfigured" ? (
                    <button type="button" className="home-ws-bind" onClick={() => void handleWorkspaceAction()}>
                      <FolderOpen size={13} aria-hidden="true" />
                      <span>{zh ? "绑定默认工作区" : "Bind workspace"}</span>
                    </button>
                  ) : (
                    <div className="home-ws-inline-pill" data-state={workspaceStatus.state} aria-label={zh ? "本地工作区" : "Local workspace"}>
                      {workspaceStatus.state === "ready" ? (
                        <>
                          <i className="home-ws-dot is-ready" aria-hidden="true" />
                          <span className="home-ws-pill-name" title={workspaceStatus.name}>{workspaceStatus.name}</span>
                          <button type="button" className="home-ws-pill-btn" onClick={() => void pickWorkspaceRoot().then(setWorkspaceStatus).catch(() => undefined)}>
                            {zh ? "更换" : "Change"}
                          </button>
                        </>
                      ) : (
                        <>
                          <i className="home-ws-dot is-warn" aria-hidden="true" />
                          <span className="home-ws-pill-name" title={workspaceStatus.name}>{zh ? `${workspaceStatus.name} · 需授权` : `${workspaceStatus.name} · Authorize`}</span>
                          <button type="button" className="home-ws-pill-btn is-secondary" onClick={() => void handleWorkspaceAction()}>
                            {zh ? "重新授权" : "Authorize"}
                          </button>
                        </>
                      )}
                    </div>
                  )
                ) : null}
                <button type="button" className="library-new-project" onClick={() => start([])}>
                  <Plus size={14} aria-hidden="true" />
                  <span>{zh ? "新建项目" : "New project"}</span>
                </button>
              </div>
            </header>

            {isFirstVisit ? (
              <section className="home-onboarding" aria-labelledby="home-onboarding-title">
                <h2 id="home-onboarding-title">{zh ? "三步开始整理你的 AI 知识" : "Organize your AI chats in 3 steps"}</h2>
                <ol className="home-onboarding-steps">
                  <li className={workspaceStatus.state === "ready" ? "is-done" : undefined}>
                    <div className="home-onboarding-step-top">
                      <span className="home-onboarding-num">{workspaceStatus.state === "ready" ? <Check size={12} aria-hidden="true" /> : <FolderOpen size={16} aria-hidden="true" />}</span>
                      <strong>{zh ? "绑定默认本地工作区" : "Bind local workspace"}</strong>
                    </div>
                    <p>{zh ? "选一个本地文件夹，所有项目自动共用，方便本机 Agent 读写。" : "Pick one local folder shared across all projects for your local Agent."}</p>
                    {!onPreviewAction && workspaceStatus.state !== "unsupported" ? (
                      workspaceStatus.state === "ready" ? (
                        <span className="home-onboarding-done-tag">{zh ? `已绑定 · ${workspaceStatus.name}` : `Linked · ${workspaceStatus.name}`}</span>
                      ) : (
                        <button type="button" className="home-onboarding-action" onClick={() => void handleWorkspaceAction()}>
                          <FolderOpen size={13} aria-hidden="true" />
                          <span>{workspaceStatus.state === "needs_permission" ? (zh ? "重新授权" : "Authorize") : (zh ? "选择文件夹" : "Choose folder")}</span>
                        </button>
                      )
                    ) : null}
                  </li>
                  <li>
                    <div className="home-onboarding-step-top">
                      <span className="home-onboarding-num"><MessageSquareText size={16} aria-hidden="true" /></span>
                      <strong>{zh ? "在 AI 网页侧栏关联对话" : "Link chats in the sidebar"}</strong>
                    </div>
                    <p>{zh ? "打开 ChatGPT、Gemini、Claude 或 DeepSeek，在右侧 ClearChat 侧栏一键新建项目并关联多平台对话。" : "Open ChatGPT, Gemini, Claude, or DeepSeek and create or link a project in one click from the sidebar."}</p>
                  </li>
                  <li>
                    <div className="home-onboarding-step-top">
                      <span className="home-onboarding-num"><ArrowUpRight size={16} aria-hidden="true" /></span>
                      <strong>{zh ? "交给本机 Agent 生成产出" : "Generate with your Agent"}</strong>
                    </div>
                    <p>{zh ? "一键复制指令发给 Codex / Claude Code，生成互动网页与 项目进展.md，之后随时回到这里复习。" : "Copy the prompt to Codex or Claude Code to build interactive pages and living docs, then review them here."}</p>
                  </li>
                </ol>
              </section>
            ) : null}

            {reviewProjects.length ? (
              <div className="home-drafts-ribbon" role="region" aria-label={zh ? "待核对的 Agent 草稿" : "Agent drafts ready to review"}>
                <span className="home-drafts-ribbon-label">
                  <Sparkles size={13} aria-hidden="true" />
                  {zh ? `待核对草稿 (${reviewProjects.length})` : `Drafts ready (${reviewProjects.length})`}
                </span>
                <div className="home-action-chips">
                  {reviewProjects.map(project => (
                    <button type="button" key={project.id} onClick={() => onSession(project.id)}>
                      <span>{project.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="home-single-col">
              {hasReviewItems ? (
                <section className="home-section home-recent-pages" aria-label={zh ? "继续复习" : "Continue reviewing"}>
                  <header className="home-list-header">
                    <div className="home-project-list-title">
                      <h2>{zh ? "继续复习" : "Continue reviewing"}</h2>
                      <span className="home-list-count">{filteredPages.length + recentDocs.length}</span>
                    </div>
                  </header>
                  <div className="home-pages-grid">
                    {filteredPages.map(({ page, projectTitle }) => (
                      <button
                        key={page.id}
                        type="button"
                        className="home-page-card"
                        onClick={() => openPage(page.id)}
                        title={`${page.title}.html`}
                      >
                        <div className="home-page-card-top">
                          <span className="home-page-badge" aria-hidden="true">
                            <Globe size={11} />
                            HTML
                          </span>
                          <ExternalLink size={12} className="home-page-open-icon" aria-hidden="true" />
                        </div>
                        <strong className="home-page-card-title">{page.title}</strong>
                        <div className="home-page-card-meta">
                          <span>{projectTitle}</span>
                          <small>{relativeDay(page.updatedAt, zh)}</small>
                        </div>
                      </button>
                    ))}
                    {recentDocs.map(docProject => (
                      <button
                        key={`doc-${docProject.id}`}
                        type="button"
                        className="home-page-card is-doc"
                        onClick={() => onSession(docProject.id)}
                        title={docProject.title}
                      >
                        <div className="home-page-card-top">
                          <span className="home-page-badge is-doc" aria-hidden="true">
                            <FileText size={11} />
                            MD
                          </span>
                          <ExternalLink size={12} className="home-page-open-icon" aria-hidden="true" />
                        </div>
                        <strong className="home-page-card-title">{docProject.title}</strong>
                        <div className="home-page-card-meta">
                          <span>{zh ? "项目进展.md" : "Progress doc"}</span>
                          <small>{relativeDay(docProject.updatedAt, zh)}</small>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {projects.length > 0 ? (
                <HomeRecentProjects
                  sessions={saved}
                  zh={zh}
                  draftIds={readyIds}
                  pageCounts={pageCounts}
                  unsyncedCounts={unsyncedCounts}
                  searchQuery={globalQuery}
                  onOpen={onSession}
                  onCreate={() => start([])}
                />
              ) : null}

              <section ref={sources} className="home-section home-materials" aria-label={zh ? "对话材料" : "Conversation sources"}>
                <header className="home-list-header">
                  <div className="home-project-list-title">
                    <h2>{zh ? "对话库" : "Conversation library"}</h2>
                    <span className="home-list-count">{filteredConversations.length}</span>
                  </div>
                </header>
                <div className="home-materials-surface">
                    {exportHint && !selectedIds.size ? (
                      <p role="status" className="library-export-hint">
                        {conversations.length
                          ? (zh ? "先勾选要导出的对话。选好后即可导出给 Agent。" : "Select the conversations you want to export for an agent.")
                          : (zh ? "先同步或导入对话，再选中要导出的材料。" : "Sync or import conversations, then select what to export.")}
                      </p>
                    ) : null}
                    <WorkbenchSyncPanel
                      compact
                      conversations={filteredConversations}
                      sessions={saved}
                      importJob={importJob}
                      importSource={importSource}
                      selectedIds={selectedIds}
                      onSelectedIds={onSelectedIds}
                      onPrioritize={onPrioritize}
                      onScan={onScan}
                      onHydrate={onHydrate}
                      onZip={onZip}
                      onPause={onPause}
                      onResume={onResumeImport}
                      onConnect={onConnect}
                      onOpen={onReadConversation}
                      onOpenProject={onSession}
                      onUseSources={start}
                      onExportAgent={exportSelected}
                      onPreviewAction={onPreviewAction}
                      onLinkProject={onPreviewAction ? undefined : async (id, ids) => {
                        await linkConversationsToProject(id, ids);
                        await onProjectsChanged();
                      }}
                    />
                </div>
              </section>

              {olderReading.length ? (
                <section className="home-section home-continue">
                  <header className="home-list-header">
                    <div className="home-project-list-title">
                      <h2>{zh ? "已保存的阅读" : "Saved reading"}</h2>
                      <span className="home-list-count">{olderReading.length}</span>
                    </div>
                  </header>
                  <div className="home-list">
                    {olderReading.map(group => (
                      <button key={group.id} type="button" className="home-list-row" onClick={() => onSession(group.latest.id)}>
                        {group.latest.title}
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          </div>
        </div>

        {projectSources ? (
          <WorkbenchDialog title={zh ? "新建项目" : "New project"} closeLabel={zh ? "关闭" : "Close"} className="workbench-form-dialog new-project-dialog" initialFocus={projectName} onClose={() => { if (!busy) setProjectSources(undefined); }}>
            <form className="workbench-dialog-form" onSubmit={event => { event.preventDefault(); void create(); }}>
              <div className="workbench-form-body">
                <label className="workbench-form-field">
                  <span>{zh ? "项目名称" : "Project name"}</span>
                  <input ref={projectName} value={name} placeholder={zh ? "输入项目名称" : "Enter a project name"} onChange={event => setName(event.target.value)} required disabled={busy} />
                </label>
                {projectSources.length ? <p className="workbench-form-help">{zh ? `创建后将加入 ${projectSources.length} 条对话` : `Adds ${projectSources.length} conversations to the new project`}</p> : null}
                {error ? <p className="workbench-form-error" role="alert">{error}</p> : null}
              </div>
              <footer className="workbench-form-footer">
                <button type="button" disabled={busy} onClick={() => setProjectSources(undefined)}>{zh ? "取消" : "Cancel"}</button>
                <button type="submit" className="primary" disabled={!name.trim() || busy}>{busy ? (zh ? "正在创建…" : "Creating…") : (zh ? "创建项目" : "Create project")}</button>
              </footer>
            </form>
          </WorkbenchDialog>
        ) : null}

        {exportSelection ? (
          <AgentExportDialog conversations={conversations} selectedIds={exportSelection} projects={projects} zh={zh} onProjectsChanged={onProjectsChanged}
            onOpenProject={id => { setExportSelection(undefined); onSession(id); }} onClose={() => setExportSelection(undefined)} />
        ) : null}
      </div>
    </main>
  );
}
