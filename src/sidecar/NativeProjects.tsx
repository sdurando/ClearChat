import { ArrowLeft, ArrowUpRight, ChevronRight, FileText, FolderGit2, FolderOpen, House, Languages, Layers, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import { savedFocusProjects, workspaceFocusVersions } from "../canvas/focus-versions";
import { prepareEditableChapterBody } from "../shared/chapter-editable-prose";
import type { FocusSection, FocusSession } from "../shared/focus-session";
import {
  LOCAL_WORKSPACE_SIGNAL,
  type WorkspaceIncomingDocument,
  type WorkspaceRootStatus,
  type WorkspaceSyncResult,
} from "../shared/local-workspace";
import type { AtlasMessage, CaptureCommandResponse, NavigationResponse } from "../shared/messages";
import { projectFileAttachMessage, type ProjectFileAttachResult } from "../shared/project-files";
import { conversationDisplayTitle } from "../shared/platforms";
import { projectIdentity } from "../shared/project-continuation";
import { getConversation, saveDiscoveredConversation } from "../storage/conversations";
import { createLivingProject, listFocusSessions } from "../storage/focus-sessions";
import {
  ensureWorkspacePermission,
  getWorkspaceRootStatus,
  pickWorkspaceRoot,
  syncProjectWorkspace,
} from "../storage/local-workspace";
import { extractDroppedStickyText, isExternalStickyTextDrag, saveProjectSticky } from "../storage/project-desk";
import { linkSidecarProject, unlinkConversationFromProject } from "../storage/sidecar-links";
import { applyLocalAgentDraft, clearProjectMarkdownDocument, saveAgentMarkdown, saveManualWikiChapter, sidecarProjectHead, trashSidecarProject } from "../storage/sidecar-projects";
import { isCurrentHydrationComplete } from "../sync/import-state";
import { sendSidecarMessage } from "./host";
import { ProjectContextCards } from "./ProjectContextCards";
import { ProjectDesk } from "./ProjectDesk";
import { ProjectDocumentReader } from "./ProjectDocumentReader";
import { ProjectSources } from "./ProjectSources";
import { AIPlatformIcon } from "../canvas/components/AIPlatformIcon";
import { conversationPlatformGroup } from "../shared/platforms";
import { SidecarProjectWiki } from "./SidecarProjectWiki";
import { SidecarSourceReader, type SidecarSource } from "./SidecarSourceReader";

const Editor = lazy(async () => ({ default: (await import("../canvas/components/ChapterTextEditor")).ChapterTextEditor }));
const RECENT_PROJECT = "specleaf-sidecar-recent-project";
const tabs = [
  { id: "handoff", cn: "交接", en: "Handoff", icon: FileText },
  { id: "assets", cn: "素材", en: "Assets", icon: Layers },
] as const;

export function NativeProjects({ zh, onToggleLanguage, conversationId, conversationTitle, canInsert, platformLabel, pageUrl, targetTabId }: {
  zh: boolean; onToggleLanguage: () => void; conversationId: string; conversationTitle: string; canInsert: boolean; platformLabel: string;
  pageUrl?: string; targetTabId?: number;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const [library, setLibrary] = useState<{ sessions: FocusSession[]; projects: FocusSession[] }>({ sessions: [], projects: [] });
  const [loaded, setLoaded] = useState(false);
  const [active, setActive] = useState<string>();
  const [recent, setRecent] = useState<string>();
  const [chapterId, setChapterId] = useState<string>();
  const [documentOpen, setDocumentOpen] = useState(false);
  const [documentPosition, setDocumentPosition] = useState<{ version: string; top: number }>();
  const [source, setSource] = useState<SidecarSource>();
  const [editing, setEditing] = useState<{ chapter?: FocusSection }>();
  const [tab, setTab] = useState<typeof tabs[number]["id"]>("handoff");
  const [assetView, setAssetView] = useState<"files" | "notes">("files");
  const tabsId = useId();
  const [creating, setCreating] = useState(false);
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);
  const [notesDrop, setNotesDrop] = useState(false);
  const [externalNoteSignal, setExternalNoteSignal] = useState<{ id: number; message: string }>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncingChat, setSyncingChat] = useState(false);
  const [syncRevision, setSyncRevision] = useState(0);
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceRootStatus>({ state: "unsupported" });
  const [globalWorkspaceStatus, setGlobalWorkspaceStatus] = useState<WorkspaceRootStatus>({ state: "unsupported" });
  const [syncingWorkspace, setSyncingWorkspace] = useState(false);
  const workspaceRefreshSequence = useRef(0);
  const [incomingWorkspaceDoc, setIncomingWorkspaceDoc] = useState<{ base: FocusSession; incoming: WorkspaceIncomingDocument }>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [progressText, setProgressText] = useState("");
  const notify = useCallback((next: { kind: "info" | "error"; text: string } | null) => {
    if (!next || !next.text) { setStatus(""); setError(""); return; }
    if (next.kind === "error") { setStatus(""); setError(next.text); }
    else { setError(""); setStatus(next.text); }
  }, []);
  useEffect(() => {
    if (!status || error) return;
    const timer = window.setTimeout(() => setStatus(""), 4500);
    return () => window.clearTimeout(timer);
  }, [status, error]);
  const refreshRevision = useRef({ id: 0 });
  const choseProject = useRef(false);
  const prevConversationRef = useRef(conversationId);
  const selectProject = (id: string) => {
    choseProject.current = true;
    setActive(id);
    setRecent(id);
    setConfirmDeleteProject(false);
    setStatus("");
    setError("");
    void chrome.storage?.local?.set?.({ [RECENT_PROJECT]: id })?.catch(() => undefined);
  };
  const activeChat = useRef(conversationId);
  const activePage = useRef(pageUrl);
  const hydratingChatRef = useRef<{ id: string; promise: Promise<boolean> } | null>(null);
  activeChat.current = conversationId;
  activePage.current = pageUrl;

  const refresh = useCallback(async () => {
    const revision = ++refreshRevision.current.id;
    const sessions = (await listFocusSessions()).filter(item => item.status !== "preview");
    if (revision !== refreshRevision.current.id) return;
    const projects = new Map<string, FocusSession>();
    for (const item of savedFocusProjects(sessions)) {
      const id = projectIdentity(item);
      if (!projects.has(id)) projects.set(id, sidecarProjectHead(sessions, item) ?? item);
    }
    setLibrary({ sessions, projects: [...projects.values()] });
    setLoaded(true);
  }, []);
  useEffect(() => {
    const revision = refreshRevision.current;
    const load = () => void refresh().catch(() => undefined);
    const message = (value: AtlasMessage) => {
      if (value.type === "ATLAS_PROJECT_VERSION_SAVED" || value.type === "ATLAS_PROJECT_RESTORED" || value.type === "ATLAS_PROJECT_TRASHED") load();
    };
    load();
    window.addEventListener("focus", load);
    chrome.runtime.onMessage?.addListener(message);
    return () => { revision.id++; window.removeEventListener("focus", load); chrome.runtime.onMessage?.removeListener(message); };
  }, [refresh]);
  useEffect(() => {
    let live = true;
    void chrome.storage?.local?.get?.(RECENT_PROJECT)?.then(result => {
      if (live && !choseProject.current && typeof result[RECENT_PROJECT] === "string") setRecent(result[RECENT_PROJECT]);
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => {
    setError("");
    setStatus("");
    if (prevConversationRef.current !== conversationId) {
      prevConversationRef.current = conversationId;
      choseProject.current = false;
      setSource(undefined);
      setEditing(undefined);
      setChapterId(undefined);
      setDocumentOpen(false);
      setDocumentPosition(undefined);
      setCreating(false);
      setIncomingWorkspaceDoc(undefined);
    }
  }, [conversationId]);
  useEffect(() => {
    if (choseProject.current || !loaded) return;
    if (conversationId) {
      const related = library.projects
        .filter(item => item.sourceConversationIds.includes(conversationId) || item.sidecarConversationIds?.includes(conversationId))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      if (related.length > 0) {
        const preferred = related.find(item => projectIdentity(item) === recent) ?? related[0];
        setActive(projectIdentity(preferred));
      } else {
        setActive(undefined);
      }
      return;
    }
    if (canInsert && recent && library.projects.some(item => projectIdentity(item) === recent)) {
      setActive(recent);
    } else {
      setActive(undefined);
    }
  }, [canInsert, conversationId, library.projects, loaded, recent]);

  const project = library.projects.find(item => projectIdentity(item) === active);
  const imported = project?.sections.some(item => item.origin === "markdown");
  const versions = project && workspaceFocusVersions(library.sessions, project).filter(item => item.mode === "work" && item.id !== project.id);
  const previous = project?.previousSessionId ? versions?.find(item => item.id === project.previousSessionId) : versions?.[0];
  const linked = Boolean(conversationId && (project?.sourceConversationIds.includes(conversationId) || project?.sidecarConversationIds?.includes(conversationId)));
  const readingChapter = Boolean(chapterId && tab === "handoff" && project?.sections.some(item => item.id === chapterId));
  const reading = documentOpen || readingChapter;
  const chatTitle = conversationDisplayTitle(conversationTitle, platformLabel) || t("当前对话", "Current conversation");
  const projectList = !active && !creating;
  const projectDate = new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const startProject = () => { choseProject.current = true; setName(""); setCreating(true); };
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(""); setStatus("");
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const navigate = async (message: AtlasMessage) => {
    const result = await sendSidecarMessage(message) as NavigationResponse;
    if (!result?.ok) throw new Error(t("无法打开工作台，请重试。", "Could not open the workspace. Try again."));
  };
  const openProject = (id?: string) => project && void run(() => navigate({ type: "ATLAS_OPEN_REVIEW", sessionId: project.id, sectionId: id }));
  const attachProgress = (draftToken?: string) => project && void run(async () => {
    const result = await sendSidecarMessage({ type: "ATLAS_PROJECT_DOCUMENT_ATTACH", projectId: projectIdentity(project),
      conversationId, versionId: project.id, updatedAt: project.updatedAt, zh,
      ...(pageUrl && { pageUrl }), ...(draftToken && { draftToken }) }, targetTabId) as ProjectFileAttachResult | undefined;
    if (activeChat.current !== conversationId || activePage.current !== pageUrl) return;
    if (result?.ok) setStatus(t("已交给输入区，请确认附件显示后发送。", "Passed to the composer. Check the attachment before sending."));
    else setError(projectFileAttachMessage(result?.reason, zh) + (draftToken
      ? t(" 可在「查看 Agent 草稿」中下载。", " Download it under Review agent draft.")
      : t(" 可直接拖入 AI 对话框。", " Drag directly into the AI composer.")));
  });
  const armDragDocument = (token: string) => {
    if (!project || !canInsert) return;
    void sendSidecarMessage({
      type: "ATLAS_PROJECT_DOCUMENT_ATTACH",
      projectId: projectIdentity(project),
      conversationId,
      versionId: project.id,
      updatedAt: project.updatedAt,
      zh,
      ...(pageUrl && { pageUrl }),
      token,
    }, targetTabId).catch(() => undefined);
  };
  const insertContext = (text: string) => void run(async () => {
    const result = await sendSidecarMessage({ type: "ATLAS_SIDECAR_HANDOFF", conversationId, text }) as { ok?: boolean; reason?: string } | undefined;
    if (activeChat.current !== conversationId) return;
    if (result?.ok) setStatus(t("已填入输入区，请确认后发送。", "Added to the composer. Review it before sending."));
    else if (result?.reason === "draft") setStatus(t("输入区已有草稿。可复制后粘贴到需要的位置。", "Your composer already has a draft. Copy and paste where you want the context."));
    else if (result?.reason === "changed") setStatus(t("对话已切换，请确认当前页面后重试。", "The chat changed. Check the current page and try again."));
    else setStatus(t("当前页面无法直接填入，可拖入输入区或复制。", "Direct insert is unavailable. Drag into the composer or copy."));
  });
  useEffect(() => {
    const listener = (message: AtlasMessage) => {
      if (message.type === "ATLAS_CAPTURE_SAVED" && activeChat.current === message.summary.conversationId) {
        setSyncRevision(value => value + 1);
        void refresh().catch(() => undefined);
      }
    };
    chrome.runtime.onMessage?.addListener(listener);
    return () => chrome.runtime.onMessage?.removeListener(listener);
  }, [refresh]);

  const syncCurrentConversation = async (): Promise<{ ok: boolean; count?: number; pendingImages?: number; error?: string }> => {
    if (!conversationId || !canInsert) return { ok: false };
    const result = await sendSidecarMessage({ type: "ATLAS_SIDECAR_SYNC", conversationId }, targetTabId);
    if (activeChat.current !== conversationId) return { ok: false };
    if (!result?.ok) {
      return { ok: false, error: result?.error || t("同步失败，请等 AI 回复完成或刷新网页后重试。", "Could not sync this chat. Wait for the reply to finish or refresh.") };
    }
    setSyncRevision(value => value + 1);
    void refresh().catch(() => undefined);
    const count = result.summary?.messageCount;
    const pendingImages = result.summary?.pendingImages;
    return {
      ok: true,
      count: typeof count === "number" ? count : undefined,
      pendingImages: typeof pendingImages === "number" && pendingImages > 0 ? pendingImages : undefined,
    };
  };
  const syncOnlyCurrentConversation = () => {
    if (!conversationId || !canInsert || busy || syncingChat || syncingWorkspace) return;
    setSyncingChat(true);
    setProgressText(t("正在读取当前对话最新消息…", "Reading latest chat messages…"));
    notify(null);
    void (async () => {
      try {
        const res = await syncCurrentConversation();
        if (activeChat.current !== conversationId) return;
        if (!res.ok) {
          if (res.error) notify({ kind: "error", text: res.error });
          return;
        }
        // Seamlessly keep local workspace in sync in the same step when already authorized.
        let workspaceResult: WorkspaceSyncResult | undefined;
        if (project && workspaceStatus.state === "ready") {
          setProgressText(t("正在同步到本地工作区…", "Syncing to local workspace…"));
          workspaceResult = await syncProjectWorkspace(project, {
            zh,
            readPages: false,
            onProgress: event => {
              if (event.phase === "messages") {
                setProgressText(t(`已处理 ${event.processed} / ${event.total} 条消息…`, `Processed ${event.processed} / ${event.total} messages…`));
              }
            },
          }).catch(() => undefined);
          setSyncRevision(v => v + 1);
        }
        const exportedImages = workspaceResult?.imagesExported ?? 0;
        const missingImages = workspaceResult ? (workspaceResult.imagesMissing ?? 0) : (res.pendingImages ?? 0);
        const baseText = typeof res.count === "number" && res.count > 0
          ? t(`已同步当前对话（共 ${res.count} 条）`, `Chat synced (${res.count} messages)`)
          : t("已同步当前对话", "Current chat synced");
        const exportedSuffix = exportedImages > 0
          ? t(`，导出 ${exportedImages} 张图片`, `, exported ${exportedImages} image(s)`)
          : "";
        const missingSuffix = missingImages > 0
          ? t(`；有 ${missingImages} 张图片未下载，可刷新原对话页后重新同步`, `; ${missingImages} image(s) not downloaded — refresh original chat and sync again`)
          : "";
        notify({
          kind: "info",
          text: `${baseText}${exportedSuffix}${missingSuffix}${zh ? "。" : "."}`,
        });
      } catch (failure) {
        if (activeChat.current === conversationId) {
          notify({ kind: "error", text: failure instanceof Error ? failure.message : t("同步失败，请重试。", "Sync failed. Try again.") });
        }
      } finally {
        setSyncingChat(false);
        setProgressText("");
      }
    })();
  };
  const ensureChatPlaceholder = async () => {
    if (!conversationId) return false;
    const saved = await getConversation(conversationId);
    if (!saved) {
      await saveDiscoveredConversation({
        id: conversationId,
        platform: conversationPlatformGroup(platformLabel || conversationId.split(":")[0]),
        title: chatTitle,
        url: pageUrl ?? "",
        updatedAt: Date.now(),
        messageCount: 0,
      });
    }
    return activeChat.current === conversationId;
  };
  const startBackgroundHydration = (targetChatId: string) => {
    if (!targetChatId) return;
    if (hydratingChatRef.current?.id === targetChatId) return;
    const promise = (async () => {
      const saved = await getConversation(targetChatId);
      if (saved && isCurrentHydrationComplete(saved)) return true;
      setSyncingChat(true);
      try {
        const result = await sendSidecarMessage({ type: "ATLAS_SIDECAR_SYNC", conversationId: targetChatId }, targetTabId) as CaptureCommandResponse;
        if (!result?.ok) {
          if (activeChat.current === targetChatId) {
            notify({ kind: "error", text: result?.error || t("后台拉取对话未完成，可点右上角同步重试。", "Background chat sync did not finish. Click Sync to retry.") });
          }
          return false;
        }
        setSyncRevision(value => value + 1);
        void refresh().catch(() => undefined);
        return true;
      } catch (failure) {
        if (activeChat.current === targetChatId) {
          notify({ kind: "error", text: failure instanceof Error ? failure.message : t("后台拉取对话失败，可点同步重试。", "Background chat sync failed. Click Sync to retry.") });
        }
        return false;
      } finally {
        setSyncingChat(false);
        if (hydratingChatRef.current?.id === targetChatId) hydratingChatRef.current = null;
      }
    })();
    hydratingChatRef.current = { id: targetChatId, promise };
  };
  const addConversation = () => project && conversationId && void run(async () => {
    const existing = await getConversation(conversationId);
    const alreadyHydrated = Boolean(existing && isCurrentHydrationComplete(existing));
    if (!await ensureChatPlaceholder()) return;
    await linkSidecarProject(project.id, conversationId);
    await refresh();
    setSyncRevision(value => value + 1);
    setStatus(alreadyHydrated ? t("已加入当前对话。", "Conversation added.") : t("已加入当前对话，正在后台同步消息…", "Conversation added. Syncing messages in background…"));
    if (!alreadyHydrated) startBackgroundHydration(conversationId);
  });
  const quickCreateProjectFromChat = () => conversationId && void run(async () => {
    const existing = await getConversation(conversationId);
    const alreadyHydrated = Boolean(existing && isCurrentHydrationComplete(existing));
    if (!await ensureChatPlaceholder()) return;
    const title = chatTitle.trim().slice(0, 80) || t("新项目", "New project");
    const saved = await createLivingProject(title, "", zh ? "zh-CN" : "en");
    await linkSidecarProject(saved.id, conversationId);
    await refresh();
    selectProject(projectIdentity(saved));
    setSyncRevision(value => value + 1);
    setStatus(alreadyHydrated
      ? t("已用当前对话新建并进入项目。", "Created and opened a project from this chat.")
      : t("已新建并进入项目，正在后台拉取完整对话…", "Project created. Syncing full chat in background…"));
    if (!alreadyHydrated) startBackgroundHydration(conversationId);
  });
  const back = () => {
    choseProject.current = true;
    setSource(undefined); setEditing(undefined); setChapterId(undefined); setDocumentOpen(false); setDocumentPosition(undefined);
    setActive(undefined); setCreating(false); setConfirmDeleteProject(false); setTab("handoff"); setExternalNoteSignal(undefined); setIncomingWorkspaceDoc(undefined); setStatus(""); setError("");
  };

  const currentProjectId = project ? projectIdentity(project) : undefined;
  const workspaceProject = useRef(currentProjectId);
  workspaceProject.current = currentProjectId;
  const refreshWorkspace = useCallback(async () => {
    const request = ++workspaceRefreshSequence.current;
    const globalNext = await getWorkspaceRootStatus().catch(() => ({ state: "unsupported" as const }));
    if (request !== workspaceRefreshSequence.current || workspaceProject.current !== currentProjectId) return;
    setGlobalWorkspaceStatus(globalNext);
    if (!currentProjectId) {
      setWorkspaceStatus({ state: "unsupported" });
      return;
    }
    const next = await getWorkspaceRootStatus(currentProjectId).catch(() => ({ state: "unsupported" as const }));
    if (request !== workspaceRefreshSequence.current || workspaceProject.current !== currentProjectId) return;
    setWorkspaceStatus(next);
  }, [currentProjectId]);

  const configureGlobalWorkspace = () => void run(async () => {
    const picked = await pickWorkspaceRoot();
    setGlobalWorkspaceStatus(picked);
    if (currentProjectId) {
      const next = await getWorkspaceRootStatus(currentProjectId).catch(() => ({ state: "unsupported" as const }));
      setWorkspaceStatus(next);
    }
    if (picked.state === "ready") {
      notify({ kind: "info", text: t(`已绑定默认工作区：${picked.name}，后续项目自动沿用。`, `Default workspace bound: ${picked.name}. New projects inherit it automatically.`) });
    }
  });

  const reauthorizeGlobalWorkspace = () => void run(async () => {
    const granted = await ensureWorkspacePermission();
    setGlobalWorkspaceStatus(granted);
    if (currentProjectId) {
      const next = await getWorkspaceRootStatus(currentProjectId).catch(() => ({ state: "unsupported" as const }));
      setWorkspaceStatus(next);
    }
    if (granted.state === "ready") {
      notify({ kind: "info", text: t(`已重新授权默认工作区：${granted.name}。`, `Workspace re-authorized: ${granted.name}.`) });
    } else if (granted.state === "needs_permission") {
      notify({ kind: "error", text: t("授权未完成，请在弹窗中允许编辑或点「更换」重新选择目录。", "Permission was not granted. Allow editing or pick the folder again.") });
    }
  });

  useEffect(() => {
    const sequence = workspaceRefreshSequence;
    void refreshWorkspace();
    return () => { sequence.current++; };
  }, [refreshWorkspace, syncRevision, conversationId]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[LOCAL_WORKSPACE_SIGNAL]) void refreshWorkspace();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [refreshWorkspace]);

  const ensureWorkspaceReady = async (targetProjectId: string, forcePick = false): Promise<WorkspaceRootStatus> => {
    const syncGlobal = async () => {
      const g = await getWorkspaceRootStatus().catch(() => ({ state: "unsupported" as const }));
      setGlobalWorkspaceStatus(g);
    };
    if (forcePick || workspaceStatus.state === "unconfigured") {
      const picked = await pickWorkspaceRoot(targetProjectId);
      setWorkspaceStatus(picked);
      await syncGlobal();
      return picked;
    }
    if (workspaceStatus.state === "needs_permission") {
      const granted = await ensureWorkspacePermission(targetProjectId);
      setWorkspaceStatus(granted);
      await syncGlobal();
      return granted;
    }
    const current = await getWorkspaceRootStatus(targetProjectId);
    if (current.state === "ready") { setWorkspaceStatus(current); return current; }
    if (current.state === "unconfigured") { const picked = await pickWorkspaceRoot(targetProjectId); setWorkspaceStatus(picked); await syncGlobal(); return picked; }
    if (current.state === "needs_permission") { const granted = await ensureWorkspacePermission(targetProjectId); setWorkspaceStatus(granted); await syncGlobal(); return granted; }
    setWorkspaceStatus(current);
    return current;
  };

  const runWorkspaceSync = async (options?: { forcePick?: boolean; silent?: boolean; pullChat?: boolean | "if-missing" }): Promise<WorkspaceSyncResult | undefined> => {
    if (!project || syncingWorkspace || busy || syncingChat && !hydratingChatRef.current) return;
    const targetProjectId = projectIdentity(project);
    notify(null);
    setSyncingWorkspace(true);
    try {
      // Request or verify folder access first while user gesture activation is still active.
      const next = await ensureWorkspaceReady(targetProjectId, options?.forcePick);
      if (next.state === "unsupported") {
        notify({ kind: "error", text: t("当前浏览器不支持直接访问本地目录，可拖入 Markdown 或从工作台导出。", "Direct folder sync is unavailable in this browser.") });
        return;
      }
      if (next.state === "needs_permission") {
        notify({ kind: "error", text: t("浏览器已重置本地目录写入权限。请重试并允许编辑，或返回「我的项目」重新选择默认工作区。", "Folder write permission was reset. Retry and allow editing, or re-pick the workspace in My Projects.") });
        return;
      }
      if (next.state !== "ready") return;

      let chatSyncWarning = "";
      const wantPull = options?.pullChat;
      if (wantPull && hydratingChatRef.current && hydratingChatRef.current.id === conversationId) {
        setProgressText(t("正在等待当前对话读取完成…", "Waiting for chat sync…"));
        const hydratedOk = await hydratingChatRef.current.promise;
        if (!hydratedOk) chatSyncWarning = t("当前对话读取未完成。", "The current conversation was not fully read.");
      } else if (wantPull && linked && canInsert && conversationId) {
        const saved = wantPull === "if-missing" ? await getConversation(conversationId) : undefined;
        const needFreshCapture = wantPull === true || !saved || !saved.messageCount;
        if (needFreshCapture) {
          setSyncingChat(true);
          setProgressText(t("正在读取当前对话…", "Reading current chat…"));
          try {
            const chatRes = await syncCurrentConversation();
            if (!chatRes.ok) chatSyncWarning = chatRes.error || t("当前对话读取未完成。", "Could not read the current conversation.");
          } catch (err) {
            chatSyncWarning = err instanceof Error ? err.message : t("当前对话读取失败。", "Could not read the current conversation.");
          } finally {
            setSyncingChat(false);
          }
        }
      }
      if (chatSyncWarning) {
        notify({ kind: "error", text: t(`读取对话失败：${chatSyncWarning}`, `Could not read chat: ${chatSyncWarning}`) });
        return;
      }
      if (workspaceProject.current !== targetProjectId) return;

      const result = await syncProjectWorkspace(project, { zh, readPages: !options?.silent, onProgress: event => {
        if (workspaceProject.current !== targetProjectId) return;
        setProgressText(event.phase === "messages"
          ? t(`正在同步工作区 (${event.processed} / ${event.total})…`, `Syncing workspace (${event.processed} / ${event.total})…`)
          : event.phase === "outputs" ? t("正在读取最新产出…", "Reading latest outputs…")
            : t("正在准备工作区…", "Preparing workspace…"));
      } });
      if (workspaceProject.current !== targetProjectId) return;
      workspaceRefreshSequence.current++;
      setSyncRevision(value => value + 1);
      if (result.incomingDocument) {
        setIncomingWorkspaceDoc({ base: project, incoming: result.incomingDocument });
        setTab("handoff");
        if (!options?.silent) {
          const missingHint = result.imagesMissing && result.imagesMissing > 0
            ? t(`（另有 ${result.imagesMissing} 张图片未下载，可刷新原对话页后重新同步）`, ` (${result.imagesMissing} image(s) not downloaded — refresh original chat and sync again)`)
            : "";
          notify({ kind: "info", text: t(`检测到本地 项目进展.md 有更新，请预览后保存${missingHint}。`, `Updated 项目进展.md found. Preview and save below${missingHint}.`) });
        }
      } else if (!options?.silent) {
        const parts: string[] = [];
        if (result.pages.length > 0) parts.push(t(`已读取 ${result.pages.length} 个互动网页`, `Loaded ${result.pages.length} page(s)`));
        if (result.newMessagesCount > 0) parts.push(t(`写入 ${result.newMessagesCount} 条新消息`, `wrote ${result.newMessagesCount} new msgs`));
        if (result.imagesExported > 0) parts.push(t(`导出 ${result.imagesExported} 张图片`, `exported ${result.imagesExported} image(s)`));
        if (result.imagesMissing && result.imagesMissing > 0) parts.push(t(`${result.imagesMissing} 张图片未下载（可刷新原对话页后重新同步）`, `${result.imagesMissing} image(s) not downloaded (refresh original chat and sync again)`));
        if (result.skippedPages.length > 0) parts.push(t(`跳过超限网页 ${result.skippedPages.join("、")}`, `skipped ${result.skippedPages.join(", ")}`));
        notify({
          kind: "info",
          text: parts.length
            ? t(`${parts.join(" · ")}。`, `${parts.join(" · ")}.`)
            : t("工作区与产出已是最新。", "Workspace and outputs are up to date."),
        });
      }
      return result;
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : String(failure);
      if (code === "workspace_needs_permission") {
        setWorkspaceStatus(prev => (prev.state === "ready" ? { ...prev, state: "needs_permission" } : prev));
      }
      const text = code === "workspace_needs_permission"
        ? t("浏览器已重置本地目录写入权限，请再点顶部同步授权，或返回「我的项目」重新选择默认工作区。", "Folder write permission was reset by the browser. Click Sync to re-authorize, or re-pick the default workspace in My Projects.")
        : code === "workspace_unconfigured"
          ? t("尚未绑定本地工作目录，请先选择目录。", "No local workspace folder linked yet.")
          : code === "workspace_folder_in_use"
            ? t("该目录已关联其他项目，请更换目录后重试。", "This folder belongs to another project.")
            : code === "project_changed"
              ? t("项目刚有变化，请再点一次同步。", "Project changed. Click Sync again.")
              : code === "disk_document_changed"
                ? t("磁盘上的 项目进展.md 又有改动，请重新点一次同步。", "项目进展.md changed on disk. Sync again.")
                : failure instanceof Error && failure.message ? failure.message : t("同步未完成，请重试。", "Sync did not finish.");
      notify({ kind: "error", text });
    } finally {
      setSyncingWorkspace(false);
      setProgressText("");
    }
  };

  const unlinkFromList = (targetId: string) => {
    if (!project) return;
    void run(async () => {
      const removed = await unlinkConversationFromProject(project.id, targetId);
      if (removed) {
        await refresh();
        setSyncRevision(v => v + 1);
        notify({ kind: "info", text: t("已解除该对话的关联。", "Conversation unlinked.") });
      }
    });
  };

  const sortedProjects = [...library.projects].sort((a, b) => {
    const aLinked = Number(Boolean(conversationId && (a.sourceConversationIds.includes(conversationId) || a.sidecarConversationIds?.includes(conversationId))));
    const bLinked = Number(Boolean(conversationId && (b.sourceConversationIds.includes(conversationId) || b.sidecarConversationIds?.includes(conversationId))));
    return bLinked - aLinked || b.updatedAt - a.updatedAt;
  });
  const deleteCurrentProject = project ? () => {
    setConfirmDeleteProject(true);
  } : undefined;
  const confirmDeleteCurrentProject = project ? () => {
    setConfirmDeleteProject(false);
    void run(async () => { await trashSidecarProject(project); back(); await refresh(); });
  } : undefined;
  const openHome = () => void run(() => navigate({ type: "ATLAS_OPEN", home: true }));
  const noticeBanner = progressText ? (
    <div className="native-notice-bar is-progress" role="status">
      <RefreshCw size={12} className="spin native-notice-spinner" aria-hidden="true" />
      <span>{progressText}</span>
    </div>
  ) : (error || status) ? (
    <div className={`native-notice-bar${error ? " is-error" : ""}`} role={error ? "alert" : "status"}>
      <span>{error || status}</span>
      <button type="button" className="native-notice-dismiss" aria-label={t("关闭提示", "Dismiss notice")} onClick={() => notify(null)}>
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  ) : null;
  if (source) return <SidecarSourceReader source={source} zh={zh} onBack={() => setSource(undefined)} />;
  return <main className="sidecar-project native-projects">
    <header className="native-project-top">
      {projectList ? <h1>{t("我的项目", "My projects")}</h1> : creating ? <button type="button" className="native-tool native-project-back" onClick={back} disabled={busy}
        aria-label={t("返回项目列表", "Back to projects")}><ArrowLeft size={14} aria-hidden="true" /><span>{t("项目", "Projects")}</span></button> : project ? (
        <span className="native-project-bar-left">
          <button
            type="button"
            className="native-tool native-project-back-icon"
            onClick={back}
            disabled={busy}
            aria-label={t("返回我的项目", "Back to My projects")}
            title={t("返回我的项目", "Back to My projects")}
          >
            <ArrowLeft size={15} aria-hidden="true" />
          </button>
          <span className="native-project-bar-title" title={project.title}>
            <span className="native-project-switcher-badge" aria-hidden="true"><FolderGit2 size={13} /></span>
            <strong>{project.title}</strong>
          </span>
        </span>
      ) : null}
      <div className="native-top-right">
        {project && !creating ? (
          <>
            <button type="button" className="native-tool native-top-icon" aria-label={t("打开工作区", "Open workspace")} title={t("打开工作区", "Open workspace")} onClick={() => openProject()}><ArrowUpRight size={15} aria-hidden="true" /></button>
            {deleteCurrentProject ? (
              <button type="button" className="native-tool native-top-icon is-danger" aria-label={t("删除项目", "Delete project")} title={t("删除项目", "Delete project")} disabled={busy} onClick={deleteCurrentProject}><Trash2 size={15} aria-hidden="true" /></button>
            ) : null}
          </>
        ) : (
          <>
            <button type="button" className="native-tool native-top-icon" aria-label={t("打开工作台首页", "Open workbench home")} title={t("打开工作台首页", "Open workbench home")} onClick={openHome}><House size={15} aria-hidden="true" /></button>
            <button type="button" className="native-tool native-top-icon" aria-label={zh ? "Switch to English" : "切换为中文"} title={zh ? "Switch to English" : "切换为中文"} onClick={onToggleLanguage}><Languages size={15} aria-hidden="true" /></button>
          </>
        )}
      </div>
    </header>
    {confirmDeleteProject && project && !creating ? (
      <div className="native-inline-confirm-bar" role="alert">
        <span>{t("将此项目移到回收站？", "Move this project to Trash?")}</span>
        <div className="native-inline-confirm-actions">
          <button type="button" className="native-tool native-inline-danger" disabled={busy} onClick={confirmDeleteCurrentProject}>
            {t("确认删除", "Delete")}
          </button>
          <button type="button" className="native-tool" disabled={busy} onClick={() => setConfirmDeleteProject(false)}>
            {t("取消", "Cancel")}
          </button>
        </div>
      </div>
    ) : null}
    <div className="sidecar-project-body native-project-content" data-reading={reading && !editing || undefined}>
      {creating ? <form className="native-project-form" onSubmit={event => {
        event.preventDefault();
        if (!name.trim()) return;
        void run(async () => { const saved = await createLivingProject(name, "", zh ? "zh-CN" : "en"); await refresh(); selectProject(projectIdentity(saved)); setCreating(false); });
      }}><h1>{t("新建项目", "New project")}</h1><label>{t("项目名称", "Project name")}<input autoFocus required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
        <div className="native-form-actions"><button type="button" className="native-tool" onClick={back} disabled={busy}>{t("取消", "Cancel")}</button><button type="submit" className="native-primary" disabled={busy || !name.trim()}>{t("创建项目", "Create project")}</button></div>
      </form> : !project ? <section aria-label={t("项目列表", "Project list")} className="native-project-directory">
        {globalWorkspaceStatus.state !== "unsupported" ? (
          <div
            className="native-dir-workspace-bar"
            data-state={globalWorkspaceStatus.state}
            aria-label={t("本地默认工作区", "Default local workspace")}
          >
            <span className="native-dir-ws-info">
              {globalWorkspaceStatus.state === "ready" ? (
                <i className="native-ws-dot is-ready" aria-hidden="true" />
              ) : globalWorkspaceStatus.state === "needs_permission" ? (
                <i className="native-ws-dot is-warn" aria-hidden="true" />
              ) : (
                <FolderOpen size={14} className="native-dir-ws-icon" aria-hidden="true" />
              )}
              <strong title={globalWorkspaceStatus.state === "ready" || globalWorkspaceStatus.state === "needs_permission" ? globalWorkspaceStatus.name : undefined}>
                {globalWorkspaceStatus.state === "ready"
                  ? t(`默认工作区 · ${globalWorkspaceStatus.name}`, `Workspace · ${globalWorkspaceStatus.name}`)
                  : globalWorkspaceStatus.state === "needs_permission"
                    ? t(`${globalWorkspaceStatus.name} · 需重新授权`, `${globalWorkspaceStatus.name} · Re-authorize`)
                    : t("尚未绑定本地工作区", "No local workspace")}
              </strong>
            </span>
            <div className="native-dir-ws-actions">
              {globalWorkspaceStatus.state === "ready" ? (
                <button type="button" className="native-tool native-dir-ws-btn is-ghost" disabled={busy} onClick={configureGlobalWorkspace}>
                  {t("更换", "Change")}
                </button>
              ) : globalWorkspaceStatus.state === "needs_permission" ? (
                <>
                  <button type="button" className="native-tool native-dir-ws-btn is-action" disabled={busy} onClick={reauthorizeGlobalWorkspace}>
                    {t("重新授权", "Authorize")}
                  </button>
                  <button type="button" className="native-tool native-dir-ws-btn is-ghost" disabled={busy} onClick={configureGlobalWorkspace}>
                    {t("更换", "Change")}
                  </button>
                </>
              ) : (
                <button type="button" className="native-tool native-dir-ws-btn is-action" disabled={busy} onClick={configureGlobalWorkspace}>
                  {t("选择目录", "Choose")}
                </button>
              )}
            </div>
          </div>
        ) : null}
        {noticeBanner}
        {conversationId ? (() => {
          const chatLinkedElsewhere = sortedProjects.some(item => item.sourceConversationIds.includes(conversationId) || item.sidecarConversationIds?.includes(conversationId));
          return !chatLinkedElsewhere ? (
            <div className="native-dir-chat-card" aria-label={t("当前对话快捷建项", "Start project from current chat")}>
              <div className="native-dir-chat-head">
                <span className="native-chat-platform-icon" aria-hidden="true">
                  <AIPlatformIcon platform={conversationPlatformGroup(platformLabel || conversationId.split(":")[0])} />
                </span>
                <div className="native-dir-chat-copy">
                  <strong title={chatTitle}>{chatTitle}</strong>
                  <small>{platformLabel ? `${platformLabel} · ` : ""}{t("尚未归属项目", "Not in a project yet")}</small>
                </div>
              </div>
              <button
                type="button"
                className="native-primary native-dir-quick-create"
                disabled={busy}
                onClick={quickCreateProjectFromChat}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{busy ? t("正在新建…", "Creating…") : t("用此对话新建项目", "New project from this chat")}</span>
              </button>
            </div>
          ) : null;
        })() : null}

        <div className="native-dir-section-head">
          <h2>{sortedProjects.length > 0 ? t(`全部项目 · ${sortedProjects.length}`, `All projects · ${sortedProjects.length}`) : t("全部项目", "All projects")}</h2>
          <button type="button" className="native-tool native-new" disabled={busy} onClick={startProject}>
            <Plus size={13} aria-hidden="true" />{t("新建项目", "New project")}
          </button>
        </div>

        {sortedProjects.length ? <ul className="native-project-list">{sortedProjects.map(item => {
          const totalSources = new Set([...item.sourceConversationIds, ...item.sidecarConversationIds ?? []]).size;
          const isChatLinked = Boolean(conversationId && (item.sourceConversationIds.includes(conversationId) || item.sidecarConversationIds?.includes(conversationId)));
          return <li key={projectIdentity(item)}>
            <button type="button" onClick={() => selectProject(projectIdentity(item))} aria-label={item.title} title={item.title}>
              <span className="native-project-list-icon"><FolderGit2 size={16} aria-hidden="true" /></span>
              <span className="native-project-list-text"><strong>{item.title}</strong><small>
                {isChatLinked ? <em className="native-list-linked-tag">{t("当前对话", "This chat")}</em> : null}
                {totalSources > 0 && <span>{t(`${totalSources} 条对话`, `${totalSources} ${totalSources === 1 ? "chat" : "chats"}`)}</span>}
                <time dateTime={new Date(item.updatedAt).toISOString()}>{projectDate.format(item.updatedAt)}</time>
              </small></span>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </li>;
        })}</ul> : loaded ? <p className="native-project-list-empty">{t("还没有项目。点上方一键新建，或新建项目开始整理。", "No projects yet. Create one above to organize your cross-AI chats.")}</p> : null}
      </section> : editing ? <Suspense fallback={<p role="status">{t("正在打开编辑器…", "Opening editor…")}</p>}><Editor
        key={editing.chapter?.id ?? "new"} title={editing.chapter?.title ?? ""} body={editing.chapter ? prepareEditableChapterBody(project, editing.chapter) : ""}
        compact zh={zh} onCancel={() => setEditing(undefined)} onSave={async (title, body) => {
          const next = await saveManualWikiChapter(project, editing.chapter, title, body, zh);
          await refresh(); setChapterId(next.activeSectionId); setEditing(undefined);
        }} /></Suspense> : documentOpen ? <ProjectDocumentReader project={project} zh={zh}
          scrollTop={documentPosition?.version === project.id ? documentPosition.top : 0}
          onBack={() => { setDocumentOpen(false); setDocumentPosition(undefined); }}
          onSource={(ref, top) => { setDocumentPosition({ version: project.id, top }); setSource({ project, ...ref }); }} /> : readingChapter ?
          <SidecarProjectWiki project={project} chapterId={chapterId} zh={zh} onRead={setChapterId} onOpen={openProject} compact showProjectTitle={false}
            onEdit={chapter => setEditing({ chapter })} onSource={(ref, quote) => setSource({ project, ...ref, quote })} /> : <>
        <ProjectSources
          project={project}
          zh={zh}
          busy={busy}
          syncRevision={syncRevision}
          conversationId={conversationId}
          chatTitle={chatTitle}
          platformLabel={platformLabel}
          linked={linked}
          canRefreshChat={Boolean(linked && canInsert && conversationId)}
          syncingChat={syncingChat}
          onRefreshChat={syncOnlyCurrentConversation}
          onAddCurrentChat={addConversation}
          onOpen={id => void run(() => navigate({ type: "ATLAS_OPEN_CONVERSATION", conversationId: id }))}
          onUnlink={unlinkFromList}
        />
        <div className="project-desk-tabs" role="tablist" aria-label={t("项目工作区", "Project workspace")} onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = tabs.findIndex(item => item.id === tab);
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + tabs.length + (event.key === "ArrowLeft" ? -1 : 1)) % tabs.length;
          setTab(tabs[next].id); event.currentTarget.querySelectorAll("button")[next]?.focus();
        }}>{tabs.map(({ id, cn, en, icon: Icon }) => <button key={id} type="button" role="tab" id={`${tabsId}-${id}`} aria-controls={`${tabsId}-panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
          data-drop-target={id === "assets" && notesDrop || undefined} onClick={() => setTab(id)}
          onDragOver={id === "assets" ? event => {
            if (busy || !isExternalStickyTextDrag(event.dataTransfer)) return;
            event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setNotesDrop(true);
          } : undefined} onDragLeave={id === "assets" ? () => setNotesDrop(false) : undefined}
          onDrop={id === "assets" ? event => {
            setNotesDrop(false);
            if (busy || !isExternalStickyTextDrag(event.dataTransfer)) return;
            const { text, truncated } = extractDroppedStickyText(event.dataTransfer);
            if (!text) return;
            event.preventDefault();
            void run(async () => {
              await saveProjectSticky(projectIdentity(project), { id: crypto.randomUUID(), text, updatedAt: Date.now() });
              setTab("assets");
              setAssetView("notes");
              setExternalNoteSignal({ id: Date.now(), message: truncated ? t("已保存前 2000 字为新便利贴", "Saved the first 2,000 characters as a sticky note") : t("已拖入为新便利贴", "Saved dropped text as a sticky note") });
            });
          } : undefined}><Icon size={14} aria-hidden="true" /><span>{t(cn, en)}</span>
          </button>)}</div>
        <div role="tabpanel" id={`${tabsId}-panel-${tab}`} aria-labelledby={`${tabsId}-${tab}`}>
          {noticeBanner}
          {tab === "handoff" ? <>
            <ProjectContextCards key={projectIdentity(project)} project={project} previous={previous} zh={zh} canInsert={canInsert}
              conversationId={conversationId} busy={busy || syncingChat} syncRevision={syncRevision}
              workspaceStatus={workspaceStatus} syncingWorkspace={syncingWorkspace}
              incomingWorkspaceDoc={incomingWorkspaceDoc} onClearIncomingWorkspaceDoc={() => setIncomingWorkspaceDoc(undefined)}
              onSyncWorkspace={runWorkspaceSync}
              onInsert={insertContext} onAttach={attachProgress} onDragDocument={armDragDocument}
              onNotify={notify}
              onSave={async (base, draft, agentToken) => {
                const saved = agentToken ? await applyLocalAgentDraft(base, agentToken, zh) : await saveAgentMarkdown(base, draft, zh);
                await refresh();
                notify({ kind: "info", text: t("已保存总结文档。", "Summary document saved.") });
                return saved;
              }}
              onDeleteDocument={async base => {
                await clearProjectMarkdownDocument(base, zh);
                await refresh();
                notify({ kind: "info", text: t("已删除总结文档。", "Summary document removed.") });
              }}
              onRead={() => { setDocumentOpen(true); notify(null); void refresh().catch(() => undefined); }}
              onCopy={text => void run(async () => { await navigator.clipboard.writeText(text); notify({ kind: "info", text: t("已复制 Markdown。", "Markdown copied.") }); })} />
            {!imported && <SidecarProjectWiki project={project} zh={zh} onRead={setChapterId} onOpen={openProject} compact showProjectTitle={false}
              onAdd={() => setEditing({})} onEdit={chapter => setEditing({ chapter })} onSource={(ref, quote) => setSource({ project, ...ref, quote })} />}
          </> : <ProjectDesk key={projectIdentity(project)} projectId={projectIdentity(project)} conversationId={conversationId}
            canAttach={canInsert} view={assetView} onViewChange={setAssetView} zh={zh} externalNoteSignal={assetView === "notes" ? externalNoteSignal : undefined} />}
        </div>
      </>}
      {(creating || reading || editing) ? noticeBanner : null}
    </div>
  </main>;
}
