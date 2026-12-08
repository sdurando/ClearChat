import { AlertTriangle, ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, ExternalLink, Quote, Shield, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { downloadFile } from "../../export/download-file";
import { imageLinks, originalImageReference, rasterDataUrl, viewableImageUrl } from "../../shared/conversation-images";
import type { FocusEvidence, FocusSession } from "../../shared/focus-session";
import { buildWorkspacePagePrompt, WORKSPACE_HTML_LIMIT } from "../../shared/local-workspace";
import { projectIdentity } from "../../shared/project-continuation";
import { compileProjectPageHtml } from "../../shared/project-page-compiler";
import type { ProjectPage } from "../../shared/project-pages";
import type { ConversationMessage } from "../../shared/types";
import { listFocusSessions } from "../../storage/focus-sessions";
import { ensureWorkspacePermission, getWorkspaceRootStatus, pickWorkspaceRoot, syncProjectWorkspace } from "../../storage/local-workspace";
import { getProjectPage } from "../../storage/project-pages";
import { readSessionSource } from "../../storage/source-versions";
import { savedFocusProjects } from "../focus-versions";
import { groupProjectPageVersions, useProjectPages } from "../hooks/useProjectPages";
import { usePreferences } from "../preferences";
import { ReaderMarkdown } from "./ReaderConversation";
import "../project-page-viewer.css";

interface CitationContextState {
  ref: FocusEvidence;
  messages: ConversationMessage[];
  matchIndex: number;
  activeIndex: number;
  windowStart: number;
  windowEnd: number;
  loading: boolean;
}

function safeFilename(title: string, redacted = false): string {
  const stem = title.trim().replace(/[\\/:*?"<>|\r\n]+/gu, "-").replace(/\s+/gu, "-").slice(0, 64) || "specleaf-page";
  return `${stem}${redacted ? "-clean" : ""}.html`;
}

function displayPageTitle(pageTitle: string, projectTitle?: string): string {
  const cleanPage = pageTitle.trim();
  const cleanProject = projectTitle?.trim();
  if (!cleanProject || cleanPage.length <= cleanProject.length) return cleanPage;
  if (!cleanPage.startsWith(cleanProject)) return cleanPage;
  const rest = cleanPage.slice(cleanProject.length).replace(/^\s*[·\-–—/:|]\s*/u, "").trim();
  return rest || cleanPage;
}

function roleLabel(role: ConversationMessage["role"], zh: boolean): string {
  if (role === "user") return zh ? "你" : "You";
  if (role === "assistant") return "AI";
  return zh ? "系统" : "System";
}

type OfflinePageImages = { images?: Record<string, string>; sourceImages?: Record<string, (string | null)[]> };

function citationImageContent(item: ConversationMessage, offline?: OfflinePageImages, alias?: string): string {
  const byReference = new Map((item.imageSources ?? []).map(source => [originalImageReference(source.reference), source.assetId]));
  const embedded = alias ? offline?.sourceImages?.[alias] : undefined;
  const links = imageLinks(item.content);
  let content = item.content;
  for (let index = links.length - 1; index >= 0; index--) {
    const { source, start, end } = links[index];
    const name = Array.isArray(embedded) ? embedded[index] : null;
    const local = typeof name === "string" ? offline?.images?.[name] : undefined;
    const id = byReference.get(originalImageReference(source));
    const target = typeof local === "string" && rasterDataUrl(local) ? local
      : id && !viewableImageUrl(source) ? `atlas-image:${id}` : source;
    if (target !== source) content = content.slice(0, start) + target + content.slice(end);
  }
  return content;
}

export function ProjectPageViewer({
  pageId,
  onSelectPage,
  onOpenProject,
  onOpenConversation,
}: {
  pageId: string;
  onSelectPage: (nextId: string) => void;
  onOpenProject: (sessionId: string) => void;
  onOpenConversation?: (conversationId: string, messageId?: string) => void;
}) {
  const { locale, theme } = usePreferences();
  const initialThemeRef = useRef(theme);
  const zh = locale === "zh-CN";
  const t = (cn: string, en: string) => (zh ? cn : en);

  const [initialPage, setInitialPage] = useState<ProjectPage | null | undefined>(undefined);
  const [project, setProject] = useState<FocusSession>();
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [runtimeError, setRuntimeError] = useState("");
  const [citation, setCitation] = useState<CitationContextState | null>(null);
  const citationRequestRef = useRef(0);
  const activeMessageRef = useRef<HTMLElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [frameLoaded, setFrameLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    citationRequestRef.current += 1;
    setCitation(null);
    setRuntimeError("");
    void getProjectPage(pageId).then(async loaded => {
      if (!live) return;
      setInitialPage(loaded ?? null);
      if (!loaded) return;
      const sessions = await listFocusSessions();
      if (!live) return;
      const match = savedFocusProjects(sessions).find(item => projectIdentity(item) === loaded.projectId);
      setProject(match);
    }).catch(() => {
      if (live) setInitialPage(null);
    });
    return () => { live = false; };
  }, [pageId]);

  const projectId = initialPage?.projectId;
  const { pages } = useProjectPages(Boolean(projectId), projectId);
  const page = useMemo(
    () => pages.find(item => item.id === pageId) ?? initialPage ?? undefined,
    [pages, pageId, initialPage],
  );
  const versionGroup = useMemo(
    () => groupProjectPageVersions(pages).find(group => group.versions.some(item => item.id === pageId)),
    [pages, pageId],
  );
  const offlineImages = useMemo<OfflinePageImages | undefined>(() => {
    const island = page?.html.match(/<script id="product-data" type="application\/json">([\s\S]*?)<\/script>/u)?.[1];
    if (!island) return undefined;
    try { return JSON.parse(island) as OfflinePageImages; } catch { return undefined; }
  }, [page?.html]);

  const openCitationAt = useCallback((targetIndex: number) => {
    if (!page || targetIndex < 0 || targetIndex >= page.evidence.length) return;
    const ref = page.evidence[targetIndex];
    const requestId = ++citationRequestRef.current;
    setCitation({
      ref,
      messages: [],
      matchIndex: -1,
      activeIndex: -1,
      windowStart: 0,
      windowEnd: -1,
      loading: true,
    });
    const sessionBasis: FocusSession = {
      ...(project ?? ({ id: page.projectId, evidence: page.evidence } as FocusSession)),
      evidence: page.evidence,
    };
    void readSessionSource(sessionBasis, ref.conversationId, ref.messageId, ref.sourceVersionId)
      .then(messages => {
        if (citationRequestRef.current !== requestId) return;
        const ordered = [...messages].sort((a, b) => a.messageIndex - b.messageIndex);
        const matchIndex = ordered.findIndex(item => item.id === ref.messageId || item.platformMessageId === ref.messageId);
        const windowStart = matchIndex >= 0 ? Math.max(0, matchIndex - 1) : 0;
        const windowEnd = matchIndex >= 0 ? Math.min(ordered.length - 1, matchIndex + 1) : -1;
        setCitation({
          ref,
          messages: ordered,
          matchIndex,
          activeIndex: matchIndex,
          windowStart,
          windowEnd,
          loading: false,
        });
      })
      .catch(() => {
        if (citationRequestRef.current !== requestId) return;
        setCitation(current => (current && current.ref.id === ref.id ? { ...current, loading: false } : current));
      });
  }, [page, project]);

  const activeCitationId = citation?.ref.id;
  const citationLoading = citation?.loading ?? false;
  function moveCitationContext(offset: number) {
    setCitation(current => {
      if (!current || current.activeIndex < 0) return current;
      const index = current.activeIndex + offset;
      if (index < 0 || index >= current.messages.length) return current;
      return { ...current, activeIndex: index, windowStart: Math.min(current.windowStart, index), windowEnd: Math.max(current.windowEnd, index) };
    });
  }

  const citationMatchIndex = citation?.activeIndex ?? -1;
  useEffect(() => {
    if (!activeCitationId || citationLoading || citationMatchIndex < 0) return;
    activeMessageRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [activeCitationId, citationLoading, citationMatchIndex]);

  const sandboxHtml = useMemo(() => {
    if (!page) return "";
    if (!page.spec) return page.html;
    const citations = Object.fromEntries(page.evidence.map(ref => [
      ref.id,
      { title: ref.title, excerpt: ref.excerpt, conversationId: ref.conversationId, messageId: ref.messageId },
    ]));
    return compileProjectPageHtml(page.spec, {
      citations,
      mode: "sandbox",
      zh,
      theme: initialThemeRef.current,
    });
  }, [page, zh]);

  useEffect(() => {
    if (!frameLoaded || !sandboxHtml || !iframeRef.current?.contentWindow) return;
    if (sandboxHtml.length > WORKSPACE_HTML_LIMIT) {
      setRuntimeError(zh ? "页面体积超过预览上限，可点击右上角直接下载离线 HTML 打开。" : "Page exceeds preview size limit. Download the offline HTML file to view it.");
      return;
    }
    iframeRef.current.contentWindow.postMessage({ type: "specleaf-page-preview", document: sandboxHtml }, "*");
  }, [frameLoaded, sandboxHtml, zh]);

  useEffect(() => {
    if (!frameLoaded || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage({ type: "specleaf-theme", theme }, "*");
  }, [frameLoaded, theme]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow || !event.data) return;
      if (event.data.type === "specleaf-page-error" && typeof event.data.message === "string") {
        setRuntimeError(event.data.message);
        return;
      }
      if (event.data.type === "specleaf-external-link" && typeof event.data.url === "string") {
        let url: URL;
        try { url = new URL(event.data.url); } catch { return; }
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
        if (typeof globalThis.chrome?.tabs?.create === "function") void chrome.tabs.create({ url: url.href }).catch(() => undefined);
        else window.open(url.href, "_blank", "noopener,noreferrer");
        return;
      }
      if (event.data.type === "specleaf-cite" && typeof event.data.alias === "string" && page) {
        const idx = page.evidence.findIndex(item => item.id === event.data.alias);
        if (idx >= 0) openCitationAt(idx);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [page, openCitationAt]);

  useEffect(() => {
    if (!citation) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCitation(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [citation]);

  useEffect(() => {
    if (page?.title) document.title = `${page.title} — ClearChat`;
  }, [page?.title]);

  const copyEditPrompt = async (instruction?: string) => {
    if (!page || !project || copying) return;
    setCopying(true);
    setNotice(null);
    try {
      const targetProjectId = projectIdentity(project);
      let status = await getWorkspaceRootStatus(targetProjectId);
      if (status.state === "unconfigured") status = await pickWorkspaceRoot(targetProjectId);
      else if (status.state === "needs_permission") status = await ensureWorkspacePermission(targetProjectId);
      if (status.state !== "ready") {
        setNotice({ kind: "error", text: t("请先授权本地工作目录后再复制微调指令。", "Authorize the local workspace folder to copy edit prompts.") });
        return;
      }
      const synced = await syncProjectWorkspace(project, { zh });
      const prompt = buildWorkspacePagePrompt({
        projectTitle: project.title,
        folderRelativePath: synced.folderRelativePath,
        existingFilename: page.filename,
        instruction,
        zh,
      });
      await navigator.clipboard.writeText(prompt);
      setNotice({ kind: "info", text: t("已同步并复制微调指令，去你的 Agent 粘贴修改，完成后点「同步」刷新。", "Synced & copied edit prompt. Paste into your agent, then click Sync.") });
    } catch {
      setNotice({ kind: "error", text: t("无法复制微调指令，请重试。", "Could not copy the edit prompt.") });
    } finally {
      setCopying(false);
    }
  };

  const downloadHtml = (redacted = false) => {
    if (!page) return;
    const html = redacted && page.spec
      ? compileProjectPageHtml(page.spec, { citations: {}, mode: "export", includeExcerpts: false, zh, theme })
      : page.html;
    downloadFile(html, page.filename && !redacted ? page.filename : safeFilename(page.title, redacted), "text/html;charset=utf-8");
    setNotice({
      kind: "info",
      text: redacted
        ? t("已导出脱敏单文件 HTML（不含原话摘录），可直接分享。", "Exported clean HTML without excerpts.")
        : t("已下载离线单文件 HTML，双击即可在任意浏览器打开。", "Downloaded standalone offline HTML."),
    });
  };

  if (initialPage === undefined) {
    return <main className="page-viewer-empty" role="status">{t("正在加载互动网页…", "Loading interactive page…")}</main>;
  }
  if (!page) {
    return (
      <main className="page-viewer-empty">
        <p>{t("未找到该互动网页，可能已被删除。", "This interactive page was not found or has been deleted.")}</p>
        {project ? (
          <button type="button" className="page-viewer-btn" onClick={() => onOpenProject(project.id)}>
            <ArrowLeft size={14} aria-hidden="true" />{t("返回项目", "Back to project")}
          </button>
        ) : null}
      </main>
    );
  }

  return (
    <div className="page-viewer-shell">
      <header className="page-viewer-bar">
        <div className="page-viewer-bar-left">
          {project ? (
            <>
              <button type="button" className="page-viewer-btn is-ghost is-back" onClick={() => onOpenProject(project.id)}>
                <ArrowLeft size={14} aria-hidden="true" />
                <span>{project.title}</span>
              </button>
              <span className="page-viewer-sep" aria-hidden="true">/</span>
            </>
          ) : null}
          <div className="page-viewer-title-wrap">
            <h1 title={page.filename && page.filename !== page.title ? `${page.title} (${page.filename})` : page.title}>
              {displayPageTitle(page.title, project?.title)}
            </h1>
          </div>
          {versionGroup && versionGroup.versions.length > 1 ? (
            <select
              className="page-viewer-version-select"
              aria-label={t("切换网页版本", "Select page version")}
              value={page.id}
              onChange={event => onSelectPage(event.target.value)}
            >
              {versionGroup.versions.map(item => (
                <option key={item.id} value={item.id}>v{item.version}</option>
              ))}
            </select>
          ) : null}
        </div>
        <div className="page-viewer-bar-right">
          {page.evidence.length > 0 ? (
            <button
              type="button"
              className={`page-viewer-btn${citation ? " is-accent" : ""}`}
              aria-pressed={Boolean(citation)}
              onClick={() => {
                if (citation) setCitation(null);
                else openCitationAt(0);
              }}
            >
              <Quote size={13} aria-hidden="true" />
              <span>{t("原文依据", "Sources")}</span>
            </button>
          ) : null}
          <button type="button" className="page-viewer-btn is-primary" onClick={() => downloadHtml(false)}>
            <Download size={13} aria-hidden="true" />
            <span>{t("下载 .html", "Download .html")}</span>
          </button>
          {page.spec ? (
            <button
              type="button"
              className="page-viewer-btn"
              title={t("导出脱敏版本（隐藏原对话引用和摘录）", "Export clean HTML without source excerpts")}
              onClick={() => downloadHtml(true)}
            >
              <Shield size={13} aria-hidden="true" />
              <span>{t("脱敏导出", "Clean export")}</span>
            </button>
          ) : null}
        </div>
      </header>

      {runtimeError ? (
        <div className="page-viewer-banner is-error" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{t(`页面脚本运行异常：${runtimeError}`, `Script error: ${runtimeError}`)}</span>
          {project ? (
            <button
              type="button"
              className="page-viewer-btn"
              disabled={copying}
              onClick={() => void copyEditPrompt(t(`修复该页面中的运行时脚本错误：${runtimeError}`, `Fix this runtime script error in the page: ${runtimeError}`))}
            >
              {t("复制修复指令", "Copy fix prompt")}
            </button>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div className={`page-viewer-banner${notice.kind === "error" ? " is-error" : ""}`} role={notice.kind === "error" ? "alert" : "status"}>
          <span>{notice.text}</span>
          <button type="button" className="page-viewer-btn is-ghost" onClick={() => setNotice(null)} aria-label={t("关闭提示", "Dismiss")}>
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="page-viewer-body">
        <iframe
          ref={iframeRef}
          className="page-viewer-frame"
          title={page.title}
          src={typeof chrome !== "undefined" && chrome.runtime?.getURL ? chrome.runtime.getURL("reader-preview.html") : "reader-preview.html"}
          onLoad={() => setFrameLoaded(true)}
        />
        {citation ? (
          <aside className="page-viewer-citation-panel" aria-label={t("原对话依据", "Source citation")}>
            <header>
              <div className="page-viewer-citation-head">
                <Quote size={14} aria-hidden="true" />
                <div className="page-viewer-citation-title">
                  <strong title={citation.ref.title}>{citation.ref.title}</strong>
                  <small>{citation.ref.id}</small>
                </div>
              </div>
              <div className="page-viewer-citation-nav">
                {citation.activeIndex >= 0 && citation.messages.length > 1 ? (
                  <>
                    <button
                      type="button"
                      className="page-viewer-btn is-ghost is-icon"
                      disabled={citation.activeIndex <= 0}
                      aria-label={t("上一条消息", "Previous message")}
                      title={t("上一条消息", "Previous message")}
                      onClick={() => moveCitationContext(-1)}
                    >
                      <ChevronLeft size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="page-viewer-btn is-ghost is-icon"
                      disabled={citation.activeIndex >= citation.messages.length - 1}
                      aria-label={t("下一条消息", "Next message")}
                      title={t("下一条消息", "Next message")}
                      onClick={() => moveCitationContext(1)}
                    >
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  </>
                ) : null}
                <button type="button" className="page-viewer-btn is-ghost is-icon" onClick={() => {
                  citationRequestRef.current += 1;
                  setCitation(null);
                }} aria-label={t("关闭原文", "Close source")}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="page-viewer-citation-content">
              {citation.matchIndex >= 0 && citation.messages.length > 0 ? (
                <div className="page-viewer-context-thread">
                  {citation.windowStart > 0 ? (
                    <button
                      type="button"
                      className="page-viewer-context-more"
                      onClick={() => setCitation(current => current ? { ...current, windowStart: Math.max(0, current.windowStart - 2) } : current)}
                    >
                      <ChevronUp size={13} aria-hidden="true" />
                      <span>
                        {zh
                          ? `展开前文（还有 ${citation.windowStart} 条）`
                          : `Show earlier (${citation.windowStart} more)`}
                      </span>
                    </button>
                  ) : null}
                  {citation.messages.slice(citation.windowStart, citation.windowEnd + 1).map((item, offset) => {
                    const realIndex = citation.windowStart + offset;
                    const isMatch = realIndex === citation.matchIndex;
                    const isActive = realIndex === citation.activeIndex;
                    const alias = isMatch ? citation.ref.id : page.evidence.find(ref =>
                      ref.conversationId === citation.ref.conversationId &&
                      (ref.messageId === item.id || ref.messageId === item.platformMessageId))?.id;
                    return (
                      <article
                        key={item.id}
                        ref={isActive ? activeMessageRef : undefined}
                        className={`page-viewer-context-msg is-${item.role}${isActive ? " is-hit" : ""}`}
                        aria-current={isActive ? "location" : undefined}
                      >
                        <div className="page-viewer-context-msg-meta">
                          <span className="page-viewer-context-role">{roleLabel(item.role, zh)}</span>
                          {isMatch ? (
                            <span className="page-viewer-context-hit-badge">
                              {zh ? `命中依据 · ${citation.ref.id}` : `Cited · ${citation.ref.id}`}
                            </span>
                          ) : (
                            <small>{realIndex < citation.matchIndex ? (zh ? "上文" : "Before") : (zh ? "下文" : "After")}</small>
                          )}
                        </div>
                        <div className="page-viewer-context-msg-body conversation-answer-markdown reader-guide-prose">
                          <ReaderMarkdown zh={zh} content={citationImageContent(item, offlineImages, alias)} />
                        </div>
                      </article>
                    );
                  })}
                  {citation.windowEnd < citation.messages.length - 1 ? (
                    <button
                      type="button"
                      className="page-viewer-context-more"
                      onClick={() => setCitation(current => current ? { ...current, windowEnd: Math.min(current.messages.length - 1, current.windowEnd + 2) } : current)}
                    >
                      <ChevronDown size={13} aria-hidden="true" />
                      <span>
                        {zh
                          ? `展开后文（还有 ${citation.messages.length - 1 - citation.windowEnd} 条）`
                          : `Show later (${citation.messages.length - 1 - citation.windowEnd} more)`}
                      </span>
                    </button>
                  ) : null}
                </div>
              ) : (
                <article className="page-viewer-context-msg is-hit">
                  <div className="page-viewer-context-msg-meta">
                    <span className="page-viewer-context-hit-badge">
                      {zh ? `引用摘录 · ${citation.ref.id}` : `Excerpt · ${citation.ref.id}`}
                    </span>
                    {citation.loading ? <small>{zh ? "加载上下文…" : "Loading context…"}</small> : null}
                  </div>
                  <div className="page-viewer-context-msg-body conversation-answer-markdown reader-guide-prose">
                    <ReaderMarkdown zh={zh} content={citation.ref.excerpt} />
                  </div>
                </article>
              )}
            </div>
            {onOpenConversation || page.evidence.length > 1 ? (
              <footer>
                {page.evidence.length > 1 ? (
                  <details className="page-viewer-source-directory">
                    <summary>{t("来源目录", "Source directory")}</summary>
                    <select aria-label={t("选择依据", "Choose a source")} value={citation.ref.id} onChange={event => {
                      openCitationAt(page.evidence.findIndex(ref => ref.id === event.currentTarget.value));
                    }}>
                      {page.evidence.map(ref => <option key={ref.id} value={ref.id}>{ref.title} · {ref.id}</option>)}
                    </select>
                  </details>
                ) : null}
                {onOpenConversation ? <button
                  type="button"
                  className="page-viewer-btn is-full"
                  onClick={() => onOpenConversation(citation.ref.conversationId, citation.messages[citation.activeIndex]?.id ?? citation.ref.messageId)}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  <span>{t("在原文阅读器中打开完整对话", "Open full conversation in reader")}</span>
                </button> : null}
              </footer>
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
