import { ArrowDownToLine, ArrowUpRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AUTO_SYNC_KEY, AUTO_SYNC_SCOPE_KEY, SYNC_ACTIVITY_KEY, type AutoSyncScope, type SyncActivity } from "../../shared/conversation-sync";
import type { AtlasMessage, CaptureCommandResponse } from "../../shared/messages";
import { conversationPlatformGroup, platformName } from "../../shared/platforms";
import { AIPlatformIcon } from "./AIPlatformIcon";

function formatItemLabel(item: SyncActivity, zh: boolean): string {
  if (item.status === "synced") return zh ? "已同步" : "Synced";
  if (item.change === "imported") {
    return item.messageCount && item.messageCount > 0
      ? (zh ? `新对话 · ${item.messageCount} 条` : `New · ${item.messageCount}`)
      : (zh ? "新对话" : "New chat");
  }
  if (item.addedCount && item.addedCount > 0) {
    return zh ? `+${item.addedCount} 条消息` : `+${item.addedCount} msgs`;
  }
  if (item.changedCount && item.changedCount > 0) {
    return zh ? "有修订" : "Edited";
  }
  return zh ? "有更新" : "Updated";
}

function formatPendingSummary(pendingItems: SyncActivity[], checking: boolean, zh: boolean): string {
  if (checking) return zh ? "正在检查…" : "Checking…";
  if (!pendingItems.length) return zh ? "暂无待同步" : "Nothing pending";
  const newCount = pendingItems.filter(item => item.change === "imported").length;
  const updatedCount = pendingItems.length - newCount;
  const addedMessages = pendingItems.reduce((sum, item) => sum + (item.change === "updated" ? (item.addedCount ?? 0) : 0), 0);
  if (newCount > 0 && updatedCount > 0) {
    return zh ? `${newCount} 新对话 · ${updatedCount} 更新` : `${newCount} new · ${updatedCount} updated`;
  }
  if (newCount > 0) {
    return zh ? `${newCount} 条新对话` : `${newCount} new`;
  }
  if (addedMessages > 0) {
    return zh ? `${updatedCount} 有更新 · +${addedMessages}` : `${updatedCount} updated · +${addedMessages}`;
  }
  return zh ? `${pendingItems.length} 条待同步` : `${pendingItems.length} pending`;
}

export function ConversationSyncPanel({ zh, preview, compact = false, onExport, linkedConversationIds, workspaceReady }: {
  zh: boolean; preview?: boolean; compact?: boolean; onExport?: () => void;
  linkedConversationIds?: ReadonlySet<string>; workspaceReady?: boolean;
}) {
  const available = !preview && typeof chrome !== "undefined" && Boolean(chrome.runtime?.id && chrome.storage?.local?.get);
  const [automatic, setAutomatic] = useState(false);
  const [autoScope, setAutoScope] = useState<AutoSyncScope>("linked");
  const [activity, setActivity] = useState<SyncActivity[]>([]);
  const [checking, setChecking] = useState(false);
  const [changingMode, setChangingMode] = useState(false);
  const [syncing, setSyncing] = useState<string>();
  const [syncAllState, setSyncAllState] = useState<{ done: number; total: number }>();
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const checkFlight = useRef<Promise<void>>();
  const applyActivity = (value: unknown) => setActivity(Array.isArray(value) ? value : []);

  const check = useCallback((requested: boolean) => {
    if (!available || checkFlight.current) return checkFlight.current;
    setChecking(true);
    if (requested) setMessage("");
    const request = Promise.resolve().then(async () => {
      const result = await chrome.runtime.sendMessage({ type: "ATLAS_CHECK_OPEN_SYNC" } satisfies AtlasMessage) as { ok?: boolean; open?: number; connected?: number } | undefined;
      if (requested && !result?.ok) throw Error("Check failed");
      if (requested && result?.open === 0) setMessage(zh ? "打开受支持的 AI 对话后即可检测。" : "Open a conversation on a supported AI site to check for messages.");
      else if (requested && result?.connected === 0) setMessage(zh ? "暂未连接到打开的对话，请刷新原网页。" : "Could not connect to an open conversation. Refresh its page and try again.");
    }).catch(() => {
      if (requested) setMessage(zh ? "检测未完成，请重试。" : "The check did not finish. Try again.");
    }).finally(() => { checkFlight.current = undefined; setChecking(false); });
    checkFlight.current = request;
    return request;
  }, [available, zh]);

  useEffect(() => {
    if (!available) return;
    let active = true;
    const updated = new Set<string>();
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      if (changes[AUTO_SYNC_KEY]) { updated.add(AUTO_SYNC_KEY); setAutomatic(changes[AUTO_SYNC_KEY].newValue === true); }
      if (changes[AUTO_SYNC_SCOPE_KEY]) {
        updated.add(AUTO_SYNC_SCOPE_KEY);
        const val = changes[AUTO_SYNC_SCOPE_KEY].newValue;
        setAutoScope(val === "all" ? "all" : "linked");
      }
      if (changes[SYNC_ACTIVITY_KEY]) { updated.add(SYNC_ACTIVITY_KEY); applyActivity(changes[SYNC_ACTIVITY_KEY].newValue); }
    };
    chrome.storage.onChanged?.addListener(changed);
    void chrome.storage.local.get([AUTO_SYNC_KEY, AUTO_SYNC_SCOPE_KEY, SYNC_ACTIVITY_KEY]).then(data => {
      if (!active) return;
      if (!updated.has(AUTO_SYNC_KEY)) setAutomatic(data[AUTO_SYNC_KEY] === true);
      if (!updated.has(AUTO_SYNC_SCOPE_KEY)) setAutoScope(data[AUTO_SYNC_SCOPE_KEY] === "all" ? "all" : "linked");
      if (!updated.has(SYNC_ACTIVITY_KEY)) applyActivity(data[SYNC_ACTIVITY_KEY]);
      void check(false);
    }).catch(() => undefined);
    return () => { active = false; chrome.storage.onChanged?.removeListener(changed); };
  }, [available, check]);

  const toggleAuto = async () => {
    if (changingMode) return;
    setChangingMode(true);
    setMessage("");
    try {
      await chrome.storage.local.set({ [AUTO_SYNC_KEY]: !automatic });
      setAutomatic(!automatic);
      if (!automatic) { await checkFlight.current; await check(false); }
    } catch { setMessage(zh ? "无法保存自动同步设置。" : "Could not save the auto-sync setting."); }
    finally { setChangingMode(false); }
  };

  const changeAutoScope = async (nextScope: AutoSyncScope) => {
    if (changingMode || nextScope === autoScope) return;
    setChangingMode(true);
    setMessage("");
    try {
      await chrome.storage.local.set({ [AUTO_SYNC_SCOPE_KEY]: nextScope });
      setAutoScope(nextScope);
      if (automatic) { await checkFlight.current; await check(false); }
    } catch { setMessage(zh ? "无法保存自动同步范围。" : "Could not save the auto-sync scope."); }
    finally { setChangingMode(false); }
  };

  const sync = async (item: SyncActivity) => {
    setSyncing(item.id);
    setMessage("");
    try {
      const result = await chrome.runtime.sendMessage({ type: "ATLAS_SYNC_DETECTED", conversationId: item.id } satisfies AtlasMessage) as CaptureCommandResponse | undefined;
      if (!result?.ok) {
        setMessage(result?.code === "needs_tab"
          ? (zh ? "请打开这条对话的原网页，或刷新已打开的网页后重试。" : "Open or refresh the original conversation, then try again.")
          : (zh ? "同步未完成，请等回复结束后重试。" : "Sync did not finish. Wait for the reply to finish and try again."));
      }
    } catch { setMessage(zh ? "同步未完成，请重试。" : "Sync did not finish. Try again."); }
    finally { setSyncing(undefined); }
  };

  const syncAll = async (items: SyncActivity[]) => {
    if (!items.length || syncing || syncAllState) return;
    setMessage("");
    let failed = 0;
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      setSyncAllState({ done: index + 1, total: items.length });
      setSyncing(item.id);
      try {
        const result = await chrome.runtime.sendMessage({ type: "ATLAS_SYNC_DETECTED", conversationId: item.id } satisfies AtlasMessage) as CaptureCommandResponse | undefined;
        if (!result?.ok) failed += 1;
      } catch {
        failed += 1;
      }
    }
    setSyncing(undefined);
    setSyncAllState(undefined);
    if (failed > 0) {
      setMessage(zh ? `有 ${failed} 条对话未能同步，请确认对应网页已打开后重试。` : `${failed} ${failed === 1 ? "chat" : "chats"} could not sync. Keep the original tab open and try again.`);
    }
  };

  const pendingItems = activity.filter(item => item.status === "pending");
  const syncedItems = activity.filter(item => item.status === "synced");
  const pending = pendingItems.length;
  const rows = [...pendingItems, ...syncedItems];
  const status = formatPendingSummary(pendingItems, checking, zh);
  const busy = Boolean(syncing || syncAllState);
  const hasSyncedLinked = Boolean(workspaceReady && linkedConversationIds?.size && syncedItems.some(item => linkedConversationIds.has(item.id)));

  return <section className={`library-sync-panel${compact ? " is-compact" : ""}`} aria-label={zh ? "同步检测" : "Sync check"}>
    <header className="library-sync-header">
      <div className="library-sync-heading">
        {compact ? <h2>{zh ? "同步检测" : "Sync check"}</h2> : <h1>{zh ? "同步检测" : "Sync check"}</h1>}
        <span className="library-sync-count" data-pending={pending > 0} role="status">{status}</span>
      </div>
      <div className="library-sync-actions">
        <button type="button" role="switch" aria-checked={automatic} disabled={!available || changingMode} className="library-sync-switch" onClick={() => void toggleAuto()}>
          <span aria-hidden="true"/>{zh ? "自动同步" : "Auto-sync"}
        </button>
        <button type="button" className="library-sync-check" disabled={!available || checking} onClick={() => void check(true)}><RefreshCw size={14} aria-hidden="true"/>{zh ? "检测" : "Check"}</button>
        {onExport ? <button type="button" className="primary library-agent-action" onClick={onExport}><ArrowDownToLine size={16} aria-hidden="true"/>{zh ? "导出给 Agent" : "Export for an agent"}</button> : null}
      </div>
    </header>
    {automatic ? (
      <div className="library-sync-scope-bar" role="group" aria-label={zh ? "自动同步范围" : "Auto-sync scope"}>
        <span>{zh ? "自动范围" : "Auto scope"}</span>
        <div className="library-sync-scope-pills">
          <button type="button" aria-pressed={autoScope === "linked"} disabled={!available || changingMode} onClick={() => void changeAutoScope("linked")}>
            {zh ? "仅项目对话" : "Project chats"}
          </button>
          <button type="button" aria-pressed={autoScope === "all"} disabled={!available || changingMode} onClick={() => void changeAutoScope("all")}>
            {zh ? "全部对话" : "All chats"}
          </button>
        </div>
      </div>
    ) : null}
    {pending >= 2 ? (
      <div className="library-sync-batch-bar">
        <span>{zh ? `${pending} 条打开的对话待同步` : `${pending} open chats ready`}</span>
        <button type="button" className="library-sync-all-btn" disabled={!available || busy} onClick={() => void syncAll(pendingItems)}>
          {syncAllState
            ? (zh ? `同步中 ${syncAllState.done}/${syncAllState.total}…` : `Syncing ${syncAllState.done}/${syncAllState.total}…`)
            : (zh ? "全部同步" : "Sync all")}
        </button>
      </div>
    ) : null}
    {rows.length ? <ul className="library-sync-list">{(expanded ? rows : rows.slice(0, 4)).map(item => {
      const label = formatItemLabel(item, zh);
      return <li key={item.id}>
        <span className="library-sync-site" title={platformName(item.platform, zh ? "zh-CN" : "en")}><AIPlatformIcon platform={conversationPlatformGroup(item.platform)}/></span>
        <a href={item.url} target="_blank" rel="noreferrer" title={item.title}><span>{item.title}</span><ArrowUpRight size={13} aria-hidden="true"/></a>
        <small className="library-sync-label" data-pending={item.status === "pending"}>{label}</small>
        {item.status === "pending" ? <button type="button" disabled={!available || busy} onClick={() => void sync(item)}
          aria-label={zh ? `同步 ${item.title}` : `Sync ${item.title}`}>{syncing === item.id ? (zh ? "同步中…" : "Syncing…") : (zh ? "同步" : "Sync")}</button> : null}
      </li>;
    })}</ul> : null}
    {rows.length > 4 ? <button type="button" className="library-sync-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? (zh ? "收起" : "Show less") : (zh ? `查看全部 ${rows.length} 条` : `View all ${rows.length}`)}</button> : null}
    {hasSyncedLinked ? (
      <p className="library-sync-route-hint">
        {zh ? "已同步到扩展 · 关联项目可随时同步到本地目录" : "Saved to extension · sync inside its project to write local files"}
      </p>
    ) : null}
    {message ? <p className="library-sync-feedback" role="status">{message}</p> : null}
  </section>;
}
