import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compass, Download, FolderKanban, Github, GraduationCap, Languages, Moon, Settings, Sun, X } from "lucide-react";
import { MapSidebar } from "../canvas/components/MapSidebar";
import { MarkdownEvidenceDrawer } from "../canvas/components/MarkdownEvidenceDrawer";
import { PanelBoundary } from "../canvas/components/PanelBoundary";
import { ProjectMarkdownDocument } from "../canvas/components/ProjectMarkdownDocument";
import { ProjectNavigationLayout, ProjectNavigationOpen, useProjectNavigationLayout } from "../canvas/components/ProjectNavigationLayout";
import { ProjectSourceList } from "../canvas/components/ProjectSourceList";
import { ReaderBackButton } from "../canvas/components/ReaderBackButton";
import { ReaderConversation } from "../canvas/components/ReaderConversation";
import { ReviewHome } from "../canvas/components/ReviewHome";
import { projectDocumentBlocks } from "../canvas/project-document-markdown";
import { ProjectExampleContext } from "../canvas/project-example-context";
import { ProjectReadingCacheContext } from "../canvas/project-reading-cache";
import { wikiDocument } from "../canvas/wiki-document";
import { WorkspaceEvidenceContext, type WorkspaceEvidenceOptions } from "../canvas/workspace-evidence-context";
import { PreferencesProvider, usePreferences, type Locale, type Theme } from "../canvas/preferences";
import { BrandMark } from "../shared/BrandMark";
import { OVERVIEW_CANVAS_ID } from "../shared/constants";
import type { FocusEvidence, FocusSession } from "../shared/focus-session";
import { createProjectReadingCache } from "../shared/project-reading-cache";
import { demoProject, type DemoLocale } from "./project";
import { showcaseBundle, type ShowcaseContext, type ShowcaseKind } from "./showcase-data";

const SettingsPanel = lazy(() => import("../canvas/components/SettingsPanel").then(module => ({ default: module.SettingsPanel })));
const repository = "https://github.com/sdurando/ClearChat";
const installUrl = repository + "/releases";

type GalleryMode = "workbench" | ShowcaseKind;

function readPreference(key: string) {
  try { return window.localStorage.getItem("chatatlas-demo-" + key); } catch { return null; }
}
function savePreference(key: string, value: string) {
  try { window.localStorage.setItem("chatatlas-demo-" + key, value); } catch { /* React state retains this visit's choice. */ }
}
function initialLocale(): DemoLocale {
  const requested = new URLSearchParams(location.search).get("lang");
  if (requested === "zh" || requested === "en") return requested;
  const preferred = readPreference("lang");
  return preferred === "zh" || preferred === "en" ? preferred : "zh";
}

function scrollDocumentHeading(root: HTMLElement | null, headingTitle: string, headingIndex: number) {
  const headings = Array.from(root?.querySelectorAll<HTMLElement>(".project-markdown-prose .reader-guide-prose > :is(h1,h2,h3,h4,h5,h6)") ?? []);
  const byTitle = headings.find(item => item.textContent?.trim() === headingTitle.trim());
  (byTitle ?? headings[headingIndex])?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function renderFormattedText(text: string) {
  return text.split("\n").map((line, lineIndex) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/gu);
    return <p key={lineIndex}>{parts.map((part, partIndex) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return <strong key={partIndex}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return <code key={partIndex}>{part.slice(1, -1)}</code>;
      }
      return part;
    })}</p>;
  });
}

export function DemoApp() {
  const locale = initialLocale();
  const cache = useRef<ReturnType<typeof createProjectReadingCache>>();
  if (!cache.current) cache.current = createProjectReadingCache();
  return <PanelBoundary zh={locale === "zh"}>
    <ProjectReadingCacheContext.Provider value={cache.current}>
      <PreferencesProvider initialLocale={locale === "zh" ? "zh-CN" : "en"} initialTheme={readPreference("theme") === "dark" ? "dark" : "light"}
        onLocaleChange={saveLocale} onThemeChange={saveTheme}><DemoWorkspace /></PreferencesProvider>
    </ProjectReadingCacheContext.Provider>
  </PanelBoundary>;
}

function saveLocale(locale: Locale) {
  const value = locale === "zh-CN" ? "zh" : "en", url = new URL(location.href);
  url.searchParams.set("lang", value);
  history.replaceState(history.state, "", url);
  savePreference("lang", value);
}

function saveTheme(theme: Theme) { savePreference("theme", theme); }

function DemoWorkspace() {
  const { locale: uiLocale, setLocale, theme, setTheme } = usePreferences();
  const locale = uiLocale === "zh-CN" ? "zh" : "en";
  const [routeHash, setRoute] = useState(() => location.hash.slice(1));
  const [source, setSource] = useState<{ reference: FocusEvidence; options: WorkspaceEvidenceOptions }>();
  const [fullSource, setFullSource] = useState(false);
  const [openConversationId, setOpenConversationId] = useState<string>();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [settings, setSettings] = useState<"ai" | "data">();
  const [needsExtension, setNeedsExtension] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set<string>());
  const [showcaseCite, setShowcaseCite] = useState<{ alias: string; context: ShowcaseContext }>();
  const navigationLayout = useProjectNavigationLayout();
  const readingBody = useRef<HTMLElement>(null);
  const readingBase = useRef<HTMLDivElement>(null);
  const showcaseFrame = useRef<HTMLIFrameElement>(null);
  const zh = locale === "zh", tr = (cn: string, en: string) => zh ? cn : en;
  const { knowledge } = useMemo(() => demoProject(locale), [locale]);
  const session = knowledge.session;
  const defaultRoute = "/overview";
  const route = ["/search", "/workbench/history"].includes(routeHash) ? "/workbench"
    : ["/showcase/product", "/showcase/study", "/overview", "/workbench"].includes(routeHash)
      ? routeHash : routeHash === "/ledger" || session.sections.some(section => "/wiki/" + section.id === routeHash)
        ? "/overview" : defaultRoute;
  const activeMode: GalleryMode = route === "/showcase/product" ? "product"
    : route === "/showcase/study" ? "study" : "workbench";
  const activeShowcase = useMemo(
    () => (activeMode === "workbench" ? undefined : showcaseBundle(activeMode, locale)),
    [activeMode, locale],
  );
  const documentHeadings = useMemo(() => {
    let offset = 0;
    const all = projectDocumentBlocks(session).flatMap(({ body }) => {
      const local = wikiDocument(body).headings;
      const result = local.map(heading => ({ ...heading, headingIndex: heading.headingIndex + offset }));
      offset += local.length;
      return result;
    });
    const main = all.filter(heading => heading.depth <= 2);
    return main.length >= 2 ? main : all;
  }, [session]);
  const canvases = useMemo(() => [
    { id: OVERVIEW_CANVAS_ID, name: "Workbench", type: "overview" as const, createdAt: session.createdAt, updatedAt: session.updatedAt },
    { id: session.canvasId ?? session.id, name: session.title, type: "topic" as const, createdAt: session.createdAt, updatedAt: session.updatedAt },
  ], [session]);
  const readers = useMemo(() => ({
    message: (reference: FocusEvidence) => knowledge.messages.find(message => message.id === reference.messageId && message.conversationId === reference.conversationId),
    knowledge: () => knowledge,
  }), [knowledge]);
  const readDemoSource = useCallback(
    async (_session: FocusSession, conversationId: string) =>
      knowledge.messages.filter(message => message.conversationId === conversationId),
    [knowledge.messages],
  );
  const isHome = route === "/workbench";
  const openConversation = openConversationId ? knowledge.conversations.find(chat => chat.id === openConversationId) : undefined;
  const original = openConversation ?? (fullSource && source ? knowledge.conversations.find(chat => chat.id === source.reference.conversationId) : undefined);
  const open = (reference: FocusEvidence, options: WorkspaceEvidenceOptions = {}) => {
    setNavigationOpen(false);
    setOpenConversationId(undefined);
    setFullSource(Boolean(options.reader));
    setSource({ reference, options });
  };
  const close = () => {
    setFullSource(false);
    setOpenConversationId(undefined);
    setSource(undefined);
  };
  const navigate = (next: string) => {
    close();
    setShowcaseCite(undefined);
    setNavigationOpen(false);
    setNeedsExtension(false);
    readingBody.current?.scrollTo({ top: 0 });
    setRoute(next);
    if (location.hash.slice(1) !== next) history.pushState(null, "", "#" + next);
  };
  const readOverview = () => navigate("/overview");
  const readHome = () => navigate("/workbench");
  const openGallery = (mode: GalleryMode) => {
    if (mode === "product") navigate("/showcase/product");
    else if (mode === "study") navigate("/showcase/study");
    else navigate("/overview");
  };
  const requireExtension = () => setNeedsExtension(true);
  const readConversation = (id: string, message?: (typeof knowledge.messages)[number]) => {
    const references = session.evidence.filter(ref => ref.conversationId === id);
    const reference = references.find(ref => ref.messageId === message?.id) ?? references[0];
    navigate("/overview");
    if (reference) {
      open(reference, { references, reader: true });
    } else {
      setOpenConversationId(id);
    }
  };
  const syncShowcaseTheme = useCallback(() => {
    showcaseFrame.current?.contentWindow?.postMessage({ type: "specleaf-theme", theme }, window.location.origin);
  }, [theme]);
  useEffect(() => {
    if (routeHash && routeHash !== route && location.hash.slice(1) === routeHash) {
      history.replaceState(history.state, "", "#" + route);
      setRoute(route);
    }
  }, [routeHash, route]);
  useEffect(() => {
    const onHash = () => {
      const next = location.hash.slice(1);
      setRoute(next);
      setSource(undefined);
      setOpenConversationId(undefined);
      setShowcaseCite(undefined);
      setFullSource(false);
      setSettings(undefined);
      setNeedsExtension(false);
      setNavigationOpen(false);
    };
    window.addEventListener("hashchange", onHash);
    return () => { window.removeEventListener("hashchange", onHash); };
  }, []);
  useEffect(() => {
    document.title = zh ? "ClearChat · 在线交互体验馆" : "ClearChat · Interactive Live Showcase";
  }, [zh]);
  useEffect(() => {
    if (activeMode !== "workbench") syncShowcaseTheme();
  }, [activeMode, locale, syncShowcaseTheme]);
  useEffect(() => {
    if (!activeShowcase) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== showcaseFrame.current?.contentWindow) return;
      if (event.data?.type !== "specleaf-cite" || typeof event.data.alias !== "string") return;
      const context = activeShowcase.contexts[event.data.alias];
      if (context) setShowcaseCite({ alias: event.data.alias, context });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowcaseCite(undefined);
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeShowcase]);
  useEffect(() => {
    const base = readingBase.current;
    if (!original || !base) return;
    base.inert = true;
    return () => { base.inert = false; };
  }, [original]);
  const changeLanguage = () => {
    setLocale(zh ? "en" : "zh-CN");
    close();
    setShowcaseCite(undefined);
  };
  const basePrefix = import.meta.env.BASE_URL.endsWith("/") ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
  const showcaseUrl = activeMode === "workbench" ? undefined : `${basePrefix}showcase/${activeMode}-${locale}.html`;

  return <div className={`app-shell demo-shell${activeMode === "workbench" && isHome ? " is-canvas-view" : ""}${activeMode !== "workbench" ? " is-showcase-view" : ""}`}>
    <header className="topbar">
      <div className="demo-topbar-left">
        <button type="button" className="brand brand-home" onClick={() => openGallery("workbench")} aria-label={tr("ClearChat 在线体验馆", "ClearChat Live Showcase")}><BrandMark className="brand-mark" /><span>ClearChat</span></button>
        <span className="demo-badge"><span className="demo-badge-dot" aria-hidden="true" /><span>{tr("在线体验", "Live Demo")}</span><small>v0.2.0</small></span>
      </div>
      <nav className="demo-gallery-tabs" role="tablist" aria-label={tr("体验模式切换", "Demo showcase modes")}>
        <button type="button" role="tab" aria-selected={activeMode === "workbench"} className={activeMode === "workbench" ? "is-active" : undefined} onClick={() => openGallery("workbench")}>
          <FolderKanban size={14} aria-hidden="true" /><span>{tr("项目工作台", "Workbench")}</span>
        </button>
        <button type="button" role="tab" aria-selected={activeMode === "product"} className={activeMode === "product" ? "is-active" : undefined} onClick={() => openGallery("product")}>
          <Compass size={14} aria-hidden="true" /><span>{tr("产品全景", "Product Panorama")}</span>
        </button>
        <button type="button" role="tab" aria-selected={activeMode === "study"} className={activeMode === "study" ? "is-active" : undefined} onClick={() => openGallery("study")}>
          <GraduationCap size={14} aria-hidden="true" /><span>{tr("学习刷题 · 复变", "Study Studio")}</span>
        </button>
      </nav>
      <div className="topbar-actions demo-actions">
        <a className="demo-link demo-github" href={repository} target="_blank" rel="noreferrer"><Github size={15} aria-hidden="true" /><span>GitHub</span></a>
        <a className="demo-link demo-install" href={installUrl} target="_blank" rel="noreferrer"><Download size={13.5} aria-hidden="true" /><span>{tr("获取扩展", "Get Extension")}</span></a>
        <span className="demo-divider" aria-hidden="true" />
        <button type="button" className="icon-button" onClick={() => setSettings("ai")} aria-label={tr("设置", "Settings")} title={tr("设置", "Settings")}><Settings size={16} aria-hidden="true" /></button>
        <button type="button" className="icon-button" onClick={changeLanguage} aria-label={tr("切换为英文", "Switch to Chinese")} title={tr("切换为英文", "Switch to Chinese")}><Languages size={16} aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label={tr("切换主题", "Switch theme")} title={tr("切换主题", "Switch theme")} onClick={() => {
          setTheme(theme === "light" ? "dark" : "light");
        }}>{theme === "light" ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}</button>
      </div>
    </header>
    <div className="workspace-shell">
      {activeMode !== "workbench" && showcaseUrl ? <div className={showcaseCite ? "demo-showcase-stage has-cite-drawer" : "demo-showcase-stage"}>
        <iframe
          ref={showcaseFrame}
          key={`${activeMode}-${locale}`}
          className="demo-showcase-frame"
          src={showcaseUrl}
          title={activeMode === "product" ? tr("墨匣 LocalNote 产品全景交互示例", "LocalNote Product Panorama Demo") : tr("复变函数与积分变换学习刷题工作室", "Complex Analysis & Calculus Study Studio Demo")}
          onLoad={syncShowcaseTheme}
        />
        {showcaseCite && <aside className="demo-cite-drawer" aria-label={tr("原文依据", "Source citation")}>
          <header className="demo-cite-header">
            <div className="demo-cite-heading">
              <span className="demo-cite-eyebrow">{tr("原文依据", "Source Quote")} · <code>{showcaseCite.alias}</code></span>
              <h2>{showcaseCite.context.title}</h2>
              <span className="demo-cite-platform">{showcaseCite.context.platform}</span>
            </div>
            <button type="button" className="icon-button" onClick={() => setShowcaseCite(undefined)} aria-label={tr("关闭原文抽屉", "Close source drawer")}><X size={16} aria-hidden="true" /></button>
          </header>
          <div className="demo-cite-body">
            {showcaseCite.context.turns.map(turn => {
              const text = showcaseCite.context[turn.field];
              if (!text) return null;
              return <article key={turn.field} className={turn.role === "user" ? "demo-cite-turn is-user" : "demo-cite-turn is-assistant"}>
                <span className="demo-cite-role">{turn.label}</span>
                <div className="demo-cite-bubble">{renderFormattedText(text)}</div>
              </article>;
            })}
          </div>
          <footer className="demo-cite-footer">
            <span>{tr("在 ClearChat 扩展中，点击任意 [1] 可直接定位到浏览器内保存的完整对话。", "In the ClearChat extension, clicking any [1] opens the full saved conversation in your browser.")}</span>
            <a href={installUrl} target="_blank" rel="noreferrer">{tr("获取扩展 →", "Get extension →")}</a>
          </footer>
        </aside>}
      </div> : isHome ? <>
        <MapSidebar canvases={canvases} activeId={OVERVIEW_CANVAS_ID} onSelect={id => id === OVERVIEW_CANVAS_ID ? readHome() : readOverview()} />
        <div className="workspace"><ReviewHome sessions={[session]} conversations={knowledge.conversations}
          selectedIds={selectedIds} onSelectedIds={setSelectedIds} importJob={null} importSource="web" onSession={readOverview}
          onReadConversation={readConversation} onPreviewAction={requireExtension} onProjectCreated={requireExtension} onProjectsChanged={async () => undefined}
          onPrioritize={requireExtension} onScan={requireExtension} onHydrate={requireExtension} onZip={requireExtension} onPause={requireExtension} onResumeImport={requireExtension} onConnect={requireExtension}
        /></div>
      </> : <ProjectExampleContext.Provider value={readers}>
        <WorkspaceEvidenceContext.Provider value={{ open, close, active: source && !original ? { ...source.options, shown: source.reference } : undefined }}>
          <div className={source && !original ? "focus-workspace has-original-panel" : "focus-workspace"}
            data-project-navigation-collapsed={navigationLayout.collapsed || undefined} style={navigationLayout.style}>
            <div className="project-reading-base" ref={readingBase} aria-hidden={Boolean(original) || undefined}>
              <ProjectNavigationOpen layout={navigationLayout} zh={zh} navigationId="demo-project-navigation" />
              <nav id="demo-project-navigation" className={navigationOpen ? "reading-outline is-mobile-open" : "reading-outline"}
                hidden={navigationLayout.collapsed && !navigationOpen} aria-label={tr("项目导航", "Project navigation")} onKeyDown={event => {
                  if (event.key !== "Escape" || window.innerWidth > 760) return;
                  setNavigationOpen(false);
                  requestAnimationFrame(() => document.getElementById("demo-project-navigation-open")?.focus());
                }}>
                <ProjectNavigationLayout layout={navigationLayout} zh={zh} navigationId="demo-project-navigation" onCloseMobile={() => setNavigationOpen(false)}>
                  <ReaderBackButton onClick={readHome} label={tr("返回知识库", "Back to library")} />
                </ProjectNavigationLayout>
                <h2>{session.title}</h2>
                {documentHeadings.length > 0 && <section className="project-nav-section is-first" aria-label={tr("正文目录", "Document outline")}>
                  <div className="project-document-sources-header">
                    <h3>{tr("正文目录", "Contents")}</h3>
                  </div>
                  <div className="project-doc-toc">
                    {documentHeadings.map(heading => (
                      <button
                        key={`${heading.headingIndex}-${heading.title}`}
                        type="button"
                        className={`project-doc-toc-item depth-${heading.depth}`}
                        title={heading.title}
                        onClick={() => {
                          setNavigationOpen(false);
                          scrollDocumentHeading(readingBody.current, heading.title, heading.headingIndex);
                        }}
                      >
                        {heading.title}
                      </button>
                    ))}
                  </div>
                </section>}
                <section className="project-document-sources project-nav-section" aria-label={tr("互动网页", "Interactive pages")}>
                  <div className="project-document-sources-header">
                    <h3>{tr("互动网页", "Interactive pages")}</h3>
                  </div>
                  <div className="project-navigation-list">
                    <button type="button" className="outline-item project-page-nav-item" onClick={() => openGallery("product")}>
                      <span className="project-page-badge" aria-hidden="true">HTML</span>
                      <strong>{tr("墨匣 LocalNote · 产品全景", "LocalNote · Product Panorama")}</strong>
                    </button>
                    <button type="button" className="outline-item project-page-nav-item" onClick={() => openGallery("study")}>
                      <span className="project-page-badge" aria-hidden="true">HTML</span>
                      <strong>{tr("复变函数与积分变换 · 复习台", "Study Studio Demo")}</strong>
                    </button>
                  </div>
                </section>
                <section className="project-document-sources project-nav-section" aria-label={tr("对话来源", "Source conversations")}>
                  <div className="project-document-sources-header">
                    <h3>{tr("对话来源", "Source conversations")}</h3>
                  </div>
                  <div className="project-navigation-list">
                    <ProjectSourceList ids={session.sourceConversationIds} conversations={knowledge.conversations} fallbackTitle={() => undefined} zh={zh} onOpen={id => {
                      setNavigationOpen(false);
                      setSource(undefined);
                      setFullSource(false);
                      setOpenConversationId(id);
                    }} />
                  </div>
                </section>
              </nav>
              <div className="focus-reader-main">
                <div className="focus-reader-toolbar demo-reader-toolbar">
                  <ProjectNavigationOpen layout={navigationLayout} zh={zh} navigationId="demo-project-navigation" mobile onOpenMobile={() => setNavigationOpen(true)} />
                </div>
                <main className="focus-reading-body" ref={readingBody} key={`${locale}-${route}`}>
                  <div className="reader-content"><div className="project-reading-document">
                    <ProjectMarkdownDocument
                      session={session}
                      projectName={session.title}
                      zh={zh}
                      scrollRef={readingBody}
                      onEdit={requireExtension}
                      onLocate={open}
                    />
                  </div></div>
                </main>
              </div>
            </div>
            {original ? <section className="project-source-reader" aria-label={tr("来源对话", "Source conversation")}>
              <div className="original-reading">
                <div className="source-reader-content">
                  <header className="source-reader-header">
                    <ReaderBackButton onClick={() => { setFullSource(false); setOpenConversationId(undefined); }} label={tr("返回文档", "Back to document")} />
                    <h1>{original.title}</h1>
                  </header>
                  <div className="original-reading-body"><div className="reader-content">
                    <ReaderConversation messages={knowledge.messages.filter(message => message.conversationId === original.id)} zh={zh}
                      focusMessageId={source?.reference.conversationId === original.id ? source.reference.messageId : undefined}
                      focusExcerpt={source?.reference.conversationId === original.id ? source.options.quote : undefined}
                      focusPlacement="evidence" highlightTurn={false} />
                  </div></div>
                </div>
              </div>
            </section> : source && <MarkdownEvidenceDrawer
              key={locale}
              session={session}
              reference={source.reference}
              conversationTitle={knowledge.conversations.find(chat => chat.id === source.reference.conversationId)?.title}
              points={source.options.points}
              pointIndex={source.options.pointIndex}
              claim={source.options.claim}
              zh={zh}
              readSource={readDemoSource}
              onPoint={index => {
                const point = source.options.points?.[index];
                if (point) open(point.reference, { ...source.options, claim: point.claim, quote: point.quote, references: point.references, pointIndex: index });
              }}
              onClose={close}
              onReader={() => setFullSource(true)}
            />}
          </div>
        </WorkspaceEvidenceContext.Provider>
      </ProjectExampleContext.Provider>}
    </div>
    {settings && <Suspense fallback={<div className="demo-action-notice" role="status">{tr("正在打开设置…", "Opening settings…")}</div>}>
      <SettingsPanel key={settings} initialTab={settings} onClose={() => setSettings(undefined)} installUrl={installUrl} />
    </Suspense>}
    {needsExtension && <div className="demo-action-notice" role="status"><span>{tr("安装扩展后可编辑并同步自己的本地工作区与对话。", "Install the extension to edit and sync your own local workspace and chats.")}</span>
      <a href={installUrl} target="_blank" rel="noreferrer">{tr("获取扩展", "Get Extension")}</a>
      <button type="button" className="icon-button" onClick={() => setNeedsExtension(false)} aria-label={tr("关闭提示", "Dismiss notice")}>×</button>
    </div>}
  </div>;
}
