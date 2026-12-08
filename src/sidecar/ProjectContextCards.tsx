import { Check, ChevronDown, Copy, Layers, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ReaderGuide } from "../canvas/components/ReaderGuide";
import { groupProjectPageVersions, useProjectPages } from "../canvas/hooks/useProjectPages";
import type { AgentMarkdownDraft } from "../shared/agent-markdown";
import type { FocusSession } from "../shared/focus-session";
import {
  buildWorkspaceCombinedPrompt,
  buildWorkspacePagePrompt,
  buildWorkspaceProgressPrompt,
  mapPageFocusToProgressFocus,
  readDefaultAgentMode,
  type WorkspaceAgentMode,
  type WorkspaceIncomingDocument,
  type WorkspacePageFocus,
  type WorkspaceProgressFocus,
  type WorkspaceRootStatus,
  type WorkspaceSyncResult,
} from "../shared/local-workspace";
import { projectIdentity } from "../shared/project-continuation";
import { PROJECT_FILE_DRAG, PROJECT_PROGRESS_MAX_BYTES, projectProgressFilename } from "../shared/project-files";
import { PROJECT_PAGE_SIGNAL, type ProjectPage, type ProjectPageMessage } from "../shared/project-pages";
import { agentProjectSourceIds, previewAgentMarkdown } from "../storage/agent-markdown";
import { syncProjectWorkspace } from "../storage/local-workspace";
import { PROJECT_CONTEXT_DRAG } from "../storage/project-desk";
import { deleteProjectPage } from "../storage/project-pages";
import { sendSidecarMessage } from "./host";
import { projectContext } from "./project-context";

function formatWorkspaceError(error: unknown, zh: boolean): string {
  const code = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "workspace_unconfigured": return zh ? "请先选择一个本地工作目录。" : "Choose a local workspace folder first.";
    case "workspace_needs_permission": return zh ? "请重新授权访问本地工作目录。" : "Re-authorize access to the local workspace folder.";
    case "workspace_folder_in_use": return zh ? "该目录已关联其他项目，请更换目录后重试。" : "This folder belongs to another project.";
    case "project_changed": return zh ? "项目刚有变化，请再点一次同步。" : "Project changed. Click Sync again.";
    case "disk_document_changed": return zh ? "预览后磁盘上的 项目进展.md 又有改动，请重新点一次同步。" : "项目进展.md changed on disk after preview. Click Sync again.";
    case "document_too_large": return zh ? "项目进展.md 体积超过上限。" : "Project progress file exceeds the size limit.";
    default: return error instanceof Error && error.message ? error.message : (zh ? "同步未完成，请重试。" : "Sync did not finish. Try again.");
  }
}

export function ProjectContextCards({
  project,
  previous,
  zh,
  canInsert,
  busy,
  workspaceStatus = { state: "unsupported" },
  syncingWorkspace = false,
  incomingWorkspaceDoc,
  onClearIncomingWorkspaceDoc,
  onSyncWorkspace,
  onRead,
  onDragDocument,
  onSave,
  onDeleteDocument,
  onNotify,
}: {
  project: FocusSession;
  previous?: FocusSession;
  zh: boolean;
  canInsert: boolean;
  busy: boolean;
  conversationId?: string;
  syncRevision?: number;
  workspaceStatus?: WorkspaceRootStatus;
  syncingWorkspace?: boolean;
  incomingWorkspaceDoc?: { base: FocusSession; incoming: WorkspaceIncomingDocument };
  onClearIncomingWorkspaceDoc?: () => void;
  onSyncWorkspace?: (options?: { forcePick?: boolean; silent?: boolean; pullChat?: boolean | "if-missing" }) => Promise<WorkspaceSyncResult | undefined>;
  onInsert?: (text: string) => void;
  onCopy?: (text: string) => void;
  onRead: () => void;
  onAttach?: (draftToken?: string) => void;
  onDragDocument?: (token: string) => void;
  onSave: (base: FocusSession, draft: AgentMarkdownDraft, agentToken?: string) => Promise<FocusSession | void>;
  onDeleteDocument?: (base: FocusSession) => Promise<void>;
  onNotify?: (notice: { kind: "info" | "error"; text: string } | null) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const context = useMemo(() => projectContext(project, previous, zh), [project, previous, zh]);
  const projectId = projectIdentity(project);
  const projectSources = useMemo(() => agentProjectSourceIds(project), [project]);
  const hasSources = projectSources.length > 0;
  const filename = projectProgressFilename(zh);

  // Interactive HTML pages synced from project root *.html (with legacy pages/*.html fallback).
  const { pages } = useProjectPages(true, projectId);
  const pageGroups = useMemo(() => groupProjectPageVersions(pages), [pages]);

  const [pending, setPending] = useState<{
    base: FocusSession;
    name: string;
    draft: AgentMarkdownDraft;
    conflict?: boolean;
    fromWorkspace?: boolean;
    diskHash?: string;
  }>();
  const [confirmRemove, setConfirmRemove] = useState<{ kind: "doc" } | { kind: "page"; page: ProjectPage }>();
  const [editing, setEditing] = useState(false);
  const [overwritingDisk, setOverwritingDisk] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState("");
  const [agentChooserOpen, setAgentChooserOpen] = useState(true);
  const [agentMode, setAgentMode] = useState<WorkspaceAgentMode>(() => readDefaultAgentMode());
  const [pageFocus, setPageFocus] = useState<WorkspacePageFocus>("custom");
  const [progressFocus, setProgressFocus] = useState<WorkspaceProgressFocus>("custom");
  const [pageTargetFilename, setPageTargetFilename] = useState<string>("__latest__");
  const [pageHint, setPageHint] = useState("");
  const [handoffGuide, setHandoffGuide] = useState<{
    kind: "progress" | "page" | "both";
    folder: string;
    prompt: string;
    copied: boolean;
    title: string;
  }>();

  useEffect(() => {
    if (!incomingWorkspaceDoc) return;
    if (projectIdentity(incomingWorkspaceDoc.base) !== projectId) return;
    setPending({
      base: incomingWorkspaceDoc.base,
      name: zh ? "本地工作区的 项目进展.md 已更新" : "项目进展.md updated on disk",
      draft: incomingWorkspaceDoc.incoming.draft,
      conflict: incomingWorkspaceDoc.incoming.conflict,
      fromWorkspace: true,
      diskHash: incomingWorkspaceDoc.incoming.hash,
    });
  }, [incomingWorkspaceDoc, projectId, zh]);

  const reportError = useCallback((text: string) => {
    if (onNotify) onNotify(text ? { kind: "error", text } : null);
    else setLocalError(text);
  }, [onNotify]);
  const reportInfo = useCallback((text: string) => {
    if (onNotify) onNotify({ kind: "info", text });
  }, [onNotify]);

  const overwriteDiskWithCurrent = async () => {
    if (!pending?.diskHash || syncingWorkspace || editing || overwritingDisk) return;
    setOverwritingDisk(true);
    reportError("");
    try {
      await syncProjectWorkspace(project, { zh, pushDocument: true, expectedDocumentHash: pending.diskHash });
      setPending(undefined);
      onClearIncomingWorkspaceDoc?.();
      reportInfo(t("已用扩展内的正文覆盖磁盘上的 项目进展.md。", "Overwrote disk 项目进展.md with the in-app version."));
    } catch (failure) {
      reportError(formatWorkspaceError(failure, zh));
    } finally {
      setOverwritingDisk(false);
    }
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard?.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const defaultTargetPage = useMemo(() => {
    if (pageTargetFilename === "__new__" || !pageGroups.length) return undefined;
    if (pageTargetFilename === "__latest__") return pageGroups[0]?.latest;
    return pageGroups.find(group => group.latest.filename === pageTargetFilename)?.latest ?? pageGroups[0]?.latest;
  }, [pageGroups, pageTargetFilename]);
  const selectedTargetValue = pageTargetFilename === "__new__"
    ? "__new__"
    : (defaultTargetPage?.filename ?? "__new__");

  const handOffToAgent = async (kind: "progress" | "page" | "both", existingPage?: ProjectPage) => {
    if (syncingWorkspace || disabled || !onSyncWorkspace) return;
    if (!hasSources && !context.document) {
      reportError(t("请先将至少 1 条对话关联到本项目，再交给 Agent 生成。", "Link at least one conversation to this project first."));
      return;
    }
    const result = await onSyncWorkspace({ silent: true, pullChat: "if-missing" });
    if (!result) return;
    setAgentChooserOpen(false);
    const hasProgressDoc = Boolean(context.document || result.documentUpdated || result.incomingDocument);
    const trimmedHint = pageHint.trim() || undefined;
    const delta = {
      editedMessagesCount: result.editedMessagesCount,
      removedMessagesCount: result.removedMessagesCount,
      totalMessagesCount: result.totalMessagesCount,
      addedConversations: result.addedConversations,
      updatedConversations: result.updatedConversations,
    };
    const prompt = kind === "progress"
      ? buildWorkspaceProgressPrompt({
        projectTitle: project.title,
        folderRelativePath: result.folderRelativePath,
        newMessagesCount: result.newMessagesCount,
        ...delta,
        focus: progressFocus,
        instruction: trimmedHint,
        zh,
      })
      : kind === "page"
        ? buildWorkspacePagePrompt({
          projectTitle: project.title,
          folderRelativePath: result.folderRelativePath,
          existingFilename: existingPage?.filename,
          hasProgressDoc,
          newMessagesCount: result.newMessagesCount,
          ...delta,
          focus: existingPage ? undefined : pageFocus,
          instruction: trimmedHint,
          zh,
        })
        : buildWorkspaceCombinedPrompt({
          projectTitle: project.title,
          folderRelativePath: result.folderRelativePath,
          newMessagesCount: result.newMessagesCount,
          ...delta,
          existingFilename: existingPage?.filename,
          focus: pageFocus,
          progressFocus: mapPageFocusToProgressFocus(pageFocus),
          instruction: trimmedHint,
          zh,
        });
    const copied = await copyText(prompt);
    const title = kind === "progress"
      ? (context.document ? t("更新总结文档", "Update summary doc") : t("生成总结文档", "Generate summary doc"))
      : kind === "both"
        ? (existingPage
          ? t(`更新文档 +「${existingPage.title}.html」`, `Update MD + ${existingPage.title}.html`)
          : t("同时生成总结文档 + 互动网页", "Generate Summary MD + Interactive HTML"))
        : existingPage
          ? t(`更新「${existingPage.title}.html」`, `Update ${existingPage.title}.html`)
          : t("生成互动网页", "Generate interactive HTML");
    setHandoffGuide({ kind, folder: result.folderRelativePath, prompt, copied, title });
    const emptyChats = result.emptyConversations ?? [];
    const emptyHint = emptyChats.length
      ? t(
        `（另有 ${emptyChats.length} 条对话暂无同步正文：${emptyChats.slice(0, 2).map(chat => chat.title).join("、")}${emptyChats.length > 2 ? " 等" : ""}）`,
        ` (${emptyChats.length} linked chat(s) have no synced messages yet: ${emptyChats.slice(0, 2).map(chat => chat.title).join(", ")}${emptyChats.length > 2 ? ", …" : ""})`,
      )
      : "";
    reportInfo((copied
      ? t("已写入工作区并复制 Agent 指令。", "Workspace updated and agent prompt copied.")
      : t("已写入工作区，请从下方复制 Agent 指令。", "Workspace updated. Copy the agent prompt below.")) + emptyHint);
  };

  const prepareDroppedFile = async (file: File) => {
    if (disabled) return;
    if (!/\.(?:md|markdown)$/iu.test(file.name) && file.type !== "text/markdown") {
      reportError(t("请选择 Markdown（.md）文件。", "Choose a Markdown (.md) file."));
      return;
    }
    if (file.size > PROJECT_PROGRESS_MAX_BYTES) {
      reportError(t("Markdown 文件过大，无法作为总结文档保存。", "This Markdown file is too large to save as the summary document."));
      return;
    }
    reportError("");
    setEditing(true);
    try {
      const draft = await previewAgentMarkdown(project, await file.text(), file.name, true);
      setPending({ base: project, name: file.name, draft });
    } catch (failure) {
      reportError(failure instanceof Error ? failure.message : t("无法读取该 Markdown 文件。", "Could not read that Markdown file."));
    } finally {
      setEditing(false);
    }
  };

  const savePending = async () => {
    if (!pending || editing) return;
    setEditing(true);
    reportError("");
    try {
      const saved = await onSave(pending.base, pending.draft);
      const fromWorkspace = pending.fromWorkspace;
      setPending(undefined);
      onClearIncomingWorkspaceDoc?.();
      if (fromWorkspace && saved && workspaceStatus.state === "ready") {
        await syncProjectWorkspace(saved, { zh }).catch(() => undefined);
      }
    } catch (failure) {
      reportError(failure instanceof Error ? failure.message : t("无法保存 Markdown。", "Could not save the Markdown file."));
    } finally {
      setEditing(false);
    }
  };

  const openPage = async (page: ProjectPage) => {
    try {
      const result = await sendSidecarMessage({ type: "ATLAS_OPEN_PAGE", pageId: page.id });
      if (!result?.ok) throw new Error();
    } catch {
      reportError(t("无法打开互动网页标签页，请重试。", "Could not open the interactive page tab."));
    }
  };

  const removeDocument = async () => {
    if (!onDeleteDocument || disabled) return;
    setConfirmRemove(undefined);
    setEditing(true);
    reportError("");
    try {
      await onDeleteDocument(project);
    } catch (failure) {
      reportError(failure instanceof Error ? failure.message : t("未能删除总结文档，请重试。", "Could not delete the summary document."));
    } finally {
      setEditing(false);
    }
  };

  const removePage = async (page: ProjectPage) => {
    setConfirmRemove(undefined);
    try {
      let deleted = false;
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        const reply = await chrome.runtime.sendMessage({
          type: "ATLAS_PAGE_DELETE",
          projectId,
          pageId: page.id,
        } satisfies ProjectPageMessage).catch(() => undefined) as { ok?: boolean } | undefined;
        deleted = Boolean(reply?.ok);
      }
      if (!deleted) {
        deleted = await deleteProjectPage(page.id, projectId);
        if (deleted && typeof chrome !== "undefined" && chrome.storage?.local?.set) {
          await chrome.storage.local.set({ [PROJECT_PAGE_SIGNAL]: { projectId, updatedAt: Date.now(), nonce: crypto.randomUUID() } }).catch(() => undefined);
        }
      }
      if (deleted) reportInfo(t("已移除该互动网页记录。", "Removed interactive page."));
      else reportError(t("未能移除该互动网页，请重试。", "Could not remove this page. Try again."));
    } catch {
      reportError(t("未能移除该互动网页，请重试。", "Could not remove this page. Try again."));
    }
  };

  const disabled = busy || editing || syncingWorkspace || overwritingDisk;
  const workspaceSupported = workspaceStatus.state !== "unsupported";
  const workspaceLinked = workspaceStatus.state === "ready" || workspaceStatus.state === "needs_permission";
  const pageDate = useMemo(
    () => new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    [zh],
  );
  const docBlob = useMemo(
    () => (context.document ? new Blob([context.document + "\n"], { type: "text/markdown" }) : undefined),
    [context.document],
  );
  const [docUrl, setDocUrl] = useState("");
  useEffect(() => {
    if (!docBlob || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setDocUrl("");
      return;
    }
    const next = URL.createObjectURL(docBlob);
    setDocUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [docBlob]);

  const focusOptions = [
    ["custom", "自由定制", "Custom", "按你的提示词自由发挥，留空则自动匹配", "Follow your own prompt; leave blank to auto-pick"],
    ["product", "产品全景", "Product", "回顾方案现状、决策依据与未决问题", "Review current design, decisions, and open questions"],
    ["study", "学习刷题", "Study", "接着学、复习知识点或验证独立作答", "Resume learning, review concepts, or practice recall"],
  ] as const;
  const progressFocusOptions = [
    ["custom", "自由定制", "Custom", "按你的提示词自由组织，留空则自动匹配", "Follow your own structure; leave blank to auto-pick"],
    ["project", "项目复盘", "Project", "当前状态与下一步、关键转向与验证清单", "Current state, next steps, pivots, and checklist"],
    ["study", "学习笔记", "Study", "概念公式、卡点纠偏与代表母题", "Concepts, misconceptions, and key worked archetypes"],
    ["research", "调研对比", "Research", "硬约束、多维对比表与场景推荐", "Hard constraints, comparison table, and picks"],
    ["writing", "写作构思", "Writing", "当前最佳成稿、风格边界与备选演进", "Ready-to-use draft, tone rules, and evolution"],
  ] as const;
  const activeFocusDesc = focusOptions.find(([value]) => value === pageFocus) ?? focusOptions[0];
  const activeProgressDesc = progressFocusOptions.find(([value]) => value === progressFocus) ?? progressFocusOptions[0];
  const isCustomMode = agentMode === "progress" ? progressFocus === "custom" : pageFocus === "custom";
  const hintPlaceholder = isCustomMode
    ? (agentMode === "progress"
      ? t("例如：按结论 → 依据 → 待确认整理速查表…", "e.g. Organize as conclusions → evidence → open items…")
      : t("例如：做成 5 天行程时间轴，或面试题折叠卡…", "e.g. Build a 5-day itinerary or interview flashcards…"))
    : agentMode === "progress"
      ? (progressFocus === "study"
        ? t("补充要求，如“完整保留第 3 题推导”（可选）", "Optional focus, e.g. keep full steps for Q3")
        : progressFocus === "research"
          ? t("补充要求，如“按成本和延迟做对比表”（可选）", "Optional focus, e.g. compare by cost & latency")
          : progressFocus === "writing"
            ? t("补充要求，如“保留开篇金句与风格禁忌”（可选）", "Optional focus, e.g. keep favorite opening lines & tone rules")
            : t("补充要求，如“突出技术取舍与下一步”（可选）", "Optional focus, e.g. emphasize trade-offs & next steps"))
      : t("补充要求，如“重点拆解架构对比”（可选）", "Optional idea, e.g. focus on architecture");

  return (
    <section className="native-context" aria-label={t("项目文档", "Project documents")}>
      {workspaceSupported && onSyncWorkspace ? (
        <div className={`native-agent-launcher${agentChooserOpen ? " is-open" : ""}`}>
          <button
            type="button"
            className="native-agent-launcher-trigger"
            aria-expanded={agentChooserOpen}
            disabled={disabled}
            onClick={() => setAgentChooserOpen(open => !open)}
          >
            <span className="native-agent-launcher-label">
              <Sparkles size={13} aria-hidden="true" />
              <span>{syncingWorkspace ? t("正在准备…", "Preparing…") : t("交给 Agent 生成", "Generate with Agent")}</span>
            </span>
            <ChevronDown size={14} className="native-agent-launcher-chevron" aria-hidden="true" />
          </button>
          {agentChooserOpen ? (
            <div className="native-agent-chooser native-agent-compact-form" role="group" aria-label={t("选择生成内容", "Choose what to generate")}>
              <div className="native-agent-segmented" role="radiogroup" aria-label={t("生成类型", "Output type")}>
                {([
                  ["page", "互动网页", "Web page"],
                  ["progress", "总结文档", "Summary MD"],
                  ["both", "两者都要", "Both"],
                ] as const).map(([value, cn, en]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={agentMode === value}
                    className={`native-agent-seg-btn${agentMode === value ? " is-active" : ""}`}
                    disabled={disabled}
                    onClick={() => setAgentMode(value)}
                  >
                    {t(cn, en)}
                  </button>
                ))}
              </div>
              {agentMode === "progress" ? (
                <div className="native-agent-template-group">
                  <div className="native-agent-focus-chips" role="group" aria-label={t("总结文档模板", "Summary document profile")}>
                    {progressFocusOptions.map(([value, cn, en]) => (
                      <button
                        key={value}
                        type="button"
                        className="native-agent-focus-chip"
                        aria-pressed={progressFocus === value}
                        disabled={disabled}
                        onClick={() => setProgressFocus(value)}
                      >
                        {t(cn, en)}
                      </button>
                    ))}
                  </div>
                  <p className="native-agent-template-desc">{t(activeProgressDesc[3], activeProgressDesc[4])}</p>
                </div>
              ) : (
                <div className="native-agent-template-group">
                  <div className="native-agent-focus-chips" role="group" aria-label={agentMode === "both" ? t("统一生成模板", "Unified output template") : t("互动网页模板", "Interactive page template")}>
                    {focusOptions.map(([value, cn, en]) => (
                      <button
                        key={value}
                        type="button"
                        className="native-agent-focus-chip"
                        aria-pressed={pageFocus === value}
                        disabled={disabled}
                        onClick={() => setPageFocus(value)}
                      >
                        {t(cn, en)}
                      </button>
                    ))}
                  </div>
                  <p className="native-agent-template-desc">{t(activeFocusDesc[3], activeFocusDesc[4])}</p>
                </div>
              )}
              {agentMode !== "progress" && pageGroups.length > 0 ? (
                <label className="native-agent-target-row">
                  <span>{t("网页目标", "Page target")}</span>
                  <select
                    aria-label={t("选择网页更新目标", "Choose target interactive page")}
                    value={selectedTargetValue}
                    disabled={disabled}
                    onChange={event => setPageTargetFilename(event.target.value)}
                  >
                    {pageGroups.map(({ latest }) => (
                      <option key={latest.id} value={latest.filename ?? ""}>
                        {t(`原地更新：${latest.filename ?? `${latest.title}.html`}`, `Update in place: ${latest.filename ?? `${latest.title}.html`}`)}
                      </option>
                    ))}
                    <option value="__new__">{t("+ 新建一份互动网页", "+ Create new HTML page")}</option>
                  </select>
                </label>
              ) : null}
              {isCustomMode ? (
                <textarea
                  rows={2}
                  className="native-agent-hint-input native-agent-hint-textarea"
                  value={pageHint}
                  disabled={disabled}
                  aria-label={t("自定义提示词（可选）", "Custom prompt (optional)")}
                  placeholder={hintPlaceholder}
                  onChange={event => setPageHint(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void handOffToAgent(agentMode, agentMode === "progress" ? undefined : defaultTargetPage);
                    }
                  }}
                />
              ) : (
                <input
                  type="text"
                  className="native-agent-hint-input"
                  value={pageHint}
                  disabled={disabled}
                  aria-label={t("补充想法（可选）", "Optional instruction")}
                  placeholder={hintPlaceholder}
                  onChange={event => setPageHint(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handOffToAgent(agentMode, agentMode === "progress" ? undefined : defaultTargetPage);
                    }
                  }}
                />
              )}
              {workspaceStatus.state === "unconfigured" ? (
                <p className="native-agent-ws-hint">
                  {t("首次使用需选一个本地文件夹，用来把对话导出给 Codex / Claude Code 读取（选一次后所有项目共用）。", "First time: pick one local folder to export chats for Codex / Claude Code (shared by all projects).")}
                </p>
              ) : workspaceStatus.state === "needs_permission" ? (
                <p className="native-agent-ws-hint is-warn">
                  {t(`浏览器需要重新授权写入「${workspaceStatus.name}」，点击下方按钮后允许编辑即可。`, `Re-authorize write access to "${workspaceStatus.name}" to sync.`)}
                </p>
              ) : null}
              <button
                type="button"
                className="native-agent-run-btn"
                disabled={disabled}
                onClick={() => void handOffToAgent(agentMode, agentMode === "progress" ? undefined : defaultTargetPage)}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>
                  {syncingWorkspace
                    ? t("正在准备指令…", "Preparing prompt…")
                    : workspaceStatus.state === "unconfigured"
                      ? t("选择保存目录并复制指令", "Choose folder & copy prompt")
                      : workspaceStatus.state === "needs_permission"
                        ? t("授权目录并复制指令", "Authorize folder & copy prompt")
                        : t("复制 Agent 指令", "Copy Agent prompt")}
                </span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {handoffGuide ? (
        <section className="native-agent-handoff-strip" role="status" aria-label={t("交给本机 Agent 下一步", "Next step in your local agent")}>
          <div className="native-handoff-top">
            <span className="native-handoff-status">
              <Check size={12} aria-hidden="true" />
              <span>
                {handoffGuide.copied
                  ? t("指令已复制 · 粘贴给 Codex / Claude Code 运行", "Prompt copied · paste into Codex / Claude Code")
                  : t("已就绪 · 请复制指令交给 Agent 运行", "Ready · copy the prompt for your Agent")}
              </span>
            </span>
            <button
              type="button"
              className="native-agent-guide-close"
              aria-label={t("关闭提示", "Close guide")}
              onClick={() => setHandoffGuide(undefined)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="native-handoff-actions">
            {onSyncWorkspace ? (
              <button
                type="button"
                className="native-handoff-read-btn"
                disabled={disabled}
                onClick={() => void (async () => {
                  const res = await onSyncWorkspace({ pullChat: false });
                  if (res && (res.incomingDocument || res.pages.length > 0)) {
                    setHandoffGuide(undefined);
                  }
                })()}
              >
                <RefreshCw size={12} className={syncingWorkspace ? "spin" : undefined} aria-hidden="true" />
                <span>{syncingWorkspace ? t("读取中…", "Reading…") : t("读取最新产出", "Load outputs")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="native-tool native-handoff-copy-btn"
              onClick={() => void (async () => {
                const ok = await copyText(handoffGuide.prompt);
                setHandoffGuide(current => (current ? { ...current, copied: ok } : current));
                if (ok) reportInfo(t("已再次复制 Agent 指令。", "Copied agent prompt again."));
              })()}
            >
              <Copy size={12} aria-hidden="true" />
              <span>{t("重复制", "Copy")}</span>
            </button>
          </div>
        </section>
      ) : null}

      <article
        className="native-context-card native-progress-card native-hero-card native-sibling-card native-outputs-card"
        data-kind="document"
        data-dragging={dragging || undefined}
        onDragOver={event => {
          if (disabled || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragging(true);
        }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
        onDrop={event => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault(); setDragging(false);
          if (event.dataTransfer.files.length === 1) void prepareDroppedFile(event.dataTransfer.files[0]);
          else reportError(t("一次请选择一份总结文档。", "Choose one summary Markdown file at a time."));
        }}
        onPaste={event => {
          if (disabled || event.clipboardData.files.length !== 1) return;
          event.preventDefault(); void prepareDroppedFile(event.clipboardData.files[0]);
        }}
      >
        <div className="native-outputs-head">
          <h2 className="native-sibling-title-with-count">
            <Layers size={13} className="native-outputs-icon" aria-hidden="true" />
            <span>{t("项目产出", "Project outputs")}</span>
            {(context.document ? 1 : 0) + pageGroups.length > 0 ? (
              <small className="native-sibling-count">{(context.document ? 1 : 0) + pageGroups.length}</small>
            ) : null}
          </h2>
          {workspaceSupported && onSyncWorkspace ? (
            <button
              type="button"
              className="native-tool native-outputs-refresh-btn"
              disabled={disabled}
              aria-label={t("读取最新产出", "Reload outputs")}
              title={t("从本地工作区读取最新 .md 与 .html 产出", "Load latest .md and .html outputs from workspace")}
              onClick={() => void onSyncWorkspace({ pullChat: false })}
            >
              <RefreshCw size={12} className={syncingWorkspace ? "spin" : undefined} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <div className="native-outputs-body">

        {!pending ? (
          context.document || pageGroups.length > 0 ? (
            <ul className="native-pages-list" aria-label={t("项目产出文件", "Project output files")}>
              {context.document ? (
                <li
                  className="native-page-card native-doc-file-card"
                  draggable={!disabled}
                  onDragStart={event => {
                    if (disabled) { event.preventDefault(); return; }
                    const token = crypto.randomUUID();
                    event.dataTransfer.effectAllowed = "copy";
                    if (docBlob && docUrl) {
                      event.dataTransfer.setData("DownloadURL", `text/markdown:${filename}:${docUrl}`);
                      event.dataTransfer.items?.add(new File([docBlob], filename, { type: "text/markdown" }));
                    }
                    if (canInsert && onDragDocument) {
                      event.dataTransfer.setData(PROJECT_FILE_DRAG, token);
                      onDragDocument(token);
                    } else {
                      event.dataTransfer.setData("text/plain", context.document);
                      event.dataTransfer.setData(PROJECT_CONTEXT_DRAG, "document");
                    }
                  }}
                >
                  <div className="native-page-row">
                    <div
                      role="button"
                      tabIndex={0}
                      className="native-page-open"
                      title={t("点击阅读正文，或拖入 AI 输入框作为附件", "Click to read, or drag into AI chat as file")}
                      onClick={onRead}
                      onKeyDown={event => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onRead();
                        }
                      }}
                    >
                      <span className="native-page-file-badge" aria-hidden="true">MD</span>
                      <span className="native-page-copy">
                        <strong><span>{filename}</span></strong>
                        <small className="native-page-meta">
                          <time dateTime={new Date(project.updatedAt).toISOString()}>{pageDate.format(project.updatedAt)}</time>
                          <span>·</span>
                          <span>{t("拖入对话框", "Drag to chat")}</span>
                        </small>
                      </span>
                    </div>
                    <div className="native-page-actions">
                      {workspaceSupported && onSyncWorkspace ? (
                        <button
                          type="button"
                          draggable={false}
                          className="native-tool native-page-icon-btn"
                          disabled={disabled}
                          aria-label={t("更新总结文档", "Update summary document")}
                          title={t("Agent 更新", "Update with Agent")}
                          onClick={() => void handOffToAgent("progress")}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                      {onDeleteDocument ? (
                        <button
                          type="button"
                          draggable={false}
                          className="native-tool native-page-icon-btn is-danger"
                          disabled={disabled}
                          aria-label={t("删除总结文档", "Delete summary document")}
                          title={t("删除", "Delete")}
                          onClick={() => setConfirmRemove({ kind: "doc" })}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {confirmRemove?.kind === "doc" ? (
                    <div className="native-inline-confirm-row" role="alert">
                      <span>{workspaceLinked ? t("从列表移除？（本地文件保留）", "Remove from list? (disk file kept)") : t("清空当前总结文档？", "Clear summary document?")}</span>
                      <div className="native-inline-confirm-actions">
                        <button type="button" className="native-tool native-inline-danger" disabled={disabled} onClick={() => void removeDocument()}>{t("移除", "Remove")}</button>
                        <button type="button" className="native-tool" disabled={disabled} onClick={() => setConfirmRemove(undefined)}>{t("取消", "Cancel")}</button>
                      </div>
                    </div>
                  ) : null}
                </li>
              ) : null}
              {pageGroups.map(({ latest, versions }) => (
                <li key={latest.id} className="native-page-card">
                  <div className="native-page-row">
                    <button
                      type="button"
                      className="native-page-open"
                      title={t("点击打开互动网页预览", "Click to open interactive preview")}
                      onClick={() => void openPage(latest)}
                    >
                      <span className="native-page-file-badge" aria-hidden="true">HTML</span>
                      <span className="native-page-copy">
                        <strong>
                          <span>{latest.filename ?? `${latest.title}.html`}</span>
                          {versions.length > 1 ? <em className="native-page-version">v{latest.version}</em> : null}
                        </strong>
                        <small className="native-page-meta">
                          <time dateTime={new Date(latest.updatedAt).toISOString()}>{pageDate.format(latest.updatedAt)}</time>
                          {latest.origin === "workspace" ? <><span>·</span><span>{t("本地目录", "Workspace")}</span></> : null}
                        </small>
                      </span>
                    </button>
                    <div className="native-page-actions">
                      {workspaceSupported && onSyncWorkspace ? (
                        <button
                          type="button"
                          className="native-tool native-page-icon-btn"
                          disabled={disabled}
                          aria-label={t("更新互动网页", "Update interactive page")}
                          title={t("Agent 更新", "Update with Agent")}
                          onClick={() => void handOffToAgent("page", latest)}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="native-tool native-page-icon-btn is-danger"
                        disabled={disabled}
                        aria-label={t("删除互动网页", "Delete interactive page")}
                        title={t("删除", "Delete")}
                        onClick={() => setConfirmRemove({ kind: "page", page: latest })}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {confirmRemove?.kind === "page" && confirmRemove.page.id === latest.id ? (
                    <div className="native-inline-confirm-row" role="alert">
                      <span>{latest.origin === "workspace" ? t("从列表移除？（本地文件保留）", "Remove from list? (disk file kept)") : t("移除该互动网页？", "Remove this page?")}</span>
                      <div className="native-inline-confirm-actions">
                        <button type="button" className="native-tool native-inline-danger" disabled={disabled} onClick={() => void removePage(latest)}>{t("移除", "Remove")}</button>
                        <button type="button" className="native-tool" disabled={disabled} onClick={() => setConfirmRemove(undefined)}>{t("取消", "Cancel")}</button>
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="native-outputs-empty">
              {t("暂无产出 · 点上方生成，或直接拖入 .md", "No outputs yet · Generate above or drop a .md file")}
            </p>
          )
        ) : null}

        {pending ? (
          <section className="native-progress-preview" aria-label={t("导入预览", "Import preview")}>
            <strong>{pending.name}</strong>
            <p>{pending.conflict
              ? t("扩展内正文与本地文件均有改动，请选择以哪份为准。", "Both the extension copy and disk file changed. Choose which one to keep.")
              : context.document
                ? t("预览确认后将更新当前项目正文。", "Review before updating the project document.")
                : t("预览确认后保存为项目正文。", "Review before saving as the project document.")}</p>
            {pending.draft.unresolved.length > 0 ? (
              <p>{t("部分引用无法定位原文。", "Some source links could not be resolved.")}</p>
            ) : null}
            <div className="native-progress-preview-body" onClick={event => { if ((event.target as Element).closest("a")) event.preventDefault(); }}>
              <ReaderGuide complete document content={pending.draft.sections[0].body} zh={zh} />
            </div>
            <div className="native-task-actions">
              <button type="button" className="native-tool native-primary" disabled={editing || syncingWorkspace || overwritingDisk} onClick={() => void savePending()}>
                {t("保存这版", "Save this version")}
              </button>
              {pending.conflict && pending.diskHash ? (
                <button type="button" className="native-tool" disabled={editing || syncingWorkspace || overwritingDisk} onClick={() => void overwriteDiskWithCurrent()}>
                  {t("用扩展版覆盖磁盘", "Overwrite disk")}
                </button>
              ) : null}
              <button type="button" className="native-tool" disabled={editing} onClick={() => { setPending(undefined); onClearIncomingWorkspaceDoc?.(); reportError(""); }}>
                {t("取消", "Cancel")}
              </button>
            </div>
          </section>
        ) : null}

        {!onNotify && localError ? <p className="native-progress-error" role="alert">{localError}</p> : null}
        </div>
      </article>
    </section>
  );
}
