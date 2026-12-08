import { ArrowUpRight, Database, Download, FolderOpen, Globe, Info, LoaderCircle, Moon, RefreshCw, SlidersHorizontal, Sparkles, Sun, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  readDefaultAgentMode,
  writeDefaultAgentMode,
  type WorkspaceAgentMode,
  type WorkspaceRootStatus,
} from "../../shared/local-workspace";
import { createAtlasBackup, downloadAtlasBackup, parseAtlasBackup, restoreAtlasBackup, type AtlasBackup } from "../../storage/atlas-backup";
import {
  clearPendingPlaceholders,
  clearTemporaryCache,
  formatStorageBytes,
  inspectLocalStorageOverview,
  resetAllLocalExtensionData,
  type LocalStorageOverview,
} from "../../storage/local-storage-maintenance";
import {
  clearWorkspaceRoot,
  ensureWorkspacePermission,
  getWorkspaceRootStatus,
  pickWorkspaceRoot,
  refreshWorkspaceSkills,
} from "../../storage/local-workspace";
import { generationFailureReason } from "../generation-notice";
import { usePreferences } from "../preferences";
import "../settings-panel.css";

export function SettingsPanel({
  onClose,
  initialTab = "workspace",
  installUrl,
  onStorageChanged,
}: {
  onClose: () => void;
  initialTab?: "workspace" | "data" | "ai";
  installUrl?: string;
  onStorageChanged?: () => void;
}) {
  const { locale, setLocale, theme, setTheme, t } = usePreferences();
  const zh = locale === "zh-CN";
  const l = (cn: string, en: string) => (zh ? cn : en);
  const readOnly = Boolean(installUrl);
  const [tab, setTab] = useState<"workspace" | "data">(initialTab === "data" ? "data" : "workspace");
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceRootStatus>({ state: "unsupported" });
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [workspaceFeedback, setWorkspaceFeedback] = useState("");
  const [defaultAgentMode, setDefaultAgentMode] = useState<WorkspaceAgentMode>(() => readDefaultAgentMode());
  const [stats, setStats] = useState<LocalStorageOverview>();
  const [maintenanceBusy, setMaintenanceBusy] = useState(false);
  const [maintenanceFeedback, setMaintenanceFeedback] = useState("");
  const [confirmCleanup, setConfirmCleanup] = useState<"pending" | "reset">();
  const panel = useRef<HTMLElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  const [pendingBackup, setPendingBackup] = useState<AtlasBackup | null>(null);
  const [backupStatus, setBackupStatus] = useState<"downloaded" | { raw: string }>();
  const [backupBusy, setBackupBusy] = useState(false);

  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (readOnly) return;
    let alive = true;
    void getWorkspaceRootStatus().then(next => {
      if (alive) setWorkspaceStatus(next);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [readOnly, tab]);

  const refreshStats = useCallback(async () => {
    const overview = await inspectLocalStorageOverview();
    setStats(overview);
    return overview;
  }, []);

  useEffect(() => {
    if (readOnly || tab !== "data") return;
    let alive = true;
    void inspectLocalStorageOverview().then(overview => {
      if (alive) setStats(overview);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [readOnly, tab]);

  const handleClearCache = async () => {
    if (readOnly || maintenanceBusy) return;
    setMaintenanceBusy(true);
    setMaintenanceFeedback("");
    setConfirmCleanup(undefined);
    try {
      const { clearedEntries } = await clearTemporaryCache();
      await refreshStats();
      onStorageChanged?.();
      setMaintenanceFeedback(
        clearedEntries > 0
          ? l(`已清理 ${clearedEntries} 条临时缓存，原有对话与项目不受影响。`, `Cleared ${clearedEntries} cache entries. Your conversations and projects are untouched.`)
          : l("当前没有需要清理的临时缓存。", "No temporary cache entries to clear."),
      );
    } catch {
      setMaintenanceFeedback(l("清理缓存失败，请重试。", "Could not clear cache. Try again."));
    } finally {
      setMaintenanceBusy(false);
    }
  };

  const handleClearPending = async () => {
    if (readOnly || maintenanceBusy) return;
    setMaintenanceBusy(true);
    setMaintenanceFeedback("");
    setConfirmCleanup(undefined);
    try {
      const { removedCount } = await clearPendingPlaceholders();
      await refreshStats();
      onStorageChanged?.();
      setMaintenanceFeedback(
        removedCount > 0
          ? l(`已清理 ${removedCount} 条未同步对话占位。`, `Removed ${removedCount} pending conversation placeholders.`)
          : l("没有可清理的待同步占位。", "No pending placeholders to remove."),
      );
    } catch {
      setMaintenanceFeedback(l("清理待同步占位失败，请重试。", "Could not remove pending placeholders. Try again."));
    } finally {
      setMaintenanceBusy(false);
    }
  };

  const handleResetAll = async () => {
    if (readOnly || maintenanceBusy) return;
    setMaintenanceBusy(true);
    setMaintenanceFeedback("");
    setConfirmCleanup(undefined);
    try {
      await resetAllLocalExtensionData();
      window.location.reload();
    } catch {
      setMaintenanceFeedback(l("重置失败，请重试。", "Could not reset local data. Try again."));
      setMaintenanceBusy(false);
    }
  };

  const chooseWorkspace = async () => {
    setWorkspaceBusy(true);
    setWorkspaceFeedback("");
    try {
      const next = await pickWorkspaceRoot();
      setWorkspaceStatus(next);
      if (next.state === "ready") {
        setWorkspaceFeedback(l(`已绑定目录「${next.name ?? ""}」，并同步最新内置 Skills。`, `Linked "${next.name ?? ""}" and installed bundled skills.`));
      }
    } catch {
      setWorkspaceFeedback(l("无法绑定该目录，请重试。", "Could not link that folder. Try again."));
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const authorizeWorkspace = async () => {
    setWorkspaceBusy(true);
    setWorkspaceFeedback("");
    try {
      const next = await ensureWorkspacePermission();
      setWorkspaceStatus(next);
      if (next.state === "ready") {
        setWorkspaceFeedback(l("已恢复目录读写授权。", "Folder access re-authorized."));
      }
    } catch {
      setWorkspaceFeedback(l("授权未完成，请重试。", "Authorization did not complete."));
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const syncSkills = async () => {
    setWorkspaceBusy(true);
    setWorkspaceFeedback("");
    try {
      const next = await refreshWorkspaceSkills();
      setWorkspaceStatus(next);
      if (next.state === "ready") {
        setWorkspaceFeedback(l("已将最新内置 Skills 写入工作区（.agents 与 .claude）。", "Updated bundled skills in .agents and .claude."));
      } else if (next.state === "needs_permission") {
        setWorkspaceFeedback(l("需要重新授权写入目录后才能同步 Skills。", "Re-authorize folder access to refresh skills."));
      }
    } catch {
      setWorkspaceFeedback(l("同步 Skills 失败，请重试。", "Could not refresh skills. Try again."));
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const unlinkWorkspace = async () => {
    setWorkspaceBusy(true);
    setWorkspaceFeedback("");
    try {
      await clearWorkspaceRoot();
      setWorkspaceStatus({ state: "unconfigured" });
      setWorkspaceFeedback(l("已解除绑定（磁盘上的文件保持不变）。", "Unlinked folder. Files on disk were not modified."));
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const updateDefaultAgentMode = (mode: WorkspaceAgentMode) => {
    setDefaultAgentMode(mode);
    writeDefaultAgentMode(mode);
  };

  const exportBackup = async () => {
    if (import.meta.env.VITE_ATLAS_STATIC_DEMO) return;
    setBackupBusy(true);
    try {
      downloadAtlasBackup(await createAtlasBackup());
      setBackupStatus("downloaded");
    } catch (error) {
      setBackupStatus({ raw: error instanceof Error ? error.message : String(error) });
    } finally {
      setBackupBusy(false);
    }
  };

  const inspectBackup = async (file: File) => {
    if (import.meta.env.VITE_ATLAS_STATIC_DEMO) return;
    try {
      setPendingBackup(parseAtlasBackup(await file.text()));
      setBackupStatus(undefined);
    } catch (error) {
      setPendingBackup(null);
      setBackupStatus({ raw: error instanceof Error ? error.message : String(error) });
    }
  };

  const applyBackup = async () => {
    if (import.meta.env.VITE_ATLAS_STATIC_DEMO || !pendingBackup) return;
    setBackupBusy(true);
    try {
      await restoreAtlasBackup(pendingBackup);
      window.location.reload();
    } catch (error) {
      setBackupStatus({ raw: error instanceof Error ? error.message : String(error) });
      setBackupBusy(false);
    }
  };

  return (
    <>
      <div className="settings-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        ref={panel}
        tabIndex={-1}
        className="settings-panel"
        aria-label={t("settings")}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.defaultPrevented) {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="settings-heading">
          <div className="settings-heading-title">
            <h2>{t("settings")}</h2>
          </div>
          <button type="button" className="settings-close-btn" onClick={onClose} aria-label={t("close")}>
            <X size={17} />
          </button>
        </header>

        <nav className="settings-tabs" aria-label={t("settings")}>
          <button
            type="button"
            className={tab === "workspace" ? "active" : ""}
            aria-current={tab === "workspace" ? "page" : undefined}
            onClick={() => setTab("workspace")}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>{l("工作区与偏好", "Workspace & prefs")}</span>
          </button>
          <button
            type="button"
            className={tab === "data" ? "active" : ""}
            aria-current={tab === "data" ? "page" : undefined}
            onClick={() => setTab("data")}
          >
            <Database size={15} aria-hidden="true" />
            <span>{l("数据与隐私", "Data & privacy")}</span>
          </button>
        </nav>

        {installUrl ? (
          <div className="settings-demo-notice">
            <Info size={15} aria-hidden="true" />
            <p>{l("演示设置仅供查看", "Demo settings are read-only")}</p>
            <a href={installUrl}>
              {l("安装扩展", "Install extension")}
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
        ) : null}

        {tab === "workspace" ? (
          <div key="workspace" className="settings-data">
            {!readOnly && workspaceStatus.state !== "unsupported" ? (
              <section className="settings-form-group settings-bridge-card">
                <div className="settings-group-heading">
                  <FolderOpen size={15} aria-hidden="true" />
                  <h3>{l("本地工作区目录", "Local workspace folder")}</h3>
                  <span className={`settings-connection-pill${workspaceStatus.state === "ready" ? " is-verified" : ""}`} role="status">
                    <span className="settings-connection-dot" aria-hidden="true" />
                    {workspaceStatus.state === "ready"
                      ? (workspaceStatus.name || l("已绑定", "Linked"))
                      : workspaceStatus.state === "needs_permission"
                        ? l("待重新授权", "Needs access")
                        : l("未绑定", "Not linked")}
                  </span>
                </div>
                <p className="settings-bridge-copy">
                  {l(
                    "绑定本机文件夹后，扩展会把增量对话、图片和内置 Skills 同步到该目录，供 Codex / Claude Code / Cursor 直接生成总结文档与互动网页（同级保存在各项目文件夹内）。",
                    "Link a local folder to sync incremental conversations, images, and bundled skills for Codex, Claude Code, or Cursor. Generated summary Markdown and interactive HTML files live alongside each other in each project folder.",
                  )}
                </p>
                <div className="settings-skill-pills" aria-label={l("内置 Skills", "Bundled skills")}>
                  <span>clearchat-summarize</span>
                  <span>clearchat-interactive-page</span>
                </div>
                <div className="settings-bridge-actions">
                  {workspaceStatus.state === "unconfigured" ? (
                    <button type="button" className="settings-btn is-primary" disabled={workspaceBusy} onClick={() => void chooseWorkspace()}>
                      {workspaceBusy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <FolderOpen size={14} aria-hidden="true" />}
                      <span>{l("选择工作目录", "Choose folder")}</span>
                    </button>
                  ) : (
                    <>
                      {workspaceStatus.state === "needs_permission" ? (
                        <button type="button" className="settings-btn is-primary" disabled={workspaceBusy} onClick={() => void authorizeWorkspace()}>
                          {workspaceBusy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                          <span>{l("重新授权", "Re-authorize")}</span>
                        </button>
                      ) : (
                        <button type="button" className="settings-btn is-primary" disabled={workspaceBusy} onClick={() => void syncSkills()}>
                          {workspaceBusy ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                          <span>{l("同步内置 Skills", "Sync bundled skills")}</span>
                        </button>
                      )}
                      <button type="button" className="settings-btn" disabled={workspaceBusy} onClick={() => void chooseWorkspace()}>
                        <FolderOpen size={14} aria-hidden="true" />
                        <span>{l("更换目录", "Change folder")}</span>
                      </button>
                      <button type="button" className="settings-btn" disabled={workspaceBusy} onClick={() => void unlinkWorkspace()}>
                        <span>{l("解除绑定", "Unlink")}</span>
                      </button>
                    </>
                  )}
                </div>
                {workspaceFeedback ? <p className="settings-inline-hint" role="status">{workspaceFeedback}</p> : null}
              </section>
            ) : null}

            <section className="settings-form-group">
              <div className="settings-group-heading">
                <Sparkles size={15} aria-hidden="true" />
                <h3>{l("侧边栏默认生成偏好", "Default sidecar output")}</h3>
              </div>
              <p className="settings-bridge-copy">
                {l(
                  "决定在 AI 网页侧边栏打开「交给 Agent 生成」时默认选中的产物类型。",
                  "Sets the default output mode selected when opening “Generate with Agent” in the sidecar.",
                )}
              </p>
              <div className="settings-segmented" role="radiogroup" aria-label={l("默认生成类型", "Default output type")}>
                {([
                  ["page", "互动网页", "Web page"],
                  ["progress", "总结文档", "Summary MD"],
                  ["both", "两者都要", "Both"],
                ] as const).map(([value, cn, en]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={defaultAgentMode === value}
                    disabled={readOnly}
                    onClick={() => updateDefaultAgentMode(value)}
                  >
                    {l(cn, en)}
                  </button>
                ))}
              </div>
            </section>

            <section className="settings-form-group">
              <div className="settings-group-heading">
                <Globe size={15} aria-hidden="true" />
                <h3>{l("外观与语言", "Appearance & language")}</h3>
              </div>
              <div className="settings-pref-rows">
                <div className="settings-pref-row">
                  <span className="settings-pref-label">{l("界面主题", "Theme")}</span>
                  <div className="settings-segmented is-compact" role="radiogroup" aria-label={l("界面主题", "Theme")}>
                    <button type="button" role="radio" aria-checked={theme === "light"} onClick={() => setTheme("light")}>
                      <Sun size={13} aria-hidden="true" />
                      <span>{l("浅色", "Light")}</span>
                    </button>
                    <button type="button" role="radio" aria-checked={theme === "dark"} onClick={() => setTheme("dark")}>
                      <Moon size={13} aria-hidden="true" />
                      <span>{l("深色", "Dark")}</span>
                    </button>
                  </div>
                </div>
                <div className="settings-pref-row">
                  <span className="settings-pref-label">{l("显示语言", "Language")}</span>
                  <div className="settings-segmented is-compact" role="radiogroup" aria-label={l("显示语言", "Language")}>
                    <button type="button" role="radio" aria-checked={locale === "zh-CN"} onClick={() => setLocale("zh-CN")}>
                      <span>简体中文</span>
                    </button>
                    <button type="button" role="radio" aria-checked={locale === "en"} onClick={() => setLocale("en")}>
                      <span>English</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        ) : (
          <div key="data" className="settings-data">
            {stats ? (
              <section className="settings-form-group" aria-label={l("本地存储统计", "Local storage summary")}>
                <div className="settings-group-heading">
                  <Database size={15} aria-hidden="true" />
                  <h3>{l("本地存储概览", "Local storage summary")}</h3>
                  {formatStorageBytes(stats.usageBytes) ? (
                    <span className="settings-connection-pill">
                      {l(`已用 ${formatStorageBytes(stats.usageBytes)}`, `${formatStorageBytes(stats.usageBytes)} used`)}
                    </span>
                  ) : null}
                </div>
                <div className="settings-stats-grid">
                  <div>
                    <strong>{stats.projects}</strong>
                    <span>{l("个项目", "Projects")}</span>
                  </div>
                  <div>
                    <strong>{stats.syncedConversations}</strong>
                    <span>
                      {stats.pendingPlaceholders > 0
                        ? l(`条已同步 · ${stats.pendingPlaceholders} 待同步`, `Synced · ${stats.pendingPlaceholders} pending`)
                        : l("条对话", "Conversations")}
                    </span>
                  </div>
                  <div>
                    <strong>{stats.pages}</strong>
                    <span>{l("个互动网页", "Interactive pages")}</span>
                  </div>
                </div>
              </section>
            ) : null}

            {!readOnly ? (
              <section className="settings-form-group" aria-label={l("存储清理与缓存", "Storage & cache cleanup")}>
                <div className="settings-group-heading">
                  <Trash2 size={15} aria-hidden="true" />
                  <h3>{l("存储清理与缓存", "Storage & cache cleanup")}</h3>
                </div>
                <div className="settings-cleanup-list">
                  <div className="settings-cleanup-row">
                    <div className="settings-cleanup-copy">
                      <strong>
                        {l("清理临时缓存", "Clear temporary cache")}
                        {stats && stats.cacheEntries > 0 ? <small>{l(`${stats.cacheEntries} 条`, `${stats.cacheEntries}`)}</small> : null}
                      </strong>
                      <p>{l("清除搜索索引、历史同步日志与旧版缓存，不删任何对话、项目或图片。", "Clears search indexes, import logs, and legacy caches. Conversations, projects, and images stay intact.")}</p>
                    </div>
                    <button type="button" className="settings-btn" disabled={maintenanceBusy} onClick={() => void handleClearCache()}>
                      {l("清理缓存", "Clear cache")}
                    </button>
                  </div>

                  <div className="settings-cleanup-row">
                    <div className="settings-cleanup-copy">
                      <strong>
                        {l("清理待同步对话占位", "Clear pending placeholders")}
                        {stats && stats.pendingPlaceholders > 0 ? <small>{l(`${stats.pendingPlaceholders} 条`, `${stats.pendingPlaceholders}`)}</small> : null}
                      </strong>
                      <p>{l("仅移除未同步正文且未关联任何项目的扫描标题，已同步正文和项目保留。", "Removes un-synced, unlinked conversation titles only. Synced chats and project sources stay untouched.")}</p>
                    </div>
                    {confirmCleanup === "pending" ? (
                      <div className="settings-cleanup-confirm" role="alert">
                        <button type="button" className="settings-btn is-danger" disabled={maintenanceBusy} onClick={() => void handleClearPending()}>
                          {l("确认清理", "Confirm")}
                        </button>
                        <button type="button" className="settings-btn" disabled={maintenanceBusy} onClick={() => setConfirmCleanup(undefined)}>
                          {l("取消", "Cancel")}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="settings-btn"
                        disabled={maintenanceBusy || !stats?.pendingPlaceholders}
                        onClick={() => setConfirmCleanup("pending")}
                      >
                        {l("清理占位", "Clear pending")}
                      </button>
                    )}
                  </div>
                </div>

                {maintenanceFeedback ? <p className="settings-inline-hint" role="status">{maintenanceFeedback}</p> : null}

                <details className="settings-danger-zone">
                  <summary>{l("高级：清空本机扩展数据", "Advanced: reset local extension data")}</summary>
                  <div className="settings-danger-body">
                    <p>{l("将清空浏览器内全部对话、项目、网页与缓存，不可撤销；不会删除本机工作区文件夹中的 .md 和 .html 文件。", "Clears all conversations, projects, pages, and caches in this browser. Files in your local workspace folder are never deleted.")}</p>
                    {confirmCleanup === "reset" ? (
                      <div className="settings-cleanup-confirm" role="alert">
                        <button type="button" className="settings-btn is-danger" disabled={maintenanceBusy} onClick={() => void handleResetAll()}>
                          {l("确认清空并刷新", "Reset & reload")}
                        </button>
                        <button type="button" className="settings-btn" disabled={maintenanceBusy} onClick={() => setConfirmCleanup(undefined)}>
                          {l("取消", "Cancel")}
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="settings-btn is-danger-outline" disabled={maintenanceBusy} onClick={() => setConfirmCleanup("reset")}>
                        {l("清空全部数据", "Reset all local data")}
                      </button>
                    )}
                  </div>
                </details>
              </section>
            ) : null}

            <section className="settings-privacy-card">
              <header>
                <Database size={15} aria-hidden="true" />
                <h3>{t("dataPrivacy")}</h3>
              </header>
              <dl>
                <div>
                  <dt>{l("保存位置", "Storage")}</dt>
                  <dd>{l("保存在此设备的浏览器及你授权的本地目录中", "This browser and your authorized local workspace folder")}</dd>
                </div>
                <div>
                  <dt>{l("网络传输", "Network")}</dt>
                  <dd>{l("不上传对话或文档，也不自带云端模型请求", "Does not upload conversations or make cloud model requests")}</dd>
                </div>
                <div>
                  <dt>{l("本地备份", "Local backup")}</dt>
                  <dd>{l("由你随时手动下载或恢复 JSON 备份", "Download or restore a JSON backup manually anytime")}</dd>
                </div>
              </dl>
              <details className="settings-privacy-more">
                <summary>{l("了解数据如何处理", "How data is handled")}</summary>
                <p>
                  {l(
                    "ClearChat 默认将捕获的对话、项目总结与互动网页保存在此设备的浏览器 IndexedDB 中，并在你主动同步时写入你选定的本机工作区目录。不会向第三方服务器同步你的知识库。",
                    "ClearChat stores captured conversations, project summaries, and interactive pages in this browser's IndexedDB and writes snapshots to your chosen local folder when you sync. Your knowledge library is never uploaded to a remote server.",
                  )}
                </p>
              </details>
            </section>

            <section className="settings-backup">
              <h3>{l("本地知识备份", "Local knowledge backup")}</h3>
              <p>
                {l(
                  "包含已保存的对话正文、项目总结文档、资料与便利贴；请妥善保管备份文件。",
                  "Includes saved conversations, project summaries, notes, and reading state. Keep your backup file private.",
                )}
              </p>
              <div className="settings-backup-actions">
                <button type="button" className="settings-btn is-primary" disabled={readOnly || backupBusy} onClick={() => void exportBackup()}>
                  <Download size={14} aria-hidden="true" />
                  <span>{l("下载备份", "Download backup")}</span>
                </button>
                <button type="button" className="settings-btn" disabled={readOnly || backupBusy} onClick={() => backupInput.current?.click()}>
                  <Upload size={14} aria-hidden="true" />
                  <span>{l("选择备份文件", "Choose backup file")}</span>
                </button>
              </div>
              <input
                ref={backupInput}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={event => {
                  const file = event.target.files?.[0];
                  if (file) void inspectBackup(file);
                  event.currentTarget.value = "";
                }}
              />
              {pendingBackup ? (
                <div className="settings-backup-confirm">
                  <p>
                    {l(
                      `备份时间 ${pendingBackup.createdAt}，包含 ${pendingBackup.stores.conversations.length} 条对话。恢复会替换本机现有的 ClearChat 数据。`,
                      `Backup from ${pendingBackup.createdAt}, with ${pendingBackup.stores.conversations.length} conversations. Restore replaces this device's ClearChat data.`,
                    )}
                  </p>
                  <button type="button" className="settings-btn is-primary" disabled={backupBusy} onClick={() => void applyBackup()}>
                    {l("确认恢复", "Restore backup")}
                  </button>
                  <button type="button" className="settings-btn" onClick={() => setPendingBackup(null)}>
                    {l("取消", "Cancel")}
                  </button>
                </div>
              ) : null}
              {backupStatus ? (
                <p className="settings-inline-hint" role="status">
                  {backupStatus === "downloaded"
                    ? l("备份已下载。", "Backup downloaded.")
                    : generationFailureReason(backupStatus.raw, undefined, zh)}
                </p>
              ) : null}
            </section>
          </div>
        )}
      </aside>
    </>
  );
}
