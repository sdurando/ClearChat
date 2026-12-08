import { projectKnowledgeReading,projectKnowledgeReadingContext } from "../../shared/project-knowledge-view";
import { prepareEditableChapterBody } from "../../shared/chapter-editable-prose";
import { recordUiFailure } from "../ui-failure";
import { ProjectReadingCacheContext,useProjectReadingCache } from "../project-reading-cache";
import { createProjectReadingCache,sameProjectReadingInputs } from "../../shared/project-reading-cache";
import { refreshWikiReading } from "../wiki-reading-background";
import type { WikiReadingProjection } from "../wiki-reading-worker";
import type { ComponentProps } from "react";
import { ChapterTextEditor } from "./ChapterTextEditor";
import { BookMarked, Download, RefreshCw, Save, Pencil, ListTree, GitCompareArrows, Upload, Sparkles } from "lucide-react";
import { ProjectVersionPicker } from "./ProjectVersionPicker";
import { wikiCoverageItems,withWikiEvidenceOmitted } from "../../shared/wiki-coverage-notices";
import type { WikiKnowledgeUnit } from "../../shared/wiki-knowledge";
import { wikiProjectTitleSuggestion } from "../../shared/wiki-project-boundary";
import { restoreWikiSourceNegation } from "../../shared/wiki-source-negation";
import { chapterEvidence } from "../../shared/evidence-identity";
import type { EvidencePoint,WorkspaceEvidenceOptions } from "../workspace-evidence-context";
import type { WikiHolder } from "../../shared/wiki-holder";
import type { ReaderEvidenceSteps } from "./OriginalReader";
import { DocumentOverview } from "./DocumentOverview";
import { projectMatters } from "../../shared/project-matters";
import { ProjectKnowledgeActions } from "../project-knowledge-actions";
import { WorkspaceSourcePanel } from "./WorkspaceSourcePanel";
import { MarkdownEvidenceDrawer } from "./MarkdownEvidenceDrawer";
import { WikiEvidenceReviewQueue } from "./WikiEvidenceReviewQueue";
import { WorkspaceEvidenceContext } from "../workspace-evidence-context";
import { ChapterSources } from "./ChapterSources";
import { wikiCategory,createWikiGroup,placeWikiPage } from "../../shared/wiki-navigation";
import { saveAgentMarkdown,saveManualWikiChapter,saveProjectMarkdownText } from "../../storage/sidecar-projects";
import { agentProjectSourceIds } from "../../storage/agent-markdown";
import { linkConversationsToProject } from "../../storage/sidecar-links";
import { WikiDocument } from "./WikiDocument";
import { warmWikiChapterCache } from "../wiki-chapter-warm";
import { ProjectSourcePicker } from "./ProjectSourcePicker";
import { ProjectWikiNavigation } from "./ProjectWikiNavigation";
import { useWikiReadingPosition } from "../hooks/useWikiReadingPosition";
import { useWikiPageReading } from "../hooks/useWikiPageReading";
import { ReaderBackButton } from "./ReaderBackButton";
import { lazy,Suspense,useCallback,useDeferredValue,useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import { sourceChanges,type SourceChange } from "../source-freshness";
import { LayoutDashboard,FileText,Plus,X } from "lucide-react";
import { ProjectSourceList } from "./ProjectSourceList";
import { ProjectMarkdownDocument } from "./ProjectMarkdownDocument";
import { projectDocumentBlocks } from "../project-document-markdown";
import { wikiDocument } from "../wiki-document";
import type { AtlasCanvas,Conversation } from "../../shared/types";
import type { FocusEvidence,FocusSession,FocusSection } from "../../shared/focus-session";
import { withDecision } from "../../ai/wiki-key-decisions";
import { ProjectNavigationLayout,ProjectNavigationOpen,useProjectNavigationLayout } from "./ProjectNavigationLayout";
import { documentEvidenceReview } from "../document-review";
import { wikiBlockIssues } from "../../shared/wiki-explanations";
import { KnowledgeLedger } from "./KnowledgeLedger";
import { attachFocusSession,renameFocusProject } from "../../storage/focus-sessions";
import { usePreferences } from "../preferences";
import { FocusDiscussion } from "./FocusDiscussion";
import { readingTitle } from "../../shared/reading-title";
import { ReaderMoreMenu } from "./ReaderMoreMenu";
import { workspaceFocusVersions } from "../focus-versions";
import "../project-outcome.css";
import { useFocusSave } from "../hooks/useFocusSave";
import { ProjectVersionComparison } from "./ProjectVersionComparison";
import { WIKI_OPEN_CHAPTER_EVENT } from "../../shared/wiki-chapter-links";
import { projectIdentity } from "../../shared/project-continuation";
import { groupProjectPageVersions, useProjectPages } from "../hooks/useProjectPages";
import { LOCAL_WORKSPACE_SIGNAL, type WorkspaceIncomingDocument, type WorkspaceRootStatus } from "../../shared/local-workspace";
import { ensureWorkspacePermission, getWorkspaceRootStatus, pickWorkspaceRoot, syncProjectWorkspace } from "../../storage/local-workspace";
const AgentMarkdownDialog = lazy(() => import("./AgentMarkdownDialog").then(module => ({ default: module.AgentMarkdownDialog })));
const ProjectExportDialog = lazy(() => import("./ProjectExportDialog").then(module => ({ default: module.ProjectExportDialog })));
const FocusSourceReader = lazy(() => import("./FocusSourceReader").then((module) => ({ default: module.FocusSourceReader })));



function ReaderProgress({ zh, completed, total, work }: { zh: boolean; completed: number; total: number; work: boolean }) {
  const label = work ? zh ? "已核对" : "Checked" : zh ? "已理解" : "Understood";
  return <section className="focus-reader-progress" aria-label={zh ? "阅读进度" : "Reading progress"}><div><span>{label}</span><strong>{completed}/{total}</strong></div><progress value={completed} max={Math.max(total, 1)} aria-label={label} /><small>{zh ? `还剩 ${Math.max(0, total - completed)} 节` : `${Math.max(0, total - completed)} sections remaining`}</small></section>;
}

function scrollDocumentBlock(root: HTMLElement | null, id: string, heading?: string) {
  const block = [...root?.querySelectorAll<HTMLElement>("[data-project-document-block]") ?? []].find(item => item.dataset.projectDocumentBlock === id);
  const target = heading && [...block?.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6") ?? []].find(item => item.textContent?.trim() === heading);
  (target || block)?.scrollIntoView?.({ block: "start" });
}

function scrollDocumentHeading(root: HTMLElement | null, headingTitle: string, headingIndex: number) {
  const headings = Array.from(root?.querySelectorAll<HTMLElement>(".project-markdown-prose .reader-guide-prose > :is(h1,h2,h3,h4,h5,h6)") ?? []);
  const byTitle = headings.find(item => item.textContent?.trim() === headingTitle.trim());
  (byTitle ?? headings[headingIndex])?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

export function FocusWorkspace(props:ComponentProps<typeof FocusWorkspaceContent>){
 const cache=useRef<ReturnType<typeof createProjectReadingCache>>();
 if(!cache.current)cache.current=createProjectReadingCache();
 return <ProjectReadingCacheContext.Provider value={cache.current}><FocusWorkspaceContent {...props}/></ProjectReadingCacheContext.Provider>;
}

function FocusWorkspaceContent({ initialSession, searchTarget, conversations, canvases, projectSessions = [], availableSessions, onOpenSession, onDeleteVersion, onDeleteProject, onClose, onSaved }: {
  initialSession?: FocusSession; searchTarget?: { sectionId: string; note: boolean; nonce: number }; conversations: Conversation[]; canvases: AtlasCanvas[];
  onClose: () => void; onSaved: (session: FocusSession) => void;
  projectSessions?: FocusSession[]; availableSessions?:FocusSession[]; onOpenSession?: (id: string, sectionId?: string, note?: boolean) => void;
  /** Both move to Trash, where they can be restored. */
  onDeleteVersion?: (id: string) => void | Promise<void>; onDeleteProject?: (canvasId: string) => void | Promise<void>;
}) {
  const { locale } = usePreferences();
  const zh = locale === "zh-CN";
  const [session, setSession] = useState(initialSession);
  const wholeMarkdown = Boolean(session?.mode === "work" && (session.livingProject || session.sections.some(section => section.origin === "markdown")));
  const { pages: projectPages } = useProjectPages(wholeMarkdown, session && projectIdentity(session));
  const latestProjectPages = useMemo(() => groupProjectPageVersions(projectPages), [projectPages]);
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceRootStatus>({ state: "unsupported" });
  const [syncingWorkspace, setSyncingWorkspace] = useState(false);
  const [workspaceIncoming, setWorkspaceIncoming] = useState<WorkspaceIncomingDocument>();
  const workspaceProjectId = session ? projectIdentity(session) : undefined;
  useEffect(() => {
    if (!wholeMarkdown || !workspaceProjectId) return;
    let live = true;
    const refreshStatus = () => {
      void getWorkspaceRootStatus(workspaceProjectId).then(next => { if (live) setWorkspaceStatus(next); }).catch(() => undefined);
    };
    refreshStatus();
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === "local" && LOCAL_WORKSPACE_SIGNAL in changes) refreshStatus();
    };
    const storageApi = typeof chrome !== "undefined" ? chrome.storage?.onChanged : undefined;
    storageApi?.addListener(onChanged);
    return () => {
      live = false;
      storageApi?.removeListener(onChanged);
    };
  }, [wholeMarkdown, workspaceProjectId]);
  const wholeMarkdownHeadings = useMemo(() => {
    if (!wholeMarkdown || !session) return [];
    let offset = 0;
    const all = projectDocumentBlocks(session).flatMap(({ body }) => {
      const local = wikiDocument(body).headings;
      const result = local.map(heading => ({ ...heading, headingIndex: heading.headingIndex + offset }));
      offset += local.length;
      return result;
    });
    const h2 = all.filter(heading => heading.depth === 2);
    if (h2.length) return h2;
    const h3 = all.filter(heading => heading.depth === 3);
    if (h3.length) return h3;
    return all.filter(heading => heading.depth > 1);
  }, [wholeMarkdown, session]);
  const deferredSession = useDeferredValue(session);
  const [readingRefresh, setReadingRefresh] = useState<{ basis: FocusSession } & ({ previous: FocusSession; projection?: never } | { previous?: never; projection: WikiReadingProjection })>();
  const readingRefreshAbort = useRef<AbortController>();
  useEffect(() => () => readingRefreshAbort.current?.abort(), []);
  const wikiActionPending = useRef(false);
  const [projectSaveError, setProjectSaveError] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState(false);
  // Where editing opens: the sentence chosen to rewrite, or the paragraph the reader was on.
  const [editTarget, setEditTarget] = useState<string>();
  const startEditing = (target?: string) => { setEditTarget(target); setEditing(true); };
  const [mobileNavigation,setMobileNavigation]=useState(false);
  const [wikiHeadingTarget,setWikiHeadingTarget]=useState<{id:string;title:string;revision:number}>();
  // The knowledge ledger is a page of its own beside the document overview, reached from the sidebar.
  const [ledgerPage, setLedgerPage] = useState(false);
  const [overview, setOverview] = useState(Boolean(initialSession && (initialSession.mode === "work" || !initialSession.activeSectionId)));
  const wikiPages = useWikiPageReading(wholeMarkdown ? undefined : session, zh, "pages");



  const readingCache = useProjectReadingCache();
  const [docReview,setDocReview]=useState<{kind:"issues";index:number}|{kind:"evidence";sectionId:string;revision:number;opened?:boolean}>();
  const [pendingEvidenceReview, setPendingEvidenceReview] = useState<{ selectedId: string; readWritten?: () => void; trigger: HTMLButtonElement }>();
  const ledger = session?.mode === "work" ? session.wikiKnowledge : undefined;
  const pendingEvidenceItems = useMemo(() => wikiCoverageItems(ledger).filter(item => item.reason === "evidence"), [ledger]);
  // Another wiki or version (chapter ids repeat across versions) starts without a pending review or an open source.
  const shownSessionId=session?.id;
  useEffect(()=>{setDocReview(undefined);setFocusedEvidence(undefined);setSourceSelection(undefined);},[shownSessionId]);
  useEffect(() => setPendingEvidenceReview(undefined), [shownSessionId]);
  const [openSourceId, setOpenSourceId] = useState<string>();
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [navigationTab, setNavigationTab] = useState<"chapters" | "sources">("chapters");
  const [wikiAdjusting, setWikiAdjusting] = useState(false);
  const [exportOpen,setExportOpen]=useState(false);
  const [agentMarkdownOpen, setAgentMarkdownOpen] = useState(false);
  const [versionComparison, setVersionComparison] = useState(false);
  async function exportProject(){
    try{await saves.flush();setExportOpen(true);}
    catch{setStatus(zh?"保存失败，请重试后导出。":"Save failed. Retry before exporting.");}
  }
  const readingBaseRef = useRef<HTMLDivElement>(null);
  const sourceOverlayRef = useRef<HTMLDivElement>(null);
  const [renamingProject, setRenamingProject] = useState(false);
  const projectSavePending = useRef(false);
  const [savedProjectName, setSavedProjectName] = useState<{ canvasId: string; name: string }>();
  const space = session?.canvasId ? canvases.find(item => item.id === session.canvasId) : undefined;
  const spaceTitle = space?.title?.trim() || space?.name;
  const optimisticName = savedProjectName && savedProjectName.canvasId === session?.canvasId ? savedProjectName.name : undefined;
  useEffect(() => {
    if (spaceTitle) setSavedProjectName(previous => previous?.canvasId === space?.id ? undefined : previous);
  }, [space?.id, spaceTitle]);
  const projectName = optimisticName || spaceTitle || session?.title || "";
  const [spaceName, setSpaceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [focusedEvidence, setFocusedEvidence] = useState<FocusEvidence>();
  const [fullSourceReader, setFullSourceReader] = useState(false);
  const [sourceSelection, setSourceSelection] = useState<WorkspaceEvidenceOptions>();
  useLayoutEffect(() => {
    const open = Boolean(openSourceId || focusedEvidence && (session?.mode !== "work" || fullSourceReader));
    const base = readingBaseRef.current;
    if (base) base.inert = open || exportOpen || sourcePickerOpen || Boolean(focusedEvidence && session?.mode === "work" && (base?.parentElement?.getBoundingClientRect().width ?? window.innerWidth) < 940);
    if (!open) return;
    const positions = [...(base?.querySelectorAll<HTMLElement>(".focus-reading-body, .reading-outline") ?? [])].map(element => ({ element, top: element.scrollTop, left: element.scrollLeft }));
    const previous = document.activeElement as HTMLElement | null;
    sourceOverlayRef.current?.focus({ preventScroll: true });
    return () => {
      if (base) base.inert = false;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      for (const { element, top, left } of positions) if (element.isConnected) { element.scrollTop = top; element.scrollLeft = left; }
    };
  }, [openSourceId, focusedEvidence, exportOpen, sourcePickerOpen, fullSourceReader, session?.mode]);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sourcesCloseRef = useRef<HTMLButtonElement>(null);
  // In-text chapter links ("这部分已在「…」中说明") open that chapter like the sidebar does.
  const openChapterRef = useRef<(id: string) => void>(undefined);
  useEffect(() => {
    const open = (event: Event) => { const id = (event as CustomEvent<string>).detail; if (typeof id === "string") openChapterRef.current?.(id); };
    window.addEventListener(WIKI_OPEN_CHAPTER_EVENT, open);
    return () => window.removeEventListener(WIKI_OPEN_CHAPTER_EVENT, open);
  }, []);
  useEffect(() => {
    if (!sourcesOpen) return;
    const active = document.activeElement as HTMLElement | null;
    const previous = active?.closest(".reader-more")?.querySelector<HTMLElement>("summary") ?? active;
    sourcesCloseRef.current?.focus({ preventScroll: true });
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [sourcesOpen]);
  const navigationLayout = useProjectNavigationLayout();
  const [freshness, setFreshness] = useState<{sessionId:string;items:SourceChange[]}>();
  const changes = freshness?.sessionId===session?.id ? freshness?.items??[] : [];
  const freshnessRevision = useMemo(() => JSON.stringify(conversations.filter(item=>session?.sourceConversationIds.includes(item.id)).map(item=>[item.id,item.rawRevision??item.updatedAt,item.hydrationState,item.sourceUpdatedAt,item.hydratedSourceUpdatedAt])), [conversations, session?.sourceConversationIds]);
  const prefetchChapter = useCallback((id: string) => {
    const current = sessionRef.current;
    if (!current || current.mode !== "work") return;
    const chapter = current.sections.find(item => item.id === id);
    if (chapter) warmWikiChapterCache(readingCache, current, chapter, zh);
  }, [readingCache, zh]);
  useEffect(() => {
    const saved=sessionRef.current;
    if(!saved)return;
    let live=true;
    void sourceChanges(saved).then(items=>{if(live)setFreshness({sessionId:saved.id,items});}).catch(()=>undefined);
    return()=>{live=false;};
  },[session?.id,session?.sourceSignatures,session?.sourceOutlines,session?.sourceVersionIds,freshnessRevision]);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const activeId = session?.activeSectionId;
  useEffect(() => setSourcesOpen(false), [activeId]);
  const groups = useMemo(() => {
    const section = session?.sections.find((item) => item.id === activeId) ?? session?.sections[0];
    const ids = new Set(section?.evidenceIds ?? []);
    const grouped = new Map<string, FocusEvidence[]>();
    for (const item of session?.evidence ?? []) if (ids.has(item.id)) { const group = grouped.get(item.conversationId) ?? []; group.push(item); grouped.set(item.conversationId, group); }
    return [...grouped.values()];
  }, [session?.sections, session?.evidence, activeId]);
  const saves = useFocusSave(onSaved, (state) => setStatus(state === "saving" || state === "saved" ? "" : zh ? "保存失败，请点击重试保存。" : "Save failed. Retry saving."), initialSession);
  const saveSearchPosition = saves.save;
  const storedMode = initialSession?.sidecarWritingMode;
  const storedLinks = initialSession?.sidecarConversationIds;
  const storedSessionId = initialSession?.id;
  useEffect(() => {
    const current = sessionRef.current;
    if (!current || current.id !== storedSessionId
      || current.sidecarWritingMode === storedMode && current.sidecarConversationIds === storedLinks) return;
    const next = { ...current, sidecarWritingMode: storedMode, sidecarConversationIds: storedLinks };
    sessionRef.current = next;
    setSession(next);
  }, [storedSessionId, storedMode, storedLinks]);
  useEffect(() => {
    const current = sessionRef.current;
    if (!searchTarget || !current?.sections.some((item) => item.id === (current.wikiSectionAliases?.[searchTarget.sectionId]??searchTarget.sectionId))) return;
    if (wholeMarkdown) {
      const id = current.wikiSectionAliases?.[searchTarget.sectionId] ?? searchTarget.sectionId;
      scrollDocumentBlock(bodyRef.current, id);
      return;
    }
    const next = { ...current, activeSectionId: current.wikiSectionAliases?.[searchTarget.sectionId]??searchTarget.sectionId, updatedAt: Date.now() };
    sessionRef.current = next; setSession(next); setOverview(false); setFocusedEvidence(undefined); setPendingEvidenceReview(undefined);
    void saveSearchPosition(next).catch(() => undefined);
  }, [searchTarget, saveSearchPosition, wholeMarkdown]);
  const bodyRef = useRef<HTMLElement>(null);
  const [navigationRevision, setNavigationRevision] = useState(0);
  // Reset the committed view before paint. Scrolling the previous chapter can
  // anchor the new chapter halfway down or scroll the outer application shell.
  useLayoutEffect(() => {
    if (bodyRef.current && (session?.mode !== "work" || overview)) {
      bodyRef.current.scrollTop = 0;
      bodyRef.current.scrollLeft = 0;
    }
  }, [activeId, overview, navigationRevision, session?.mode]);
  useWikiReadingPosition(bodyRef, session?.rootSessionId ?? session?.id, activeId, !wholeMarkdown && session?.mode === "work" && !overview);

  const persist = (next: FocusSession) => {
    sessionRef.current = next; setSession(next);
    return saves.save(next, true);
  };
  const persistRoute = async (next: FocusSession) => {
    const stored = await saves.save(next, true) ?? next;
    sessionRef.current = stored; setSession(stored);
  };
  const saveWikiPage = async (id: string, title: string, group: string, displayTitle?: string) => {
    const current = sessionRef.current;
    if (!current || busy) throw new Error("Project is busy");
    await persistRoute({ ...current, sections: current.sections.map(item => item.id === id ? { ...item, title, wikiDisplayTitle: displayTitle?.trim() || undefined, wikiOriginalTitle: item.wikiOriginalTitle ?? item.title, wikiGroup: group || undefined, wikiGroupEdited: true } : item), wikiCollapsedGroups: { ...current.wikiCollapsedGroups, [group]: false }, updatedAt: Date.now() });
  };
  const saveWikiGroup = async (name: string) => {
    const current = sessionRef.current;
    if (!current || busy) throw new Error("Project is busy");
    await persistRoute(createWikiGroup(current, name));
  };
  const dropWikiPage = async (id: string, group: string, before?: string) => {
    const current = sessionRef.current;
    if (!current || busy) throw new Error("Project is busy");
    await persistRoute(placeWikiPage(current, id, group, before));
  };
  const saveWikiOrder = async (wikiOrder: string[]) => {
    const current = sessionRef.current;
    if (!current || busy) throw new Error("Project is busy");
    await persistRoute({ ...current, wikiOrder, updatedAt: Date.now() });
  };
  const update = (patch: Partial<FocusSession>) => {
    if (!sessionRef.current || busy) return;
    const next = { ...sessionRef.current, ...patch, updatedAt: Date.now() };
    sessionRef.current = next;
    setSession(next);
    void saves.save(next).catch(() => undefined);
    return next;
  };
  // The open editor holds a draft: these save it, and say whether leaving would drop it.
  const editorSave = useRef<(() => Promise<void>) | undefined>(undefined), editorDirty = useRef(false);
  const markEditorDirty = useCallback((dirty: boolean) => { editorDirty.current = dirty; }, []);
  const finishChapterEdit = async () => { if (editorSave.current) await editorSave.current(); else setEditing(false); };
  /** Writes an edited chapter once, on save: only then is it the reader's own text. */
  const saveChapterText = async (id: string, title: string, body: string) => {
    const current = sessionRef.current;
    if (!current) return;
    const next = { ...current, sections: current.sections.map(item => item.id === id ? { ...item, title, body, userEdited: true } : item), updatedAt: Date.now() };
    const stored = await saves.save(next, true) ?? next;
    sessionRef.current = stored; setSession(stored); editorDirty.current = false; setEditing(false);
  };
  const saveFirstChapter = async (title: string, body: string) => {
    const current = sessionRef.current;
    if (!current || current.sections.length) throw new Error("Project changed");
    await saves.flush();
    const next = await saveManualWikiChapter(current, undefined, title, body, zh);
    saves.adoptPersisted(next);
    sessionRef.current = next; setSession(next); onSaved(next);
    editorDirty.current = false; setEditing(false); setOverview(false);
  };
  const adoptDocumentVersion = (next: FocusSession) => {
    saves.adoptPersisted(next);
    sessionRef.current = next; setSession(next); onSaved(next);
    editorDirty.current = false; setEditing(false); setOverview(true); setLedgerPage(false);
    setFocusedEvidence(undefined); setPendingEvidenceReview(undefined);
    onOpenSession?.(next.id);
  };
  const saveDocumentText = async (title: string, body: string) => {
    await saves.flush();
    const current = sessionRef.current;
    if (!current) throw Error("Project changed");
    adoptDocumentVersion(await saveProjectMarkdownText(current, title, body, zh));
  };
  /** Leaving the editor by another way than its own buttons asks first when there is a draft. */
  const leaveEditor = () => !editing || !editorDirty.current || window.confirm(zh ? "有未保存的修改。要放弃并离开吗？" : "Discard unsaved changes and leave?");
  const omitWikiEvidence = async (unit: WikiKnowledgeUnit, omit: boolean) => {
    const current = sessionRef.current;
    if (current?.mode !== "work" || !current.wikiKnowledge || wikiActionPending.current) throw new Error("Evidence review changed");
    const wikiKnowledge = withWikiEvidenceOmitted(current.wikiKnowledge, unit, omit);
    const next = { ...current, wikiKnowledge, updatedAt: Date.now() };
    wikiActionPending.current = true;
    try { await persistRoute(next); }
    finally { wikiActionPending.current = false; }
  };
  const attach = async () => {
    if (!sessionRef.current || busy || projectSavePending.current) return;
    projectSavePending.current = true; setBusy(true); setProjectSaveError("");
    try {
      await saves.flush();
      const current = sessionRef.current!;
      const sourceName=conversations.find(item=>item.id===current.sourceConversationIds[0])?.title.trim();
      const name=(current.mode==="work"?current.title.trim()||sourceName:sourceName||current.title.trim())||(zh?"未命名项目":"Untitled project");
      const next = await attachFocusSession(current, current.canvasId ? { canvasId: current.canvasId } : { name });
      if (!current.canvasId && next.canvasId) setSavedProjectName({ canvasId: next.canvasId, name });
      saves.adoptPersisted(next);
      sessionRef.current = next; setSession(next); onSaved(next); setStatus("");
    } catch (failure) { setProjectSaveError(failure instanceof Error ? failure.message : String(failure)); }
    finally { projectSavePending.current = false; setBusy(false); }
  };
  const renameProject = async () => {
    const current = sessionRef.current, name = spaceName.trim();
    if (!current || !name || busy || projectSavePending.current) return;
    projectSavePending.current = true; setBusy(true); setProjectSaveError("");
    try {
      await saves.flush();
      const next = await renameFocusProject(sessionRef.current!, name);
      saves.adoptPersisted(next);
      if (next.canvasId) setSavedProjectName({ canvasId: next.canvasId, name });
      sessionRef.current = next;
      setSession(next);
      setRenamingProject(false);
      onSaved(next);
    } catch (failure) { setProjectSaveError(failure instanceof Error ? failure.message : String(failure)); }
    finally { projectSavePending.current = false; setBusy(false); }
  };
  const currentVersion = session;
  const versions=currentVersion?workspaceFocusVersions(availableSessions??projectSessions,currentVersion):[];
  const previousVersion = versions.find(version => version.id === currentVersion?.previousSessionId && version.status !== "preview");
  const latestSaved = versions.find(version => version.mode === "work" && version.status !== "preview" && !version.ledgerTest);
  const newerSavedVersion = latestSaved && currentVersion && latestSaved.id !== currentVersion.id && latestSaved.createdAt > currentVersion.createdAt ? latestSaved : undefined;
  const sidecarVersion = wholeMarkdown
    ? (editing ? newerSavedVersion : undefined)
    : (latestSaved?.continuationUpdate && latestSaved.id !== currentVersion?.id ? latestSaved : undefined);
  useEffect(() => {
    if (!wholeMarkdown || editing || busy || !newerSavedVersion || !onOpenSession) return;
    void saves.flush().catch(() => undefined).then(() => onOpenSession(newerSavedVersion.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wholeMarkdown, editing, busy, newerSavedVersion?.id]);
  const projectPicker=!wholeMarkdown&&versions.length>0&&onOpenSession&&currentVersion?<ProjectVersionPicker versions={versions} currentId={currentVersion.id} zh={zh} disabled={busy||editing} onSelect={async id=>{try{await saves.flush();onOpenSession(id);}catch{setStatus(zh?"保存失败，请重试后切换版本。":"Save failed. Retry before switching versions.");}}} onDelete={onDeleteVersion?async id=>{try{await saves.flush();await onDeleteVersion(id);}catch{setStatus(zh?"保存失败，版本已保留，请重试。":"Save failed. The version was retained; retry.");}}:undefined}/>:null;
  if (!session) return <main className="focus-error-screen"><section className="focus-error-card" role="alert"><h1>{zh?"预览暂未就绪":"Preview is not ready"}</h1><p>{zh?"请返回工作台重新打开已保存的草稿。":"Return to the Workbench and reopen the saved draft."}</p><button type="button" onClick={()=>{recordUiFailure(new Error("preview-state-unavailable"),"preview-state");onClose();}}>{zh?"返回工作台":"Back to Workbench"}</button></section></main>;
  const suggestedProjectName = wikiProjectTitleSuggestion(session, projectName);
  const projectNameActions = session.mode === "work" || session.canvasId ? [{
    label: zh ? "修改标题" : "Rename project", disabled: busy || renamingProject, icon: Pencil,
    run: () => { setSpaceName(projectName); setRenamingProject(true); },
  }] : [];
  const projectRenameForm = renamingProject ? <form className="focus-project-rename" onSubmit={event => { event.preventDefault(); void renameProject(); }}><input autoFocus aria-label={zh ? "项目标题" : "Project title"} value={spaceName} maxLength={200} onChange={event => setSpaceName(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setRenamingProject(false); } }} /><button className="primary" disabled={busy || !spaceName.trim()}>{zh ? "保存" : "Save"}</button><button type="button" disabled={busy} onClick={() => setRenamingProject(false)}>{zh ? "取消" : "Cancel"}</button>{suggestedProjectName ? <div className="project-rename-suggestion"><span>{zh ? "建议名称：" : "Suggested name:"}</span><button type="button" disabled={busy} aria-label={zh ? "采用建议名称" : "Use suggested name"} onClick={() => setSpaceName(suggestedProjectName.slice(0,200))}>{suggestedProjectName}</button></div> : null}</form> : null;
  // Deleting moves to Trash. A project's only version is deleted with the project.
  const deleteActions = [
    // A result not saved into a project has no project to delete with it; it can still be deleted on its own.
    ...(!wholeMarkdown && onDeleteVersion && (!session.canvasId || versions.length > 1 && versions.some(item => item.id === session.id)) ? [{ label: !session.canvasId ? zh ? "删除此结果" : "Delete this result" : zh ? "删除此版本" : "Delete this version", disabled: busy, run: () => { void saves.flush().catch(() => undefined).then(() => onDeleteVersion(session.id)); } }] : []),
    ...(onDeleteProject && session.canvasId ? [{ label: zh ? "删除项目" : "Delete project", disabled: busy, run: () => { void saves.flush().catch(() => undefined).then(() => onDeleteProject(session.canvasId!)); } }] : []),
  ];
  const section = session.sections.find((item) => item.id === session.activeSectionId) ?? session.sections.at(0);
  const importedMarkdown = session.sections.some(item => item.origin === "markdown");
  const position = section ? session.sections.indexOf(section) : 0;
  const reviewIssues=docReview?.kind==="issues"&&session.mode==="work"?wikiBlockIssues(session):[];
  const reviewChapters = () => readingCache.get(session, `evidence-review:${zh}`, () => documentEvidenceReview(session, zh));
  const startReview=(kind:"issues"|"evidence")=>{
    const first=kind==="issues"?wikiBlockIssues(session)[0]:reviewChapters()[0];
    if(!first)return;
    setDocReview(kind==="issues"?{kind,index:0}:{kind,sectionId:first.sectionId,revision:performance.now()});move(first.sectionId);
  };
  const stepIssue=(delta:number)=>{if(docReview?.kind!=="issues")return;const index=Math.max(0,Math.min(reviewIssues.length-1,docReview.index+delta)),next=reviewIssues[index];if(!next)return;setDocReview({kind:"issues",index});if(next.sectionId!==section?.id)move(next.sectionId);};
  const currentIssue=docReview?.kind==="issues"?reviewIssues[Math.min(docReview.index,reviewIssues.length-1)]:undefined;
  const move = (requestedId: string,heading?:string) => { if(!leaveEditor())return; const id=session.wikiSectionAliases?.[requestedId]??requestedId; if(wholeMarkdown){setEditing(false);window.requestAnimationFrame(()=>scrollDocumentBlock(bodyRef.current,id,heading));return;} setWikiHeadingTarget(heading?{id,title:heading,revision:performance.now()}:undefined); setOverview(false); const page = session.sections.find(item => item.id === id); const group = page ? wikiCategory(page) ?? "" : ""; update({ activeSectionId: id, ...(session.mode === "work" ? { wikiCollapsedGroups: { ...sessionRef.current?.wikiCollapsedGroups, [group]: false } } : {}), visitedSectionIds: [...new Set([...(session.visitedSectionIds ?? []), id])] }); setEditing(false); setFocusedEvidence(undefined); setPendingEvidenceReview(undefined); setNavigationRevision(value => value + 1); };
  openChapterRef.current = id => move(id);
  const complete = () => { if (!section) return; const needs = { ...session.reviewNeeds }; delete needs[section.id]; update({ completedSectionIds: [...new Set([...session.completedSectionIds, section.id])], reviewNeeds: needs, visitedSectionIds: [...new Set([...(session.visitedSectionIds ?? []), section.id])] }); };
  const sources = groups.flat();
  const sourceConversation = conversations.find(item => item.id === (focusedEvidence?.conversationId ?? openSourceId));
  const sourceReadingOpen = Boolean(openSourceId || focusedEvidence && (session.mode !== "work" || fullSourceReader));
  const closeSourceReading = () => {
    if (fullSourceReader && session.mode === "work" && focusedEvidence && !sourceSelection?.reader) {
      if (pendingEvidenceReview) setFocusedEvidence(undefined);
      setFullSourceReader(false);
      return;
    }
    setOpenSourceId(undefined);
    setFocusedEvidence(undefined);
    setFullSourceReader(false);
  };
  const openEvidence = (ref:FocusEvidence, options?:WorkspaceEvidenceOptions) => { if(session.mode!=="work"){setFocusedEvidence(ref);return;} const top=bodyRef.current?.scrollTop; setPendingEvidenceReview(undefined); setFullSourceReader(Boolean(options?.reader)); setOpenSourceId(undefined); setSourcesOpen(false); setMobileNavigation(false); const chapter=!overview?session.sections.find(item=>item.id===session.activeSectionId):undefined; setSourceSelection(chapter?{...options,sectionId:options?.sectionId??chapter.id,references:options?.references??chapterEvidence(session,chapter)}:options); setFocusedEvidence(ref); window.requestAnimationFrame(()=>{if(bodyRef.current&&top!==undefined)bodyRef.current.scrollTop=top;}); };
  const originalPanelOpen = Boolean(focusedEvidence && session.mode === "work" && !sourceReadingOpen);
  const closeEvidence = () => {
    setPendingEvidenceReview(undefined);
    setFocusedEvidence(undefined);
    setSourceSelection(undefined);
    setDocReview(value=>value?.kind==="evidence"?undefined:value);
  };
  const pendingPanelOpen = Boolean(pendingEvidenceReview && pendingEvidenceItems.length && overview && !ledgerPage && !sourceReadingOpen && !sourcesOpen);
  const closePendingEvidence = () => {
    setPendingEvidenceReview(undefined);
    window.requestAnimationFrame(() => pendingEvidenceReview?.trigger.focus({ preventScroll: true }));
  };
  const togglePendingEvidence = (trigger: HTMLButtonElement, readWritten?: () => void) => {
    if (pendingPanelOpen) { closePendingEvidence(); return; }
    const first = pendingEvidenceItems.find(item => !item.omitted) ?? pendingEvidenceItems[0];
    if (!first) return;
    closeEvidence();
    setOpenSourceId(undefined);
    setFullSourceReader(false);
    setSourcesOpen(false);
    trigger.focus({ preventScroll: true });
    setPendingEvidenceReview({ selectedId: first.unit.id, trigger, readWritten });
  };
  // Let the sidebar acknowledge a verdict before rebuilding the reading projection.
  const prepared = readingRefresh && sameProjectReadingInputs(readingRefresh.basis, session) ? readingRefresh : undefined;
  const readingSession = prepared ? prepared.projection ? session : prepared.previous
    : originalPanelOpen && deferredSession?.id === session.id && deferredSession.activeSectionId === session.activeSectionId ? deferredSession : session;
  const sourcePanelSession = readingSession;
  const readingSection = section && (readingSession === session ? section : readingSession.sections.find(item => item.id === section.id) ?? section);
  const editableChapterBody = (() => {
    if (wholeMarkdown) return "";
    if (!section || !editing) return "";
    if (section.userEdited || section.origin || session.mode !== "work") return section.body;
    const projected = prepared?.projection?.chapter?.id === section.id
      ? prepared.projection.chapter
      : readingCache.get(readingSession, `chapter:${section.id}`, () => {
          const context = readingCache.get(readingSession, "chapter-context", () => prepared?.projection?.context ?? projectKnowledgeReadingContext(readingSession));
          return projectKnowledgeReading(context.chapters.find(chapter => chapter.id === section.id) ?? section, readingSession, context.view, context.chapters, true);
        });
    return prepareEditableChapterBody(readingSession, section, projected?.body ?? section.body);
  })();
  const chapterEditor = section && editing ? <ChapterTextEditor key={section.id} title={section.title} body={editableChapterBody} target={editTarget} zh={zh} saveRef={editorSave} onDirty={markEditorDirty} onSave={(title, body) => saveChapterText(section.id, title, body)} onCancel={() => { editorDirty.current = false; setEditing(false); }} /> : undefined;
  const documentEditor = wholeMarkdown && editing ? <ChapterTextEditor key={session.id} document title={projectName || (zh ? "文档正文" : "Document")}
    body={projectDocumentBlocks(session).map(block => block.body).join("\n\n")} target={editTarget} zh={zh} onDirty={markEditorDirty}
    onSave={saveDocumentText} onCancel={() => { editorDirty.current = false; setEditing(false); }} /> : undefined;
  // A workspace check started from the overview goes on to the next chapter with points to look at.
  const nextReviewChapter = (() => {
    if (!section || docReview?.kind !== "evidence" || docReview.sectionId !== section.id) return undefined;
    const chapters = reviewChapters().filter(item=>item.sectionId!==section.id);
    const following = chapters[0];
    if (!following) return undefined;
    const page = session.sections.find(item => item.id === following.sectionId);
    return { label: zh ? `下一章：${page?.wikiDisplayTitle || page?.title || ""}（还有 ${chapters.length} 章）` : `Next chapter: ${page?.wikiDisplayTitle || page?.title || ""} (${chapters.length} left)`,
      onNext: () => { setDocReview({ kind: "evidence", sectionId: following.sectionId, revision: performance.now() }); move(following.sectionId); } };
  })();
  const switchHolder = (point: EvidencePoint, holder: WikiHolder|undefined) => {
    const current = sessionRef.current;
    if (!current || busy) return false;
    const sectionId = sourceSelection?.sectionId ?? point.key.slice(0, point.key.lastIndexOf(":"));
    const savedPage = current.sections.find(item => item.id === sectionId);
    if(!savedPage||savedPage.userEdited||savedPage.origin)return false;
    const refs=new Set(point.references.map(ref=>ref.id));
    const exactOf=(page:FocusSection)=>page.claims?.filter(claim=>(point.claimId && claim.id === point.claimId) || (claim.text===point.claim||claim.formulations?.includes(point.claim))&&claim.evidenceIds.some(id=>refs.has(id)))??[];
    const page=exactOf(savedPage).length?savedPage:restoreWikiSourceNegation(savedPage,current);
    const exact=exactOf(page);
    const bound=exact.length?[]:page.claims?.filter(claim=>claim.unitIds?.length&&claim.unitIds.length===point.unitIds?.length
      && claim.unitIds.every(id=>point.unitIds!.includes(id))&&claim.evidenceIds.some(id=>refs.has(id)))??[];
    const sameQuote=exact.length||bound.length?[]:page.claims?.filter(claim=>claim.quote===point.quote&&claim.evidenceIds.some(id=>refs.has(id)))??[];
    const matching=exact.length?exact:bound.length===1?bound:sameQuote.length===1?sameQuote:[];
    const evidenceIds=current.evidence.filter(ref=>refs.has(ref.id)).map(ref=>ref.id);
    if(!matching.length&&!evidenceIds.length)return false;
    const verdict = holder === "decided" ? "confirmed" as const : holder === "open" ? "open" as const : holder === "earlier" ? "rejected" as const : undefined;
    const changed=holder!==undefined&&(holder!==point.holder||matching.some(claim=>claim.holder!==holder));
    const unitIds = [...new Set(matching.flatMap(claim => claim.unitIds ?? []))];
    const answer={holder,holderMark:Boolean(holder),userDecided:holder==="decided",checked:true};
    const claims=matching.length?page.claims?.map(claim=>matching.includes(claim)?{...claim,...(changed?answer:{checked:true})}:claim)
      : [...page.claims??[],{text:point.claim,quote:point.quote??point.reference.excerpt,evidenceIds,...answer}];
    const next = update({ sections: current.sections.map(item => item.id !== page.id ? item : { ...page, claims }),
      ...(changed&&unitIds.length&&current.wikiKnowledge ? { wikiKnowledge: withDecision(current.wikiKnowledge, unitIds, verdict, undefined, [point.claim], { locallyApplied: true }) } : {}) });
    setSourceSelection(value => value && { ...value, points: value.points?.map(item => item.key === point.key ? { ...item, ...(holder === undefined ? {} : { holder, holderMark: true }), checked: true } : item) });
    if (next?.wikiKnowledge?.draft) {
      readingRefreshAbort.current?.abort();
      const abort = new AbortController();
      readingRefreshAbort.current = abort;
      setReadingRefresh({basis:next,previous:readingSession});
      const timer=window.setTimeout(()=>{
        if(abort.signal.aborted)return;
        const pending=refreshWikiReading(next,abort.signal);
        if(!pending){setReadingRefresh(undefined);return;}
        void pending.then(projection=>{if(!abort.signal.aborted)setReadingRefresh(projection?{basis:next,projection}:undefined);});
      },60);
      abort.signal.addEventListener("abort",()=>window.clearTimeout(timer),{once:true});
    }
    return Boolean(next);
  };
  const moveEvidencePoint = (index: number) => {
    const point = sourceSelection?.points?.[index];
    if (!point) return;
    setFocusedEvidence(point.reference);
    setSourceSelection(current => current && { ...current, references: point.references, quote: point.quote, claim: point.claim, tableTarget: point.tableTarget, pointIndex: index });
  };
  // The full Reader keeps the chapter's evidence order: previous / next evidence, then back to the chapter.
  const readerEvidenceSteps = ((): ReaderEvidenceSteps | undefined => {
    if (!sourceReadingOpen || !focusedEvidence) return undefined;
    const onChapter = () => { setOpenSourceId(undefined); setFocusedEvidence(undefined); setSourceSelection(undefined); setFullSourceReader(false); };
    const chapterLabel = wholeMarkdown ? (zh ? "返回正文" : "Back to document") : (zh ? "返回章节" : "Back to chapter");
    const points = sourceSelection?.points, pointIndex = sourceSelection?.pointIndex;
    if (points && pointIndex !== undefined && points.length > 1) {
      const step = (index: number) => { const point = points[index]; if (!point) return; openEvidence(point.reference, { references: point.references, quote: point.quote, claim: point.claim, tableTarget: point.tableTarget, mode: sourceSelection?.mode, points, pointIndex: index }); if (session.mode === "work") setFullSourceReader(true); };
      return { index: pointIndex, total: points.length, onPrevious: () => step(pointIndex - 1), onNext: () => step(pointIndex + 1), onChapter, chapterLabel };
    }
    const refs = sourceSelection?.references, index = refs?.findIndex(ref => ref.id === focusedEvidence.id) ?? -1;
    if (!refs || refs.length < 2 || index < 0) return undefined;
    return { index, total: refs.length, onPrevious: () => { if (refs[index - 1]) setFocusedEvidence(refs[index - 1]); }, onNext: () => { if (refs[index + 1]) setFocusedEvidence(refs[index + 1]); }, onChapter, chapterLabel };
  })();
    const syncWorkspace = async () => {
    if (!session || syncingWorkspace || busy || editing) return;
    setSyncingWorkspace(true);
    setStatus("");
    try {
      const targetProjectId = projectIdentity(session);
      let nextStatus = workspaceStatus.state === "unconfigured"
        ? await pickWorkspaceRoot(targetProjectId)
        : workspaceStatus.state === "needs_permission"
          ? await ensureWorkspacePermission(targetProjectId)
          : await getWorkspaceRootStatus(targetProjectId);
      if (nextStatus.state === "unconfigured") nextStatus = await pickWorkspaceRoot(targetProjectId);
      else if (nextStatus.state === "needs_permission") nextStatus = await ensureWorkspacePermission(targetProjectId);
      setWorkspaceStatus(nextStatus);
      if (nextStatus.state !== "ready") return;
      await saves.flush();
      const current = sessionRef.current!;
      const result = await syncProjectWorkspace(current, { zh });
      const imageHints = [
        result.imagesExported > 0 ? (zh ? `导出 ${result.imagesExported} 张图片` : `exported ${result.imagesExported} image(s)`) : "",
        result.imagesMissing && result.imagesMissing > 0
          ? (zh ? `${result.imagesMissing} 张图片未下载（可刷新原对话页后重新同步）` : `${result.imagesMissing} image(s) not downloaded (refresh original chat and sync again)`)
          : "",
      ].filter(Boolean);
      const imageSuffix = imageHints.length ? (zh ? `（${imageHints.join(" · ")}）` : ` (${imageHints.join(" · ")})`) : "";
      if (result.incomingDocument && !result.incomingDocument.conflict) {
        const next = await saveAgentMarkdown(current, result.incomingDocument.draft, zh);
        setWorkspaceIncoming(undefined);
        if (next.id !== current.id) adoptDocumentVersion(next);
        await syncProjectWorkspace(next, { zh }).catch(() => undefined);
        setStatus(result.skippedPages.length
          ? (zh ? `已同步工作区并更新正文${imageSuffix}，但跳过了超限网页：${result.skippedPages.join("、")}` : `Synced workspace and updated document${imageSuffix}; skipped oversized pages: ${result.skippedPages.join(", ")}`)
          : (zh ? `本地工作区已同步，项目正文已更新${imageSuffix}。` : `Workspace synced and document updated${imageSuffix}.`));
      } else if (result.incomingDocument) {
        setWorkspaceIncoming(result.incomingDocument);
        setStatus(zh ? `本地工作区的 项目进展.md 与扩展内均有改动，请确认保留哪一版${imageSuffix}。` : `Both disk and in-app 项目进展.md changed. Choose which version to keep${imageSuffix}.`);
      } else {
        setWorkspaceIncoming(undefined);
        setStatus(result.skippedPages.length
          ? (zh ? `工作区已同步${imageSuffix}，但跳过了超限网页：${result.skippedPages.join("、")}` : `Synced${imageSuffix}, skipped oversized pages: ${result.skippedPages.join(", ")}`)
          : (zh ? `本地工作区已同步${imageSuffix}。` : `Local workspace synced${imageSuffix}.`));
      }
    } catch {
      setStatus(zh ? "同步工作区失败，请重试。" : "Workspace sync failed. Try again.");
    } finally {
      setSyncingWorkspace(false);
    }
  };
  return <ProjectKnowledgeActions.Provider value={session.mode==="work"?{save:async update=>{const current=sessionRef.current;if(!current||current.id!==session.id)throw new Error("Project changed");await persistRoute(update(current));},read:move,matter:ref=>{const source=projectMatters(session).find(item=>item.id===ref.id&&item.type===ref.type)?.sources[0];if(source)openEvidence(source);else setSourcesOpen(true);}}:undefined}><WorkspaceEvidenceContext.Provider value={session.mode === "work" ? {open:openEvidence,close:()=>{closeEvidence();setSourcesOpen(false);},active:originalPanelOpen?{...sourceSelection,shown:focusedEvidence}:undefined} : undefined}><div className={`focus-workspace${originalPanelOpen || pendingPanelOpen?" has-original-panel":""}`} data-project-navigation-collapsed={navigationLayout.collapsed || undefined} style={navigationLayout.style}><div ref={readingBaseRef} className="project-reading-base" aria-hidden={sourceReadingOpen || undefined}><ProjectNavigationOpen layout={navigationLayout} zh={zh} navigationId="project-workspace-navigation" /><nav id="project-workspace-navigation" hidden={navigationLayout.collapsed && !mobileNavigation} className={`reading-outline${mobileNavigation?" is-mobile-open":""}`} aria-label={wholeMarkdown ? (zh ? "项目导航" : "Project navigation") : (zh ? "对话章节" : "Conversation chapters")} onClick={event=>{if((event.target as HTMLElement).closest(".outline-item"))setMobileNavigation(false);}} onKeyDown={event=>{if(event.key==="Escape" && window.innerWidth<=760){setMobileNavigation(false);requestAnimationFrame(() => document.getElementById("project-workspace-navigation-open")?.focus());}}}>
    <ProjectNavigationLayout layout={navigationLayout} zh={zh} navigationId="project-workspace-navigation" onCloseMobile={() => setMobileNavigation(false)}>
      <ReaderBackButton onClick={() => { if (!leaveEditor()) return; void saves.flush().catch(() => undefined); onClose(); }} label={zh ? "返回知识库" : "Back to Library"} />
    </ProjectNavigationLayout>
    {wholeMarkdown ? (
      <h2 className="project-nav-title" title={projectName}>
        <button
          type="button"
          className="project-nav-title-btn"
          onClick={() => { if (!leaveEditor()) return; setEditing(false); setLedgerPage(false); setOverview(true); bodyRef.current?.scrollTo?.({ top: 0, behavior: "smooth" }); }}
        >
          {readingTitle(projectName, 40)}
        </button>
      </h2>
    ) : (
      <>
        <h2 title={projectName}>{readingTitle(projectName, 40)}</h2>{projectPicker}
        <button className="outline-item" aria-current={overview && !ledgerPage ? "page" : undefined} onClick={() => { if (!leaveEditor()) return; setEditing(false); setLedgerPage(false); setOverview(true); bodyRef.current?.scrollTo?.({ top: 0 }); }}><LayoutDashboard size={17} aria-hidden="true" /><strong>{session.mode === "work" ? zh ? "文档总览" : "Document overview" : zh ? "阅读总览" : "Reading overview"}</strong></button>
      </>
    )}
    {wholeMarkdown ? <>
    {wholeMarkdownHeadings.length > 0 ? (
      <section className="project-nav-section is-first" aria-label={zh ? "正文目录" : "Document outline"}>
        <div className="project-document-sources-header">
          <h3>{zh ? "正文目录" : "Contents"}</h3>
        </div>
        <div className="project-doc-toc">
          {wholeMarkdownHeadings.map(heading => (
            <button
              key={`${heading.headingIndex}-${heading.title}`}
              type="button"
              className={`project-doc-toc-item depth-${heading.depth}`}
              title={heading.title}
              onClick={() => scrollDocumentHeading(bodyRef.current, heading.title, heading.headingIndex)}
            >
              {heading.title}
            </button>
          ))}
        </div>
      </section>
    ) : null}
    {latestProjectPages.length > 0 ? (
      <section className="project-document-sources project-nav-section" aria-label={zh ? "互动网页" : "Interactive pages"}>
        <div className="project-document-sources-header">
          <h3>{zh ? "互动网页" : "Interactive pages"}</h3>
        </div>
        <div className="project-navigation-list">
          {latestProjectPages.map(({ latest }) => (
            <button
              key={latest.id}
              type="button"
              className="outline-item project-page-nav-item"
              title={`${latest.title}.html`}
              onClick={() => {
                const url = `${chrome.runtime?.getURL?.("atlas.html") ?? location.pathname}#${new URLSearchParams({ page: latest.id })}`;
                window.open(url, "_blank", "noopener");
              }}
            >
              <span className="project-page-badge" aria-hidden="true">HTML</span>
              <strong>{latest.title}</strong>
            </button>
          ))}
        </div>
      </section>
    ) : null}
    <section className="project-document-sources project-nav-section" aria-label={zh ? "对话来源" : "Source conversations"}>
      <div className="project-document-sources-header">
        <h3>{zh ? "对话来源" : "Source conversations"}</h3>
      </div>
      <div className="project-navigation-list">
        <ProjectSourceList ids={agentProjectSourceIds(session)} conversations={conversations} fallbackTitle={id => session.evidence.find(item => item.conversationId === id)?.title} zh={zh} onOpen={id => { if (!leaveEditor()) return; setEditing(false); void saves.flush().catch(() => undefined); setOpenSourceId(id); }} />
        {!agentProjectSourceIds(session).length ? <p>{zh ? "暂无关联对话" : "No linked conversations"}</p> : null}
      </div>
    </section></> : <>
    {session.mode === "work" && session.wikiKnowledge?.organization ? <button className="outline-item" aria-current={overview && ledgerPage ? "page" : undefined} onClick={() => { if (!leaveEditor()) return; setEditing(false); closeEvidence(); setLedgerPage(true); setOverview(true); bodyRef.current?.scrollTo?.({ top: 0 }); }}><BookMarked size={17} aria-hidden="true" /><strong>{zh ? "知识点账本" : "Knowledge ledger"}</strong></button> : null}
    <div className="project-navigation-tabs" role="tablist" aria-label={zh ? "项目目录" : "Project navigation"} onKeyDown={event => { if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return; event.preventDefault(); const next = event.key === "Home" ? "chapters" : event.key === "End" ? "sources" : navigationTab === "chapters" ? "sources" : "chapters"; setNavigationTab(next); event.currentTarget.querySelector<HTMLButtonElement>(`#project-${next}-tab`)?.focus(); }}>
      <button type="button" role="tab" id="project-chapters-tab" tabIndex={navigationTab === "chapters" ? 0 : -1} aria-controls="project-navigation-list" aria-selected={navigationTab === "chapters"} onClick={() => setNavigationTab("chapters")}>{zh ? "章节" : "Chapters"}</button>
      <button type="button" role="tab" id="project-sources-tab" tabIndex={navigationTab === "sources" ? 0 : -1} aria-controls="project-navigation-list" aria-selected={navigationTab === "sources"} onClick={() => setNavigationTab("sources")}>{zh ? "来源" : "Sources"}<small>{session.sourceConversationIds.length}</small></button>
    </div>
    <div id="project-navigation-list" role="tabpanel" aria-labelledby={navigationTab === "chapters" ? "project-chapters-tab" : "project-sources-tab"} className="project-navigation-list">
      {navigationTab === "chapters" ? session.mode === "work" ? <ProjectWikiNavigation key={session.id} session={readingSession} activeId={!overview ? section?.id : undefined} zh={zh} onRead={move} onPrefetch={prefetchChapter} adjusting={wikiAdjusting} onDone={() => setWikiAdjusting(false)} onCollapse={(group, collapsed) => update({ wikiCollapsedGroups: { ...sessionRef.current?.wikiCollapsedGroups, [group]: collapsed } })} onEdit={saveWikiPage} onMove={saveWikiOrder} onCreateGroup={saveWikiGroup} disabled={busy||editing} onDropPage={dropWikiPage} /> : session.sections.map((item, index) => <button key={item.id} className="outline-item" aria-current={!overview && item.id === section?.id ? "step" : undefined} onClick={() => move(item.id)}><span>{session.mode === "work" ? index + 1 : session.completedSectionIds.includes(item.id) ? "✓" : session.reviewNeeds?.[item.id] ? "?" : index + 1}</span><strong>{item.title}{session.mode !== "work" && session.reviewNeeds?.[item.id] ? <small className="outline-review-need">{zh ? "待复习" : "Revisit"} · {session.reviewNeeds[item.id]}</small> : null}</strong></button>) : <ProjectSourceList ids={agentProjectSourceIds(session)} conversations={conversations} fallbackTitle={id => session.evidence.find(item => item.conversationId === id)?.title} zh={zh} onOpen={id => { void saves.flush().catch(() => undefined); setOpenSourceId(id); }} />}
    </div>
    {navigationTab === "sources" && session.mode === "work" ? <div className="project-source-management"><button type="button" className="outline-item project-add-source-button" disabled={busy} onClick={() => setSourcePickerOpen(true)}><Plus size={15} aria-hidden="true" /><strong>{zh ? "添加对话" : "Add conversations"}</strong></button></div> : null}
    </>}
    {session.mode !== "work" ? <ReaderProgress zh={zh} completed={session.completedSectionIds.length} total={session.sections.length} work={false} /> : null}
    </nav>
    <div className={`focus-reader-main${sourcesOpen ? " has-utility-panel" : ""}`}>
    <div className="focus-reader-toolbar"><ProjectNavigationOpen layout={navigationLayout} zh={zh} navigationId="project-workspace-navigation" mobile onOpenMobile={() => setMobileNavigation(true)} /><div className="focus-reader-location">{renamingProject ? projectRenameForm : wholeMarkdown ? null : <><span>{(space || optimisticName || session.mode === "work" ? projectName : zh ? session.sourceConversationIds.length > 1 ? "跨对话回顾" : "对话回顾" : session.sourceConversationIds.length > 1 ? "Cross-conversation review" : "Conversation review")}</span>{session.mode === "work" ? <><span className="focus-reader-crumb" aria-hidden="true">/</span><small className="focus-reader-subpage">{overview ? ledgerPage ? (zh ? "知识点账本" : "Knowledge ledger") : (zh ? "文档总览" : "Overview") : section?.wikiDisplayTitle || section?.title || ""}</small></> : null}</>}{section && !overview && session.mode !== "work" ? <small>{zh ? `第 ${position + 1}/${session.sections.length} 节 · 待理解 ${Math.max(0, session.sections.length - session.completedSectionIds.length)} 节` : `Section ${position + 1}/${session.sections.length} · ${Math.max(0, session.sections.length - session.completedSectionIds.length)} left to understand`}</small> : null}</div><div className={`focus-reader-toolbar-actions${session.mode === "work" ? " project-document-actions" : ""}`}>{section && !overview && session.mode !== "work" ? <button type="button" disabled={busy || session.completedSectionIds.includes(section.id)} onClick={complete}>{session.completedSectionIds.includes(section.id) ? zh ? "已理解" : "Reviewed" : zh ? "标记已理解" : "Mark understood"}</button> : null}{!renamingProject && !session.canvasId ? <button type="button" className="primary" disabled={busy} onClick={() => void attach()}><Save size={14} aria-hidden="true" /><span>{zh ? "保存项目" : "Save project"}</span></button> : null}{wholeMarkdown && workspaceStatus.state !== "unsupported" ? <button type="button" className="workspace-sync-btn" disabled={busy || editing || renamingProject || syncingWorkspace} onClick={() => void syncWorkspace()}><RefreshCw size={13} className={syncingWorkspace ? "spin" : undefined} aria-hidden="true" /><span>{syncingWorkspace ? (zh ? "同步中…" : "Syncing…") : workspaceStatus.state === "unconfigured" ? (zh ? "选择工作目录" : "Link folder") : (zh ? "同步工作区" : "Sync workspace")}</span></button> : null}{session.mode === "work" && !wholeMarkdown ? <button type="button" disabled={busy || editing || renamingProject} onClick={() => setAgentMarkdownOpen(true)}><Upload size={14} aria-hidden="true" /><span>{importedMarkdown ? (zh ? "更新 MD" : "Update MD") : (zh ? "导入 Markdown" : "Import Markdown")}</span></button> : null}{session.mode === "work" && !wholeMarkdown ? <button type="button" disabled={busy || editing && !section} onClick={() => void exportProject()} title={zh ? "导出项目" : "Export project"} aria-label={zh ? "导出" : "Export"}><Download size={14} aria-hidden="true" /><span>{zh ? "导出" : "Export"}</span></button> : null}<ReaderMoreMenu iconOnly={session.mode==="work"} flat={session.mode==="work"} zh={zh} sourcesLabel={zh ? overview ? "项目来源" : "本章来源" : overview ? "Project sources" : "Chapter sources"} onSources={session.mode==="work"?undefined:() => setSourcesOpen(true)} edits={[
      ...(wholeMarkdown && !importedMarkdown ? [{ label: zh ? "导入 Markdown" : "Import Markdown", icon: Upload, disabled: busy || editing || renamingProject, run: () => setAgentMarkdownOpen(true) }] : []),
      ...projectNameActions,
      ...(!wholeMarkdown && section && session.mode === "work" ? [{ label: zh ? "调整目录" : "Edit directory", icon: ListTree, title: zh ? "在本地调整章节顺序、标题与分组，不调用模型" : "Reorder, rename and group chapters locally, without model calls", disabled: busy, run: () => { setNavigationTab("chapters"); setWikiAdjusting(true); navigationLayout.update({ collapsed: false }); setMobileNavigation(true); } }] : []),
      ...(session.mode!=="work" && !overview ? [{ label: editing ? zh ? "完成编辑" : "Done editing" : zh ? "编辑本节" : "Edit this section", disabled: busy, run: () => { if(editing)void finishChapterEdit();else startEditing(); } }] : []),
    ]} checks={[
      ...(!wholeMarkdown && session.mode === "work" && previousVersion ? [{ label: zh ? "和上一版对比" : "Compare with previous version", icon: GitCompareArrows, disabled: busy || editing, run: () => setVersionComparison(true) }] : []),
    ]} danger={deleteActions} /></div></div>
    <main className={`focus-reading-body${!wholeMarkdown && section && !overview ? " is-chapter-view" : ""}`} ref={bodyRef}><div className="reader-content">
      <div className="project-reading-document">
      {projectSaveError ? <p className="project-save-error" role="alert">{projectSaveError} <button type="button" disabled={busy} onClick={() => void (renamingProject ? renameProject() : attach())}>{zh ? "重试保存" : "Retry save"}</button></p> : null}
      {sidecarVersion && onOpenSession ? <div className="project-analysis-running">
        <span role="status">{zh ? "侧边栏已保存新版本" : "The sidebar saved a new version"}</span>
        <button type="button" disabled={busy||editing} onClick={async () => {
          try {
            await saves.flush();
            const sameChapter = !overview && section && sidecarVersion.sections.find(item => item.id === section.id);
            onOpenSession(sidecarVersion.id, sameChapter ? sameChapter.id : undefined, sameChapter ? Boolean(sameChapter.continuationLoose) : false);
          } catch { setStatus(zh ? "保存失败，请重试后切换版本。" : "Save failed. Retry before switching versions."); }
        }}>{zh ? "查看最新版" : "Open latest version"}</button>
      </div> : null}


      {wholeMarkdown ? <>
        {workspaceIncoming && !editing ? <div className="project-draft-banner" role="status">
          <div className="project-draft-banner-copy">
            <Sparkles size={15} aria-hidden="true" />
            <span>{workspaceIncoming.conflict
              ? (zh ? "本地工作区的 项目进展.md 与扩展内均有改动，请选择以哪份为准。" : "Both disk and in-app 项目进展.md changed. Choose which copy to keep.")
              : (zh ? "检测到本地工作区的 项目进展.md 已更新，确认后更新为当前正文。" : "Updated 项目进展.md detected in local workspace. Adopt as the current document?")}</span>
          </div>
          <div className="project-draft-banner-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void (async () => {
              await saves.flush();
              const current = sessionRef.current!;
              const next = await saveAgentMarkdown(current, workspaceIncoming.draft, zh);
              setWorkspaceIncoming(undefined);
              if (next.id !== current.id) adoptDocumentVersion(next);
              await syncProjectWorkspace(next, { zh }).catch(() => undefined);
              setStatus(zh ? "已采用本地工作区的最新项目进展。" : "Adopted updated 项目进展.md from workspace.");
            })()}>{zh ? "采用这版" : "Adopt version"}</button>
            {workspaceIncoming.conflict ? (
              <button type="button" disabled={busy || syncingWorkspace} onClick={() => void (async () => {
                setSyncingWorkspace(true);
                try {
                  await saves.flush();
                  await syncProjectWorkspace(sessionRef.current!, { zh, pushDocument: true, expectedDocumentHash: workspaceIncoming.hash });
                  setWorkspaceIncoming(undefined);
                  setStatus(zh ? "已用扩展内正文覆盖本地工作区的 项目进展.md。" : "Overwrote disk 项目进展.md with the in-app version.");
                } catch {
                  setStatus(zh ? "预览后磁盘文件又有改动，请重新同步后再确认。" : "Disk file changed after preview. Sync again first.");
                } finally {
                  setSyncingWorkspace(false);
                }
              })()}>{zh ? "用扩展版覆盖磁盘" : "Overwrite disk"}</button>
            ) : null}
            <button type="button" disabled={busy} onClick={() => setWorkspaceIncoming(undefined)}>{zh ? "忽略" : "Dismiss"}</button>
          </div>
        </div> : null}
        <ProjectMarkdownDocument session={session} projectName={projectName} zh={zh} scrollRef={bodyRef} editor={documentEditor} disabled={busy}
        onEdit={() => { closeEvidence(); startEditing(); }} onImport={() => setAgentMarkdownOpen(true)} onLocate={openEvidence} /></> : !section || !readingSection ? <article className="document-overview" aria-label={zh ? "文档总览" : "Document overview"}>
        <header className="document-overview-heading wiki-document-heading">
          <div className="wiki-document-location"><span>{zh ? "文档总览" : "Overview"}</span></div>
          <h1>{projectName}</h1>
        </header>
        {editing && session.mode === "work"
          ? <ChapterTextEditor title="" body="" zh={zh} saveRef={editorSave} onDirty={markEditorDirty} onSave={saveFirstChapter}
              onCancel={() => { editorDirty.current = false; setEditing(false); }} />
          : <section className="project-empty-state">
              <span className="project-empty-icon"><FileText size={21} aria-hidden="true" /></span>
              <div className="project-empty-copy">
                <h2>{zh ? "文档还没有章节" : "No chapters yet"}</h2>
                <p>{zh ? "导入整理后的 Markdown，或手动写下第一章。" : "Import Markdown or write the first chapter."}</p>
              </div>
              <div className="project-empty-actions">
                {session.mode === "work" && <button type="button" disabled={busy} onClick={() => setAgentMarkdownOpen(true)}>{zh ? "导入总结" : "Import summary"}</button>}
                {session.mode === "work" && <button type="button" className="primary" disabled={busy} onClick={() => startEditing()}><Plus size={15} aria-hidden="true" />{zh ? "新建章节" : "New chapter"}</button>}
              </div>
            </section>}
      </article> : overview ? ledgerPage && session.mode === "work" && session.wikiKnowledge?.organization ? <KnowledgeLedger session={session} pageReading={wikiPages} zh={zh} onLocate={openEvidence}/> : <DocumentOverview reviewSession={session} reviewPending={pendingEvidenceItems.length ? { count: pendingEvidenceItems.filter(item => !item.omitted).length, open: pendingPanelOpen, toggle: togglePendingEvidence } : undefined} onReview={session.mode === "work" ? startReview : undefined} onRename={name=>{setSpaceName(name);setRenamingProject(true);}} title={projectName} key={session.id} session={wikiPages === undefined ? readingSession : session} pageReading={wikiPages} zh={zh} onLocate={openEvidence} onRead={move} onBeginEdit={closeEvidence} onMaintain={session.mode === "work" ? async projectMaintenance => { const current = sessionRef.current; if (current) await persistRoute({ ...current, projectMaintenance, updatedAt: Date.now() }); } : undefined}/> : <>
      <WikiDocument scrollRef={bodyRef} issue={currentIssue&&currentIssue.sectionId===section.id?{issue:currentIssue,index:reviewIssues.indexOf(currentIssue),total:reviewIssues.length}:undefined} onIssueStep={stepIssue} onIssueClose={()=>setDocReview(undefined)} autoReview={docReview?.kind==="evidence"&&docReview.sectionId===section.id&&!docReview.opened?docReview.revision:undefined} onAutoReviewed={()=>setDocReview(value=>value?.kind==="evidence"?{...value,opened:true}:value)} headingTarget={wikiHeadingTarget?.id===section.id?wikiHeadingTarget:undefined} section={readingSection} session={readingSession} readingProjection={prepared?.projection} zh={zh} updatedConversationIds={changes.filter(change => change.added || change.changed || change.removed || change.reordered).map(change => change.conversationId)} editor={chapterEditor} onEdit={target=>{setFocusedEvidence(undefined);setSourceSelection(undefined);startEditing(target);}} onLocate={openEvidence} onCurrent={() => setOverview(true)} />


      {session.mode !== "work" && session.completedSectionIds.length === session.sections.length ? <section className="focus-completed"><strong>{zh ? "本次阅读已完成" : "Review complete"}</strong></section> : null}
      </>}

      {status ? <div className="reader-save-status"><small role="status">{status}</small>{status.includes("失败") || status.startsWith("Save failed") ? <button onClick={() => void persist(session).catch(() => undefined)}>{zh ? "重试保存" : "Retry save"}</button> : null}</div> : null}
      </div>
    </div></main>
    {sourcesOpen ? <aside className="reader-utility-panel" aria-label={zh ? overview ? "项目来源" : "本章来源" : overview ? "Project sources" : "Chapter sources"} onKeyDown={event => { if (event.key === "Escape") { setSourcesOpen(false); event.stopPropagation(); } }}>
      <header><h2>{zh ? overview ? "项目来源" : "本章来源" : overview ? "Project sources" : "Chapter sources"}</h2><button ref={sourcesCloseRef} type="button" aria-label={zh ? "关闭来源" : "Close sources"} onClick={() => setSourcesOpen(false)}><X size={18} /></button></header>
      <ChapterSources session={session} refs={overview ? session.evidence : sources} conversations={conversations} zh={zh} onLocate={openEvidence} />
    </aside> : null}
    </div>
    </div>
    {exportOpen && !wholeMarkdown ? <Suspense fallback={null}><ProjectExportDialog session={projectName === session.title ? session : { ...session, title: projectName }} zh={zh} onClose={()=>setExportOpen(false)}/></Suspense> : null}
    {versionComparison && previousVersion && <ProjectVersionComparison previous={previousVersion} current={session} zh={zh} onClose={() => setVersionComparison(false)}/>}
    {agentMarkdownOpen ? <Suspense fallback={null}><AgentMarkdownDialog project={session} updating={importedMarkdown} zh={zh}
      onClose={() => setAgentMarkdownOpen(false)} onImport={async draft => {
        await saves.flush();
        const current = sessionRef.current!;
        const next = await saveAgentMarkdown(current, draft, zh);
        if (next.id === current.id) throw new Error(zh ? "当前已是这份 Markdown。" : "This Markdown is already current.");
        setAgentMarkdownOpen(false);
        adoptDocumentVersion(next);
      }} /></Suspense> : null}
    {sourcePickerOpen ? <ProjectSourcePicker conversations={conversations} existingIds={agentProjectSourceIds(session)}
      suggestedIds={[]} zh={zh} onClose={() => setSourcePickerOpen(false)} onConfirm={ids => {
        setSourcePickerOpen(false);
        void saves.flush().then(async () => {
          const current = sessionRef.current!;
          const next = await linkConversationsToProject(current.id, ids);
          saves.adoptPersisted(next);
          sessionRef.current = next;
          setSession(next);
          onSaved(next);
          if (next.id !== current.id) onOpenSession?.(next.id);
        }).catch(() => setStatus(zh ? "添加对话失败，请重试。" : "Could not add conversations. Try again."));
      }} /> : null}

    {pendingPanelOpen && pendingEvidenceReview ? <WikiEvidenceReviewQueue items={pendingEvidenceItems} session={session} zh={zh}
      selectedId={pendingEvidenceReview.selectedId} onStep={selectedId => setPendingEvidenceReview({ ...pendingEvidenceReview, selectedId })}
      onOmit={omitWikiEvidence} onClose={closePendingEvidence} onReader={reference => {
        setFocusedEvidence(reference);
        setFullSourceReader(true);
      }} onReadWritten={pendingEvidenceReview.readWritten ? () => {
        setPendingEvidenceReview(undefined);
        pendingEvidenceReview.readWritten?.();
      } : undefined}/> : null}
    {originalPanelOpen && focusedEvidence ? (wholeMarkdown ? (
      <MarkdownEvidenceDrawer
        session={sourcePanelSession}
        reference={focusedEvidence}
        conversationTitle={sourceConversation?.title}
        points={sourceSelection?.points}
        pointIndex={sourceSelection?.pointIndex}
        claim={sourceSelection?.claim}
        zh={zh}
        onPoint={moveEvidencePoint}
        onClose={closeEvidence}
        onReader={() => setFullSourceReader(true)}
      />
    ) : (
      <WorkspaceSourcePanel conversationTitle={sourceConversation?.title} session={sourcePanelSession} reference={focusedEvidence} references={sourceSelection?.references} sectionId={sourceSelection?.sectionId} quote={sourceSelection?.quote} sourcePassages={sourceSelection?.sourcePassages} tableTarget={sourceSelection?.tableTarget} claim={sourceSelection?.claim} points={sourceSelection?.points} pointIndex={sourceSelection?.pointIndex} onPoint={moveEvidencePoint} zh={zh} onSelect={ref=>{setFocusedEvidence(ref);}} onClose={closeEvidence} onReader={()=>setFullSourceReader(true)} onHolder={overview?undefined:switchHolder} next={nextReviewChapter} mode={sourceSelection?.mode} locationRevision={sourceSelection?.locationRevision} onEditClaim={point=>{setFocusedEvidence(undefined);setSourceSelection(undefined);startEditing(point.attention?.claimExcerpt??point.claim);}} />
    )) : null}
    
    {sourceReadingOpen && sourceConversation ? <div ref={sourceOverlayRef} tabIndex={-1} className="project-source-reader" role="region" aria-label={zh ? "原文阅读" : "Original discussion reader"} onKeyDown={event => { if (event.key === "Escape") { closeSourceReading(); event.stopPropagation(); } }}><Suspense fallback={<p role="status">{zh ? "读取对话…" : "Loading conversation…"}</p>}><FocusSourceReader key={sourceConversation.id} conversation={sourceConversation} session={session} zh={zh} targetMessageId={focusedEvidence?.messageId} targetExcerpt={focusedEvidence?.excerpt} sourceVersionId={focusedEvidence?.sourceVersionId} onBack={closeSourceReading} evidenceSteps={readerEvidenceSteps} /></Suspense></div> : null}
    {sourceReadingOpen && !sourceConversation ? <div ref={sourceOverlayRef} tabIndex={-1} role="complementary" onKeyDown={event => { if (event.key === "Escape") { closeSourceReading(); event.stopPropagation(); } }} className="focus-context-panel" aria-label={zh ? "当时的问题与上下文" : "Original question and context"}><div className="focus-context-header"><ReaderBackButton onClick={closeSourceReading} label={zh ? "返回阅读原位置" : "Back to Brief / reading"} /><strong>{focusedEvidence?.title}</strong></div>{focusedEvidence ? <FocusDiscussion key={focusedEvidence.id} evidence={[focusedEvidence]} focusMessageId={focusedEvidence.messageId} focusExcerpt={focusedEvidence.excerpt} zh={zh} /> : <p>{zh ? "该来源已不在本地。" : "This source is no longer available locally."}</p>}</div> : null}
  </div></WorkspaceEvidenceContext.Provider></ProjectKnowledgeActions.Provider>;
}
