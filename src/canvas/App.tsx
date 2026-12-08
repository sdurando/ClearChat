import { NativeImportDialog } from "./components/NativeImportDialog";
import { parseMessageSourceRange,parseReaderSearchContext,readerSearchContext,type MessageSourceRange,type ReaderSearchContext } from "../shared/message-location";
import { deleteProject,restoreProject,listDeletedProjects,isDeletedProject,emptyProjectTrash } from "../storage/project-deletion";
import { observeMessageSearchEvents } from "../search/message-search-events";
import { lazy,startTransition,Suspense,useCallback,useEffect,useMemo,useRef,useState } from "react";
import type { AtlasMessage } from "../shared/messages";
import { OVERVIEW_CANVAS_ID } from "../shared/constants";
import type { AtlasCanvas,CanvasCard,Conversation,ConversationMessage,ImportJob,MessageAnchor } from "../shared/types";
import { getAnchorsByIds } from "../storage/anchors";
import { listCanvases,renameCanvas as renameCanvasRecord,saveReadingPath } from "../storage/canvases";
import { getConversation,listConversations } from "../storage/conversations";
import { getMessagesForConversation,invalidateStoredMessageSearchIndex } from "../storage/messages";
import { isCurrentHydrationComplete } from "../sync/import-state";
import { NewCardDialog } from "./components/NewCardDialog";
import { TopBar,type CanvasMode,type PrimaryView } from "./components/TopBar";
import { BackgroundSyncStatus } from "./components/BackgroundSyncStatus";
import { ReaderToolbarProvider } from "./components/ReaderToolbar";
import { MapSidebar } from "./components/MapSidebar";
import { PanelBoundary } from "./components/PanelBoundary";
import { useCanvasHistory } from "./hooks/useCanvasHistory";
import { createTopicFromConversation } from "./global-attachments";
import { usePreferences } from "./preferences";
import { readerNeighbors,relatedKnowledge } from "./reader-path";
import { invalidateReaderMessages,readerMessages } from "./reader-message-cache";
import { useReadingHistory } from "./hooks/useReadingHistory";
import { useImportCommands } from "./hooks/useImportCommands";
import { useAgentUpdates } from "./hooks/useAgentUpdates";
import type { FocusSession } from "../shared/focus-session";
import { listDeletedFocusSessions,listFocusSessions,setFocusSessionDeleted } from "../storage/focus-sessions";
import { ReviewHome } from "./components/ReviewHome";
import { projectReader } from "../storage/project-reader";
import { getDatabase } from "../storage/db";
import { useStableCallback } from "./hooks/useStableCallback";
import { recommendedReadingPath } from "./reader-path";
import { reconcileConversations } from "./conversation-refresh";
const SettingsPanel = lazy(() => import("./components/SettingsPanel").then((module) => ({ default: module.SettingsPanel })));

const FlowProvider = lazy(() => import("./components/FlowProvider"));
const GlobalCanvas = lazy(() => import("./views/GlobalCanvas").then((module) => ({ default: module.GlobalCanvas })));

const ReadingSession = lazy(() => import("./components/ReadingSession").then((module) => ({ default: module.ReadingSession })));
const OriginalReader = lazy(() => import("./components/OriginalReader").then((module) => ({ default: module.OriginalReader })));
const loadFocusWorkspace=()=>import("./components/FocusWorkspace").then(module=>({default:module.FocusWorkspace}));
const FocusWorkspace = lazy(loadFocusWorkspace);
const ProjectPageViewer = lazy(() => import("./components/ProjectPageViewer").then(module => ({ default: module.ProjectPageViewer })));

function AtlasApp() {
  const [standalonePageId, setStandalonePageId] = useState<string | null>(() => new URLSearchParams(location.hash.slice(1)).get("page"));
  useEffect(() => {
    const syncPageHash = () => setStandalonePageId(new URLSearchParams(location.hash.slice(1)).get("page"));
    window.addEventListener("hashchange", syncPageHash);
    return () => window.removeEventListener("hashchange", syncPageHash);
  }, []);
  const { locale, t } = usePreferences();
  const [canvases, setCanvases] = useState<AtlasCanvas[]>([]);
  const [deletedProjects, setDeletedProjects] = useState<AtlasCanvas[]>([]);
  const [deletedVersions, setDeletedVersions] = useState<FocusSession[]>([]);
  const deletedProjectIds = useRef(new Set<string>());
  useEffect(() => { deletedProjectIds.current = new Set(deletedProjects.map(project => project.id)); }, [deletedProjects]);
  const [activeCanvasId, setActiveCanvasId] = useState(OVERVIEW_CANVAS_ID);
  const [view, setView] = useState<PrimaryView>("canvas");
  const viewRef = useRef(view);
  viewRef.current = view;
  const [structureView, setStructureView] = useState(false);
  const history = useCanvasHistory(activeCanvasId, view === "canvas" && activeCanvasId !== OVERVIEW_CANVAS_ID);
  const [focusSessions, setFocusSessions] = useState<FocusSession[]>([]);
  const [searchChapter, setSearchChapter] = useState<{ sessionId: string; sectionId: string; note: boolean; nonce: number }>();
  const [syncSelectedIds, setSyncSelectedIds] = useState<Set<string>>(() => {
    try { const saved: unknown = JSON.parse(localStorage.getItem("atlas-workbench-selected-conversations") ?? "[]"); return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []); } catch { return new Set(); }
  });
  const projectOpenRevision = useRef(0);
  const [projectOpening, setProjectOpening] = useState(false);
  useEffect(() => { try { localStorage.setItem("atlas-workbench-selected-conversations", JSON.stringify([...syncSelectedIds])); } catch { /* Sync selection is optional. */ } }, [syncSelectedIds]);
  const [focusSessionId, setFocusSessionId] = useState<string>();
  useEffect(() => { void listFocusSessions().then(setFocusSessions).catch(() => undefined); }, []);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [newCardOpen, setNewCardOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [capturedConversations, setCapturedConversations] = useState<Conversation[]>([]);
  const conversationRefreshInFlight = useRef(false);
  const conversationRefreshQueued = useRef(false);
  const conversationRefreshTimer = useRef<number | null>(null);
  const importProgressTimer = useRef<number | null>(null);
  const pendingImportProgress = useRef<ImportJob | null>(null);
  const messageRequestId = useRef(0);
  const selectedConversationRef = useRef<string | null>(null);
  const importedCacheVersion = useRef({ sessionId: "", persistedIds: new Set<string>(), pendingIds: new Set<string>() });
  const prioritizedCanvasIds = useRef(new Set<string>());
  const [conversationsReady, setConversationsReady] = useState(false);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [conversationMessages, setConversationMessages] = useState<ConversationMessage[]>([]);
  const [conversationFocusRequest, setConversationFocusRequest] = useState<{ message: ConversationMessage; nonce: number; excerpt?: string; sourceRange?: MessageSourceRange; search?:ReaderSearchContext } | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [messageLoadError, setMessageLoadError] = useState<string>();
  const [globalMode, setGlobalMode] = useState<CanvasMode>("browse");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<"workspace" | "data">("workspace");
  const [sourcePickerRequest, setSourcePickerRequest] = useState<{ topicId: string; nonce: number } | null>(null);
  const [sourceFocusRequest, setSourceFocusRequest] = useState<{ topicId: string; nonce: number } | null>(null);
  const [detailAnchors, setDetailAnchors] = useState<MessageAnchor[]>([]);
  const readingHistory = useReadingHistory();
  const [readerTargetMessageId, setReaderTargetMessageId] = useState<string | undefined>();

  const openSettings = useCallback((tab: "workspace" | "data" = "workspace") => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, []);
  useEffect(() => {
    const linked = () => { if (new URLSearchParams(location.hash.slice(1)).get("settings")) openSettings("workspace"); };
    const listener = (message: AtlasMessage) => { if (message.type === "ATLAS_FOCUS_AI_SETTINGS") openSettings("workspace"); };
    linked(); window.addEventListener("hashchange", linked);
    if (typeof chrome !== "undefined" && chrome.runtime?.id) chrome.runtime.onMessage.addListener(listener);
    return () => { window.removeEventListener("hashchange", linked); if (typeof chrome !== "undefined" && chrome.runtime?.id) chrome.runtime.onMessage.removeListener(listener); };
  }, [openSettings]);

  const selectedCard = useMemo(() => history.cards.find((card) => card.id === selectedCardId && card.canvasId === activeCanvasId) ?? null, [history.cards, selectedCardId, activeCanvasId]);
  const selectedAnchorIds = selectedCard?.anchorIds;
  useEffect(() => {
    let live = true;
    if (!selectedCardId || !selectedAnchorIds?.length) return;
    void getAnchorsByIds(selectedAnchorIds.filter((id) => !id.startsWith(`${selectedCardId}-anchor-`)))
      .then((anchors) => { if (live) setDetailAnchors(anchors); })
      .catch(() => { if (live) setDetailAnchors([]); });
    return () => { live = false; };
  }, [selectedCardId, selectedAnchorIds]);
  const visibleDetailAnchors = useMemo(() => selectedCardId && selectedAnchorIds?.length ? detailAnchors.filter((anchor) => selectedAnchorIds.includes(anchor.id)) : [], [selectedCardId, selectedAnchorIds, detailAnchors]);

  const flash = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 2200);
  }, []);

  const refreshCapturedConversations = useCallback(() => {
    if (conversationRefreshInFlight.current) { conversationRefreshQueued.current = true; return; }
    const run = () => {
      conversationRefreshInFlight.current = true;
      void listConversations().then((items) => {
        startTransition(() => setCapturedConversations((current) => reconcileConversations(current, items)));
      }).catch(() => undefined).finally(() => {
        conversationRefreshInFlight.current = false;
        setConversationsReady(true);
        if (conversationRefreshQueued.current) { conversationRefreshQueued.current = false; run(); }
      });
    };
    run();
  }, []);
  const { importJob, setImportJob, importSource, setImportSource, fileImporting, commandImport, commandHydrate, openChatGPTForImport, pauseImport, resumeImport, importZip, importChoices, chooseImportSources, closeImportChoices } = useImportCommands({ flash, refreshConversations: refreshCapturedConversations });
  const importWorkbenchFile = (file: File) => {
    void importZip(file).then((ids) => {
      if (ids.length) flash(locale === "zh-CN" ? `已导入 ${ids.length} 条，请勾选本次使用的对话。` : `${ids.length} imported. Choose conversations for this task.`);
    });
  };

  const refreshCanvases = useCallback(() => {
    void listCanvases().then(setCanvases).catch(() => undefined);
    void listDeletedProjects().then(setDeletedProjects).catch(() => undefined);
    void listDeletedFocusSessions().then(setDeletedVersions).catch(() => undefined);
  }, []);

  const selectConversation = useCallback((id: string, entry: "map" | "reader" = "map") => {
    setStructureView(false);
    
    
    if (entry === "map") setConversationFocusRequest(null);
    setFocusSessionId(undefined);
    selectedConversationRef.current = id;
    const requestId = ++messageRequestId.current;
    setSelectedConversationId(id);
    setLoadingMessages(true);
    setMessageLoadError(undefined);
    setConversationMessages([]);
    void readerMessages(id)
      .then((messages) => { if (requestId === messageRequestId.current && selectedConversationRef.current === id) setConversationMessages(messages); })
      .catch((error: unknown) => { if (requestId === messageRequestId.current && selectedConversationRef.current === id) { setConversationMessages([]); setMessageLoadError(error instanceof Error ? error.message : String(error)); } })
      .finally(() => { if (requestId === messageRequestId.current && selectedConversationRef.current === id) setLoadingMessages(false); });
  }, []);

  const refreshConversationMessages = useCallback((id: string) => {
    const requestId = ++messageRequestId.current;
    void getMessagesForConversation(id).then((messages) => {
      if (requestId !== messageRequestId.current || selectedConversationRef.current !== id) return;
      setMessageLoadError(undefined);
      setConversationMessages((current) => {
        const byId = new Map(current.map((message) => [message.id, message]));
        const next = messages.map((message) => {
          const previous = byId.get(message.id);
          return previous && previous.content === message.content && previous.contentHash === message.contentHash && previous.role === message.role && previous.messageIndex === message.messageIndex && previous.contentKind === message.contentKind && JSON.stringify(previous.uiParts) === JSON.stringify(message.uiParts) && JSON.stringify(previous.imageSources) === JSON.stringify(message.imageSources) ? previous : message;
        });
        return next.length === current.length && next.every((message, index) => message === current[index]) ? current : next;
      });
    }).catch((error: unknown) => { if (requestId === messageRequestId.current && selectedConversationRef.current === id) setMessageLoadError(error instanceof Error ? error.message : String(error)); }).finally(() => { if (requestId === messageRequestId.current && selectedConversationRef.current === id) setLoadingMessages(false); });
  }, []);

  const openSidecarConversation = useCallback(async (id: string, messageId?: string, sourceRange?: MessageSourceRange, search?: ReaderSearchContext) => {
    const conversation = await getConversation(id).catch(() => undefined);
    if (conversation && isCurrentHydrationComplete(conversation)) {
      setView("conversations");
      selectConversation(id);
      if (messageId) {
        const db = await getDatabase();
        const target = (await db.getAllFromIndex("messages", "by-conversation", id)).find(item => item.id === messageId || item.platformMessageId === messageId);
        if (target && selectedConversationRef.current === id) setConversationFocusRequest({ message: target, sourceRange, search: search && { ...search, hits: search.hits.map(hit => hit.messageId === messageId ? { ...hit, messageId: target.id } : hit) }, nonce: Date.now() });
      }
      return;
    }
    // The Sidecar can open ChatAtlas before this conversation has been imported.
    // Keep the user in the workbench, where the source can be synced first.
    selectedConversationRef.current = null;
    messageRequestId.current++;
    setSelectedConversationId(null);
    setConversationMessages([]);
    setConversationFocusRequest(null);
    setStructureView(false);
    setActiveCanvasId(OVERVIEW_CANVAS_ID);
    setView("canvas");
    setSourcesRequest(Date.now());
    if (conversation) setSyncSelectedIds((current) => new Set([...current, id]));
    if (typeof chrome !== "undefined" && chrome.runtime?.id) {
      void chrome.runtime.sendMessage({ type: "ATLAS_IMPORT_PRIORITY", conversationId: id } satisfies AtlasMessage).catch(() => undefined);
    }
  }, [selectConversation]);

  useEffect(() => {
    const openLinkedConversation = () => {
      const params = new URLSearchParams(window.location.hash.slice(1)), id = params.get("conversation");
      if (id) void openSidecarConversation(id, params.get("message") ?? undefined, parseMessageSourceRange(params.get("location")), parseReaderSearchContext(params.get("search")));
    };
    openLinkedConversation();
    window.addEventListener("hashchange", openLinkedConversation);
    return () => window.removeEventListener("hashchange", openLinkedConversation);
  }, [openSidecarConversation]);

  const selectConversationFromUser = (id: string, entry: "map" | "reader" = "reader") => {
    selectConversation(id, entry);
    const item = capturedConversations.find((conversation) => conversation.id === id);
    if (item && (item.importState !== "complete" || item.hydrationState && item.hydrationState !== "hydrated") && typeof chrome !== "undefined" && chrome.runtime?.id) {
      prioritizedCanvasIds.current.add(id);
      void chrome.runtime.sendMessage({ type: "ATLAS_IMPORT_PRIORITY", conversationId: id } satisfies AtlasMessage).catch(() => undefined);
    }
  };

  useEffect(() => {
    refreshCanvases();
    refreshCapturedConversations();
    if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
    void chrome.runtime.sendMessage({ type: "ATLAS_IMPORT_STATUS" } satisfies AtlasMessage).then((job: ImportJob | { error: string } | undefined) => { if (job && "status" in job) setImportJob(job); }).catch(() => undefined);
  }, [refreshCanvases, refreshCapturedConversations, setImportJob]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
    const listener = (message: AtlasMessage) => {
      if (message.type === "ATLAS_FOCUS_CONVERSATION") {
        void openSidecarConversation(message.conversationId, message.messageId, message.sourceRange, readerSearchContext(message.search));
      }
      if (message.type === "ATLAS_CAPTURE_SAVED") {
        invalidateStoredMessageSearchIndex();
        invalidateReaderMessages(message.summary.conversationId);
        if (conversationRefreshTimer.current === null) conversationRefreshTimer.current = window.setTimeout(() => { conversationRefreshTimer.current = null; refreshCapturedConversations(); }, 1000);
        if (viewRef.current === "conversations" && message.summary.conversationId === selectedConversationId) refreshConversationMessages(selectedConversationId);
      }
      if (message.type === "ATLAS_IMPORT_PROGRESS") {
        const cacheVersion = importedCacheVersion.current;
        if (cacheVersion.sessionId !== message.job.sessionId) {
          cacheVersion.sessionId = message.job.sessionId;
          cacheVersion.persistedIds.clear();
          cacheVersion.pendingIds.clear();
        }
        const pendingIds = new Set(message.job.pendingIds);
        const newlyPersisted = message.job.persistedIds.filter((id) => !cacheVersion.persistedIds.has(id) || cacheVersion.pendingIds.has(id) && !pendingIds.has(id));
        cacheVersion.persistedIds = new Set(message.job.persistedIds);
        cacheVersion.pendingIds = pendingIds;
        if (newlyPersisted.length) {
          invalidateStoredMessageSearchIndex();
          newlyPersisted.forEach(invalidateReaderMessages);
        }
        const finished = !["connecting", "discovering", "syncing", "reconciling"].includes(message.job.status);
        const urgentProgress = Boolean(message.job.priorityPendingIds?.length || pendingImportProgress.current?.priorityPendingIds?.length);
        if (!fileImporting.current) {
          setImportSource("web");
          pendingImportProgress.current = message.job;
          if (finished || urgentProgress) {
            if (importProgressTimer.current !== null) window.clearTimeout(importProgressTimer.current);
            importProgressTimer.current = null;
            setImportJob(message.job);
          } else if (importProgressTimer.current === null) {
            importProgressTimer.current = window.setTimeout(() => {
              importProgressTimer.current = null;
              if (pendingImportProgress.current) startTransition(() => setImportJob(pendingImportProgress.current));
            }, 1200);
          }
        }
        if (finished || urgentProgress) {
          if (conversationRefreshTimer.current !== null) window.clearTimeout(conversationRefreshTimer.current);
          conversationRefreshTimer.current = null;
          refreshCapturedConversations();
        } else if (conversationRefreshTimer.current === null) conversationRefreshTimer.current = window.setTimeout(() => {
          conversationRefreshTimer.current = null;
          refreshCapturedConversations();
        }, 3000);
        if (viewRef.current === "conversations" && selectedConversationId && newlyPersisted.includes(selectedConversationId) && !pendingIds.has(selectedConversationId)) {
          refreshConversationMessages(selectedConversationId);
        }
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
      if (conversationRefreshTimer.current !== null) { window.clearTimeout(conversationRefreshTimer.current); conversationRefreshTimer.current = null; }
      if (importProgressTimer.current !== null) { window.clearTimeout(importProgressTimer.current); importProgressTimer.current = null; }
    };
  }, [refreshCanvases, refreshCapturedConversations, openSidecarConversation, refreshConversationMessages, selectedConversationId, fileImporting, setImportJob, setImportSource]);


  const deleteSelection = useCallback(() => {
    if (!selectedCardId && !selectedEdgeId) return;
    history.mutate((current) => ({
      cards: selectedCardId ? current.cards.filter((card) => card.id !== selectedCardId) : current.cards,
      edges: current.edges.filter((edge) => edge.id !== selectedEdgeId && edge.source !== selectedCardId && edge.target !== selectedCardId),
    }));
    setSelectedCardId(null);
    setSelectedEdgeId(null);
  }, [history, selectedCardId, selectedEdgeId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const editing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (structureView && view === "canvas" && globalMode === "edit" && !editing && (event.key === "Delete" || event.key === "Backspace")) deleteSelection();
      if (structureView && !editing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (view === "canvas") {
          if (event.shiftKey) history.redo();
          else history.undo();
        }

      }
      if (event.key === "Escape") {
        setNewCardOpen(false);
        setSelectedCardId(null);
        setSelectedEdgeId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteSelection, globalMode, history, view, structureView]);

  const createCard = (title: string, content: string) => {

    const rightmost = history.cards.reduce((maximum, card) => Math.max(maximum, card.x), 0);
    const id = crypto.randomUUID();
    const now = Date.now();
    const card: CanvasCard = {
      id,
      canvasId: activeCanvasId,
      kind: "concept",
      title,
      description: content,
      notes: content,
      origin: "user",
      x: rightmost + 318,
      y: 250,
      tags: [],
      anchorIds: [],
      conversationIds: [],
      createdAt: now,
      updatedAt: now,
    };
    history.mutate((current) => ({ ...current, cards: [...current.cards, card] }));
    setNewCardOpen(false);
    setSelectedCardId(id);
    setFocusRequest({ id, nonce: Date.now() });
  };

  const openAnchor = async (anchor: MessageAnchor) => {
    try {
      const messages = await getMessagesForConversation(anchor.conversationId);
      const message = messages.find((item) => item.id === anchor.messageId || item.platformMessageId === anchor.messageId)
        ?? messages.find((item) => item.messageIndex === anchor.messageIndex && item.role === anchor.role)
        ?? messages.find((item) => item.contentHash === anchor.contentHash && item.role === anchor.role);
      if (message) { selectConversationFromUser(anchor.conversationId, "reader"); setConversationFocusRequest({ message, nonce: Date.now() }); setView("conversations"); setSelectedCardId(null); }
      else flash(t("referenceUnavailable"));
    } catch { flash(t("referenceUnavailable")); }
  };

  const searchableConversations = capturedConversations;
  const activeConversation = searchableConversations.find((conversation) => conversation.id === selectedConversationId);
  useEffect(() => {
    if (view !== "conversations" || !activeConversation || prioritizedCanvasIds.current.has(activeConversation.id) || activeConversation.importState === "complete" && (!activeConversation.hydrationState || activeConversation.hydrationState === "hydrated") || typeof chrome === "undefined" || !chrome.runtime?.id) return;
    prioritizedCanvasIds.current.add(activeConversation.id);
    void chrome.runtime.sendMessage({ type: "ATLAS_IMPORT_PRIORITY", conversationId: activeConversation.id } satisfies AtlasMessage).catch(() => undefined);
  }, [view, activeConversation]);
  const selectedSourceIds = useMemo(() => new Set([...(selectedCard?.conversationIds ?? []), ...(selectedCard?.evidenceRefs ?? []).map((ref) => ref.conversationId), ...visibleDetailAnchors.map((anchor) => anchor.conversationId)]), [selectedCard, visibleDetailAnchors]);
  const activeSpace = canvases.find((canvas) => canvas.id === activeCanvasId);
  const confirmedScope = useMemo(() => activeSpace?.sourceConversationIds ? new Set(activeSpace.sourceConversationIds) : null, [activeSpace?.sourceConversationIds]);
  const selectedSources = useMemo(() => searchableConversations.filter((conversation) => selectedSourceIds.has(conversation.id) && (!confirmedScope || confirmedScope.has(conversation.id))), [searchableConversations, selectedSourceIds, confirmedScope]);
  const spaceContext = view === "canvas" && activeCanvasId !== OVERVIEW_CANVAS_ID;
  const contentsCards = useMemo(() => spaceContext ? history.cards.filter((card) => card.canvasId === activeCanvasId && !["conversation", "portal", "bridge", "conversation-root"].includes(card.kind)) : [], [history.cards, activeCanvasId, spaceContext]);
  const contentsById = useMemo(() => new Map(contentsCards.map((card) => [card.id, card])), [contentsCards]);
  const defaultContents = useMemo(() => contentsCards.length ? recommendedReadingPath(history.cards, history.edges).filter((card) => contentsById.has(card.id)) : [], [history.cards, history.edges, contentsCards, contentsById]);
  const contentsIds = useMemo(() => [...new Set([...(activeSpace?.readingPathCardIds ?? []).filter((id) => contentsById.has(id)), ...defaultContents.map((card) => card.id)])], [activeSpace?.readingPathCardIds, contentsById, defaultContents]);
  const selectedReaderPath = useMemo(() => selectedCard ? readerNeighbors(selectedCard.id, contentsCards, history.edges, contentsIds) : { previous: [], next: [] }, [selectedCard, contentsCards, history.edges, contentsIds]);
  const selectedRelated = useMemo(() => selectedCard ? relatedKnowledge(selectedCard.id, history.cards, history.edges, [selectedCard.id, ...selectedReaderPath.previous.map((item) => item.id), ...selectedReaderPath.next.map((item) => item.id)]) : [], [selectedCard, history.cards, history.edges, selectedReaderPath]);
  const readerPathCards = useMemo(() => history.cards.filter((card) => card.canvasId === activeCanvasId && card.kind !== "conversation" && card.kind !== "portal"), [history.cards, activeCanvasId]);


  const attachConversation = (topicId: string, conversationId: string) => {
    const conversation = searchableConversations.find((item) => item.id === conversationId);
    const topic = history.cards.find((card) => card.id === topicId && (card.kind === "topic" || card.kind === "concept"));
    if (!conversation || !topic) return;

    flash(t("attachedToTopic", { title: conversation.title, topic: topic.title }));
  };

  const placeConversation = (conversationId: string, position: { x: number; y: number }) => {
    const conversation = searchableConversations.find((item) => item.id === conversationId);
    if (!conversation) return;
    const existing = history.cards.find((card) => card.kind === "conversation" && card.conversationIds.includes(conversationId));
    if (existing) {
      setSelectedCardId(existing.id);
      setFocusRequest({ id: existing.id, nonce: Date.now() });
      return;
    }
    const now = Date.now();
    const topicId = `topic-${crypto.randomUUID()}`;
    history.mutate((current) => createTopicFromConversation(
      current,
      activeCanvasId,
      conversation,
      { x: position.x - 116, y: position.y - 79 },
      { topicId, sourceCardId: `conversation-card-${crypto.randomUUID()}`, edgeId: `attachment-${crypto.randomUUID()}` },
      now,
    ));

    setSelectedCardId(topicId);
    setFocusRequest({ id: topicId, nonce: now });
    flash(t("topicCreatedFromConversation", { title: conversation.title }));
  };

  const changeProjectDeletion = async (id: string, restore = false) => {
    try {
      await (restore ? restoreProject(id) : deleteProject(id));
      if (restore) deletedProjectIds.current.delete(id); else deletedProjectIds.current.add(id);
      projectOpenRevision.current++;
      refreshCanvases();
      setFocusSessions(await listFocusSessions());
      if (!restore && (activeCanvasId === id || activeFocus?.canvasId === id)) openSpace(OVERVIEW_CANVAS_ID);
      flash(locale === "zh-CN" ? restore ? "项目已恢复" : "项目已删除，可在回收站恢复" : restore ? "Project restored" : "Project deleted. Restore it from Trash.");
    } catch { flash(locale === "zh-CN" ? "操作未能完成，请重试。" : "Could not complete the action. Try again."); }
  };

  /** A deleted version goes to Trash; the reader moves to the project's newest remaining version. */
  const changeVersionDeletion = async (id: string, restore = false) => {
    try {
      const version = focusSessions.find(session => session.id === id) ?? deletedVersions.find(session => session.id === id);
      await setFocusSessionDeleted(id, !restore);
      const sessions = await listFocusSessions();
      setFocusSessions(sessions);
      refreshCanvases();
      if (!restore && activeFocus?.id === id) {
        const remaining = sessions.find(session => session.canvasId && session.canvasId === version?.canvasId);
        if (remaining) openFocus(remaining.id); else openSpace(version?.canvasId ?? OVERVIEW_CANVAS_ID);
      }
      flash(locale === "zh-CN" ? restore ? "版本已恢复" : "版本已删除，可在回收站恢复" : restore ? "Version restored" : "Version deleted. Restore it from Trash.");
    } catch { flash(locale === "zh-CN" ? "操作未能完成，请重试。" : "Could not complete the action. Try again."); }
  };
  const clearProjectTrash = async () => {
    await emptyProjectTrash();
    const [projects, versions, sessions] = await Promise.all([listDeletedProjects(), listDeletedFocusSessions(), listFocusSessions()]);
    setDeletedProjects(projects); setDeletedVersions(versions); setFocusSessions(sessions);
    refreshCanvases();
    flash(locale === "zh-CN" ? "回收站已清空" : "Trash emptied");
  };

  const renameMap = async (id: string, name: string) => {
    await renameCanvasRecord(id, name);
    refreshCanvases();
    flash(t("mapRenamed", { name }));
  };
  const activeCanvas = canvases.find(canvas => canvas.id === activeCanvasId);
  const isOverview = activeCanvasId === OVERVIEW_CANVAS_ID || activeCanvas?.type === "overview";

  const openSpace = (id: string) => {
    projectOpenRevision.current++; setProjectOpening(false);
    setFocusSessionId(undefined); setStructureView(false);
    setActiveCanvasId(id); setView("canvas"); setGlobalMode("browse");
    setSelectedCardId(null); setSelectedEdgeId(null);
  };
  const openWorkbenchHome = useStableCallback(() => {
    openSpace(OVERVIEW_CANVAS_ID);
    setSourcesRequest(0);
  });
  useEffect(() => {
    const openHomeLink = () => {
      if (new URLSearchParams(location.hash.slice(1)).get("home") !== "1") return;
      window.history.replaceState(window.history.state, "", location.pathname + location.search);
      openWorkbenchHome();
    };
    openHomeLink();
    window.addEventListener("hashchange", openHomeLink);
    return () => window.removeEventListener("hashchange", openHomeLink);
  }, [openWorkbenchHome]);
  const openProject = async (id: string, created?: AtlasCanvas) => {
    if (id === OVERVIEW_CANVAS_ID) { openSpace(id); return; }
    const project = created ?? canvases.find(canvas => canvas.id === id);
    if (!project) return;
    openSpace(id);
    const revision = projectOpenRevision.current;
    setProjectOpening(true);
    void loadFocusWorkspace().catch(()=>undefined);
    try {
      const session = await projectReader(project);
      if (revision !== projectOpenRevision.current) return;
      setFocusSessions(current => [session, ...current.filter(item => item.id !== session.id)]);
      setFocusSessionId(session.id);
    } catch { if (revision === projectOpenRevision.current) { openSpace(OVERVIEW_CANVAS_ID); flash(locale === "zh-CN" ? "项目未能读取，请重试。" : "Could not open the project. Try again."); } }
    finally { if (revision === projectOpenRevision.current) setProjectOpening(false); }
  };
  const continueProject = useStableCallback((id: string) => void openProject(id));
  const hydrateWorkbenchSources = async (ids: string[], force = false) => {
    // Syncing content must not silently remove the source scope chosen by the user.
    return commandHydrate(ids, force);
  };
  const prioritizeWorkbenchSource = (id: string) => {
    setSyncSelectedIds(current => new Set([...current, id]));
    return commandHydrate([id]);
  };
  const openFocus = (id: string) => {
    projectOpenRevision.current++; setProjectOpening(false);
    setSearchChapter(undefined);
    setFocusSessionId(id); setView("canvas");
    setSelectedCardId(null);
  };
  // The conversation list lives on the home page: leaving the reader, or opening conversations with none chosen,
  // goes there, to its source list.
  const [sourcesRequest, setSourcesRequest] = useState(0);
  const [createProjectRequest, setCreateProjectRequest] = useState(0);
  const openSourceList = useStableCallback(() => { openSpace(OVERVIEW_CANVAS_ID); setSourcesRequest(Date.now()); });
  const projectListRevision = useRef(0);
  const refreshLibraryProjects = useStableCallback(async () => {
    const revision = ++projectListRevision.current;
    const sessions = await listFocusSessions();
    if (projectListRevision.current !== revision) return;
    setFocusSessions(sessions);
    refreshCanvases();
  });
  const syncTrashedProject = useStableCallback((id: string) => {
    deletedProjectIds.current.add(id);
    if (activeCanvasId === id || (activeFocus?.canvasId ?? activeFocus?.rootSessionId ?? activeFocus?.id) === id) openSpace(OVERVIEW_CANVAS_ID);
    void refreshLibraryProjects().catch(() => undefined);
  });
  const openLinkedReview = useStableCallback(async (sessionId: string, sectionId?: string) => {
    const revision = ++projectOpenRevision.current;
    try {
      const db = await getDatabase();
      const session = await db.get("focusSessions", sessionId);
      const project = session?.canvasId ? await db.get("canvases", session.canvasId) : undefined;
      if (revision !== projectOpenRevision.current) return;
      if (!session) { flash(locale === "zh-CN" ? "这个成果已被移除。" : "This saved reading was removed."); return; }
      if (session.deletedAt) { flash(locale === "zh-CN" ? "这个版本已删除，可在工作台回收站恢复。" : "This version was deleted. Restore it from Workbench Trash."); return; }
      if (project && isDeletedProject(project)) { flash(locale === "zh-CN" ? "项目已删除，可在工作台回收站恢复。" : "Project deleted. Restore it from Workbench Trash."); return; }
      setFocusSessions(current => [session, ...current.filter(item => item.id !== session.id)]);
      openFocus(session.id);

      if (sectionId && session.sections.some(section => section.id === sectionId)) setSearchChapter({ sessionId, sectionId, note: false, nonce: Date.now() });
    } catch { if (revision === projectOpenRevision.current) flash(locale === "zh-CN" ? "读取成果失败，请重试。" : "Unable to load saved reading. Try again."); }
  });
  useEffect(() => {
    const linked = () => { const params = new URLSearchParams(window.location.hash.slice(1)); const id = params.get("review"); if (id) void openLinkedReview(id, params.get("section") ?? undefined); };
    linked(); window.addEventListener("hashchange", linked);
    const listener = (message: AtlasMessage) => {
      if (message.type === "ATLAS_FOCUS_HOME") {
        if (location.hash) window.history.replaceState(window.history.state, "", location.pathname + location.search);
        openWorkbenchHome();
      }
      if (message.type === "ATLAS_FOCUS_REVIEW") void openLinkedReview(message.sessionId, message.sectionId);
      if (message.type === "ATLAS_PROJECT_VERSION_SAVED") void refreshLibraryProjects().catch(() => undefined);
      if (message.type === "ATLAS_PROJECT_TRASHED") syncTrashedProject(message.projectId);
      if (message.type === "ATLAS_PROJECT_RESTORED") {
        deletedProjectIds.current.delete(message.projectId);
        void refreshLibraryProjects().catch(() => undefined);
      }
    };
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === "local" && "specleaf-local-workspace-changed" in changes) {
        void refreshLibraryProjects().catch(() => undefined);
      }
    };
    if (typeof chrome !== "undefined" && chrome.runtime?.id) chrome.runtime.onMessage.addListener(listener);
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) chrome.storage.onChanged.addListener(onStorageChanged);
    return () => {
      window.removeEventListener("hashchange", linked);
      if (typeof chrome !== "undefined" && chrome.runtime?.id) chrome.runtime.onMessage.removeListener(listener);
      if (typeof chrome !== "undefined" && chrome.storage?.onChanged) chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, [openLinkedReview, openWorkbenchHome, refreshLibraryProjects, syncTrashedProject]);
  const saveFocus = (session: FocusSession) => {
    // A pending write from a reader that just closed must not resurrect its deleted project.
    if (session.canvasId && deletedProjectIds.current.has(session.canvasId)) return;
    setFocusSessions((current) => [session, ...current.filter((item) => item.id !== session.id)].sort((a, b) => b.updatedAt - a.updatedAt));
    const previous = focusSessions.find((item) => item.id === session.id);
    if (session.canvasId && (previous?.canvasId !== session.canvasId || previous.title !== session.title || previous.sourceConversationIds.join("|") !== session.sourceConversationIds.join("|"))) refreshCanvases();
  };
  const conversationReviews = useMemo(() => focusSessions.filter((session) => session.status !== "preview" && (session.sourceConversationIds.includes(selectedConversationId ?? "") || session.evidence.some(ref => ref.conversationId === selectedConversationId))), [focusSessions, selectedConversationId]);
  const activeFocus = focusSessions.find((session) => session.id === focusSessionId);
  const focusOpen = Boolean(activeFocus);
  useEffect(() => {
    if (view === "canvas" && !isOverview && !focusOpen && !projectOpening && !selectedCard && !structureView) continueProject(activeCanvasId);
  }, [view, isOverview, focusOpen, projectOpening, selectedCard, structureView, activeCanvasId, continueProject]);
  const showMapSidebar = view === "canvas" && !focusOpen && !selectedCard && (isOverview || structureView);
  const sidebarUpdates = useAgentUpdates(showMapSidebar);
  const sidebarDraftIds = useMemo(() => new Set(sidebarUpdates.filter(item => item.draft).map(item => item.id)), [sidebarUpdates]);
  const refreshWorkbench = useStableCallback(() => {
    if (showMapSidebar && isOverview || activeFocus?.mode === "work") void refreshLibraryProjects().catch(() => undefined);
  });
  useEffect(() => {
    window.addEventListener("focus", refreshWorkbench);
    return () => window.removeEventListener("focus", refreshWorkbench);
  }, [refreshWorkbench]);
  if (standalonePageId) {
    return (
      <Suspense fallback={<div className="workspace-loading" role="status">{locale === "zh-CN" ? "正在打开互动网页…" : "Opening interactive page…"}</div>}>
        <ProjectPageViewer
          pageId={standalonePageId}
          onSelectPage={nextId => {
            const hash = `#${new URLSearchParams({ page: nextId })}`;
            window.history.replaceState(null, "", hash);
            setStandalonePageId(nextId);
          }}
          onOpenProject={sessionId => {
            window.history.replaceState(null, "", `#${new URLSearchParams({ review: sessionId })}`);
            setStandalonePageId(null);
            openFocus(sessionId);
          }}
          onOpenConversation={(conversationId, messageId) => {
            window.history.replaceState(null, "", `#${new URLSearchParams({ conversation: conversationId, ...(messageId ? { message: messageId } : {}) })}`);
            setStandalonePageId(null);
            selectConversationFromUser(conversationId, "reader");
            setView("conversations");
          }}
        />
      </Suspense>
    );
  }
  const graphToolbarVisible = structureView && !focusOpen && !selectedCard
    && view === "canvas" && !isOverview;
  const canSwitchStructure = !focusOpen && !projectOpening && !selectedCard
    && view === "canvas" && !isOverview
    && (!structureView || graphToolbarVisible);
  return (
    <div className={`app-shell ${showMapSidebar ? "is-canvas-view" : ""}`}>
      <TopBar
        syncStatus={<BackgroundSyncStatus job={importJob} source={importSource} onPause={() => void pauseImport()} onResume={() => void resumeImport()} onConnect={() => void openChatGPTForImport()} />}
        view={view}
        onHome={openWorkbenchHome}
        structureView={structureView}
        onStructureChange={canSwitchStructure ? (next) => { setStructureView(next); setGlobalMode("browse"); setSelectedCardId(null); } : undefined}
        onNewCard={() => setNewCardOpen(true)}
        onUndo={history.undo}
        onRedo={history.redo}
        canUndo={view === "canvas" && history.canUndo}
        canRedo={view === "canvas" && history.canRedo}
        mode={view === "canvas" && !isOverview ? globalMode : "browse"}
        onModeChange={(mode) => {
          if (view === "canvas" && !isOverview) setGlobalMode(mode);
          flash(mode === "edit" ? t("editModeToast") : t("browseModeToast"));
        }}
        minimal={false}
        onSettings={() => openSettings("workspace")}
        allowEdit={graphToolbarVisible}
      />
      <div className="workspace-shell">
        {showMapSidebar ? <MapSidebar
          canvases={canvases}
          activeId={activeCanvasId}
          draftIds={sidebarDraftIds}
          onCreateProject={() => { openWorkbenchHome(); setCreateProjectRequest(count => count + 1); }}
          onSelect={id => id === OVERVIEW_CANVAS_ID ? openWorkbenchHome() : void openProject(id)}
          onRename={(id, name) => void renameMap(id, name)}
          onDelete={id => void changeProjectDeletion(id)} deletedProjects={deletedProjects} onRestore={id => void changeProjectDeletion(id, true)}
          deletedVersions={deletedVersions} onRestoreVersion={id => void changeVersionDeletion(id, true)} onEmptyTrash={clearProjectTrash}
        /> : null}
        <div className={`workspace ${!structureView && !isOverview && view === "canvas" && !focusOpen ? "contents-workspace" : ""} ${selectedCard && view === "canvas" && !focusOpen ? globalMode === "browse" && selectedCard.kind !== "conversation" && selectedCard.kind !== "portal" ? "reader-open" : "detail-open" : ""}`}>
        <Suspense fallback={<div className="workspace-loading" role="status">{locale === "zh-CN" ? "正在打开…" : "Opening…"}</div>}>
        {projectOpening ? <main className="project-opening" role="status">{locale === "zh-CN" ? "读取项目…" : "Opening project…"}</main> : activeFocus ? (
          <PanelBoundary key={activeFocus.id} scope="workspace" autoReload={false} inline zh={locale==="zh-CN"} onClose={()=>openSpace(OVERVIEW_CANVAS_ID)}>
            <FocusWorkspace initialSession={activeFocus} availableSessions={focusSessions} conversations={capturedConversations} canvases={canvases}
              onDeleteVersion={id => changeVersionDeletion(id)} onDeleteProject={id => void changeProjectDeletion(id)}
              onOpenSession={(id, sectionId, note = false) => { openFocus(id); if (sectionId) setSearchChapter({ sessionId: id, sectionId, note, nonce: Date.now() }); }}
              searchTarget={searchChapter?.sessionId === activeFocus.id ? searchChapter : undefined} onClose={() => openSpace(OVERVIEW_CANVAS_ID)} onSaved={saveFocus} />
          </PanelBoundary>
        ) : view === "canvas" ? (isOverview ? (
          <ReviewHome sessions={focusSessions} conversations={capturedConversations} importJob={importJob} importSource={importSource}
            selectedIds={syncSelectedIds} onSelectedIds={setSyncSelectedIds} sourcesRequest={sourcesRequest} createProjectRequest={createProjectRequest}
            onReadConversation={(id, message, sourceRange, search) => { selectConversationFromUser(id, "reader"); setConversationFocusRequest(message ? { message, sourceRange, search, nonce: Date.now() } : null); setView("conversations"); }}
            onSession={openFocus} onProjectCreated={project => { saveFocus(project); openFocus(project.id); }} onProjectsChanged={refreshLibraryProjects}
            onScan={() => void commandImport("titles")} onHydrate={hydrateWorkbenchSources} onZip={importWorkbenchFile}
            onPause={() => void pauseImport()} onResumeImport={() => void resumeImport()} onConnect={() => void openChatGPTForImport()} onPrioritize={prioritizeWorkbenchSource} />
        ) : (
          !structureView ? selectedCard ? null : <main className="project-opening" role="status">{locale === "zh-CN" ? "读取项目…" : "Opening project…"}</main> : <FlowProvider key={`global-${activeCanvasId}`}>
            <GlobalCanvas
              mode={globalMode}
              canvasId={activeCanvasId}
              cards={history.cards}
              edges={history.edges}
              selectedCardId={selectedCardId}
              selectedEdgeId={selectedEdgeId}
              focusRequest={focusRequest}
              syncComplete={importJob?.status === "completed" && capturedConversations.every((conversation) => conversation.importState !== "discovered")}
              onSelectedCard={(id) => { setReaderTargetMessageId(undefined); setSelectedCardId(id); }}
              onSelectedEdge={setSelectedEdgeId}
              onPositions={history.updatePositions}
              onBeginDrag={history.beginDrag}
              onFinishDrag={history.finishDrag}
              onCreateEdge={(edge, alignment) => history.mutate((current) => ({ ...current, cards: alignment ? current.cards.map((card) => card.id === alignment.id ? { ...card, x: alignment.x, y: alignment.y, layoutLocked: true, updatedAt: Date.now() } : card) : current.cards, edges: [...current.edges, edge] }))}
              onUpdateEdgeLabel={(id, label) => history.mutate((current) => ({ ...current, edges: current.edges.map((edge) => edge.id === id ? { ...edge, label } : edge) }))}
              onInsertBridge={(id) => history.mutate((current) => {
                const edge = current.edges.find((item) => item.id === id);
                const source = current.cards.find((card) => card.id === edge?.source);
                const target = current.cards.find((card) => card.id === edge?.target);
                if (!edge || !source || !target) return current;
                const now = Date.now();
                const bridgeId = `bridge-${crypto.randomUUID()}`;
                return {
                  cards: [...current.cards, { id: bridgeId, canvasId: activeCanvasId, kind: "bridge", title: edge.label || t("defaultBridgeTitle"), x: (source.x + target.x) / 2, y: (source.y + target.y) / 2, tags: [], anchorIds: [], conversationIds: [], origin: "user", createdAt: now, updatedAt: now }],
                  edges: [...current.edges.filter((item) => item.id !== id),
                    { id: `edge-${crypto.randomUUID()}`, canvasId: activeCanvasId, source: source.id, target: bridgeId, type: "manual", relation: "bridge", knowledgeRelationType: "explains", createdAt: now },
                    { id: `edge-${crypto.randomUUID()}`, canvasId: activeCanvasId, source: bridgeId, target: target.id, type: "manual", relation: "bridge", knowledgeRelationType: "leads_to", createdAt: now }],
                };
              })}
              onRenameCard={(id, title) => history.mutate((current) => ({ ...current, cards: current.cards.map((card) => card.id === id ? { ...card, title, updatedAt: Date.now() } : card) }))}
              onOpenConversation={(conversationId) => {
                selectConversationFromUser(conversationId);
                setView("conversations");
              }}
              conversations={searchableConversations}
              onAttachConversation={attachConversation}
              onPlaceConversation={placeConversation}
              onCreateTopic={() => { setGlobalMode("edit"); setNewCardOpen(true); }}
              onShowSources={(topicId) => { setSelectedCardId(topicId); setSourceFocusRequest({ topicId, nonce: Date.now() }); }}
              sourcePickerRequest={sourcePickerRequest}
              onOpenPortal={(canvasId, cardId) => {
                setActiveCanvasId(canvasId);
                setSelectedCardId(cardId);
                setFocusRequest({ id: cardId, nonce: Date.now() });
              }}
            />
          </FlowProvider>
        )) : activeConversation ? (
          <OriginalReader key={activeConversation.id} conversation={activeConversation} conversations={searchableConversations} messages={conversationMessages} loading={loadingMessages} error={messageLoadError} targetMessageId={conversationFocusRequest?.message.conversationId === activeConversation.id ? conversationFocusRequest.message.id : undefined} targetExcerpt={conversationFocusRequest?.excerpt} targetRange={conversationFocusRequest?.sourceRange} searchContext={conversationFocusRequest?.message.conversationId === activeConversation.id ? conversationFocusRequest.search : undefined} onRetry={() => selectConversation(activeConversation.id, "reader")} reviews={conversationReviews} onOpenReview={openFocus} onOpenChapter={(sessionId, sectionId) => { openFocus(sessionId); setSearchChapter({ sessionId, sectionId, note: false, nonce: Date.now() }); }} onBack={() => { selectedConversationRef.current = null; messageRequestId.current++; setSelectedConversationId(null); setConversationMessages([]); setConversationFocusRequest(null); }} />
        ) : selectedConversationId ? <main className="original-reading-body" role="status"><button className="original-back" onClick={() => { selectedConversationRef.current = null; messageRequestId.current++; setSelectedConversationId(null); }}>{locale === "zh-CN" ? "← 全部对话" : "← All conversations"}</button><p>{conversationsReady ? locale === "zh-CN" ? "这条对话的本地资料尚未就绪。同步完成后会自动显示。" : "This conversation is not available locally yet. It will appear after syncing." : locale === "zh-CN" ? "正在打开对话…" : "Opening conversation…"}</p></main> : <SourceListRedirect onOpen={openSourceList} />}
        {!focusOpen && selectedCard && view === "canvas" && !isOverview ? <ReadingSession key={activeCanvasId} card={selectedCard} space={activeSpace} cards={readerPathCards} edges={history.edges} sources={selectedSources} anchors={visibleDetailAnchors} previous={selectedReaderPath.previous} next={selectedReaderPath.next} related={selectedRelated} mode={globalMode} initialMessageId={readerTargetMessageId} sourceFocusNonce={sourceFocusRequest?.topicId === selectedCard.id ? sourceFocusRequest.nonce : undefined} onSelectCard={(id) => { setReaderTargetMessageId(undefined); setSelectedCardId(id); }} onClose={() => setSelectedCardId(null)} onSavePath={async (ids) => { if (!activeSpace) return; const updated = await saveReadingPath(activeSpace.id, ids); setCanvases((current) => current.map((canvas) => canvas.id === updated.id ? updated : canvas)); }} onNotesChange={(notes) => history.updateCardNotes(selectedCard.id, notes)} onNotesBlur={() => void history.saveNow().catch(() => flash(t("noteSaveFailed")))} onOpenConversation={(id) => { selectConversationFromUser(id, "reader"); setView("conversations"); }} onAddSource={(id) => setSourcePickerRequest({ topicId: id, nonce: Date.now() })} onConvertCard={selectedCard.origin === "user" ? (kind) => history.mutate((current) => ({ ...current, cards: current.cards.map((card) => card.id === selectedCard.id ? { ...card, kind, updatedAt: Date.now() } : card) })) : undefined} onAnchor={(anchor) => void openAnchor(anchor)} onProgress={readingHistory.refresh} /> : null}
        {toast ? <div className="toast" role="status">{toast}</div> : null}
        </Suspense>
        </div>
      </div>
      {importChoices ? <NativeImportDialog sources={importChoices} zh={locale === "zh-CN"} onChoose={sources => void chooseImportSources(sources)} onClose={closeImportChoices}/> : null}
      {newCardOpen ? <NewCardDialog onClose={() => setNewCardOpen(false)} onCreate={createCard} /> : null}
      {settingsOpen ? <PanelBoundary zh={locale === "zh-CN"} onClose={() => setSettingsOpen(false)}><Suspense fallback={null}><SettingsPanel initialTab={settingsInitialTab} onClose={() => setSettingsOpen(false)} onStorageChanged={() => { refreshCapturedConversations(); setImportJob(null); }} /></Suspense></PanelBoundary> : null}
    </div>
  );
}

export default function App() {
  useEffect(() => observeMessageSearchEvents(), []);
  return <ReaderToolbarProvider><AtlasApp /></ReaderToolbarProvider>;
}

/** No conversation is open: the list to choose one from is on the home page. */
function SourceListRedirect({ onOpen }: { onOpen: () => void }) {
  useEffect(() => { onOpen(); }, [onOpen]);
  return null;
}
