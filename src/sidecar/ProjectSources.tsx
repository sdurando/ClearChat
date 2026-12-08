import { ArrowUpRight, ChevronRight, Plus, RefreshCw, Unlink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AIPlatformIcon } from "../canvas/components/AIPlatformIcon";
import type { FocusSession } from "../shared/focus-session";
import { conversationDisplayTitle, conversationPlatformGroup, platformName } from "../shared/platforms";
import type { Conversation } from "../shared/types";
import { getConversation } from "../storage/conversations";

export function ProjectSources({
  project,
  zh,
  busy = false,
  syncRevision = 0,
  conversationId,
  chatTitle,
  platformLabel,
  linked = false,
  canRefreshChat = false,
  syncingChat = false,
  onRefreshChat,
  onAddCurrentChat,
  onOpen,
  onUnlink,
}: {
  project: FocusSession;
  zh: boolean;
  busy?: boolean;
  syncRevision?: number;
  conversationId?: string;
  chatTitle?: string;
  platformLabel?: string;
  linked?: boolean;
  canRefreshChat?: boolean;
  syncingChat?: boolean;
  onRefreshChat?: () => void;
  onAddCurrentChat?: () => void;
  onOpen: (id: string) => void;
  onUnlink?: (id: string) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const ids = useMemo(
    () => [...new Set([...project.sourceConversationIds, ...project.sidecarConversationIds ?? []])],
    [project.sourceConversationIds, project.sidecarConversationIds],
  );
  const [sources, setSources] = useState<Conversation[]>([]);

  useEffect(() => {
    let current = true;
    if (ids.length) {
      void Promise.all(ids.map(getConversation)).then(rows => {
        if (current) setSources(rows.filter((row): row is Conversation => row !== undefined));
      }).catch(() => {
        if (current) setSources([]);
      });
    } else {
      setSources([]);
    }
    return () => { current = false; };
  }, [ids, syncRevision]);

  const visible = sources.filter(item => ids.includes(item.id));
  const savedCount = visible.find(item => item.id === conversationId)?.messageCount;
  if (!conversationId && !visible.length) return null;

  return (
    <section className="native-workspace-sources-card native-chats-only-card" aria-label={t("项目关联对话", "Project conversations")}>
      {conversationId ? (
        <div className="native-chat-strip is-embedded" data-linked={linked || undefined}>
          <span className="native-chat-platform-icon" aria-hidden="true">
            <AIPlatformIcon platform={conversationPlatformGroup(platformLabel || conversationId.split(":")[0])} />
          </span>
          <div className="native-chat-strip-copy">
            <h1 title={chatTitle}>{chatTitle}</h1>
            <div className="native-chat-strip-meta">
              {platformLabel ? <span>{platformLabel}</span> : null}
              {platformLabel ? <span aria-hidden="true">·</span> : null}
              {syncingChat ? (
                <span className="native-chat-syncing-pill">
                  <RefreshCw size={10} className="spin" aria-hidden="true" />
                  {t("同步中…", "Syncing…")}
                </span>
              ) : linked ? (
                <span className="native-chat-linked-pill">
                  <i aria-hidden="true" />
                  {typeof savedCount === "number" && savedCount > 0
                    ? t(`已保存 ${savedCount} 条`, `${savedCount} saved`)
                    : t("已关联", "Linked")}
                </span>
              ) : (
                <span className="native-chat-unlinked-pill">{t("未关联", "Unlinked")}</span>
              )}
            </div>
          </div>
          <div className="native-chat-strip-action">
            {!linked && onAddCurrentChat ? (
              <button
                type="button"
                className="native-tool native-chat-link-btn"
                disabled={busy}
                aria-label={t("加入当前对话", "Add current conversation")}
                onClick={onAddCurrentChat}
              >
                <Plus size={12} aria-hidden="true" />
                {t("加入", "Add")}
              </button>
            ) : linked && canRefreshChat && onRefreshChat ? (
              <button
                type="button"
                className="native-tool native-chat-sync-btn"
                disabled={busy || syncingChat}
                aria-label={t("同步当前对话", "Sync current chat")}
                title={t("抓取当前对话最新消息并同步", "Pull latest chat messages")}
                onClick={onRefreshChat}
              >
                <RefreshCw size={12} className={syncingChat ? "spin" : undefined} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <details className="native-project-sources">
        <summary>
          <ChevronRight size={13} aria-hidden="true" />
          <span>{t("关联对话", "Linked chats")}</span>
          <small className="native-sources-count">{visible.length}</small>
        </summary>
        {visible.length > 0 ? (
          <ul className="native-sources-list">
            {visible.map(item => {
              const platform = platformName(item.platform, zh ? "zh-CN" : "en");
              const title = conversationDisplayTitle(item.title, platform);
              return (
                <li key={item.id} className="native-source-item">
                  <button
                    type="button"
                    className="native-source-row"
                    onClick={() => onOpen(item.id)}
                    title={`${platform} · ${title}`}
                  >
                    <i className="native-source-logo" aria-hidden="true">
                      <AIPlatformIcon platform={conversationPlatformGroup(item.platform)} />
                    </i>
                    <span className="native-source-title">{title}</span>
                    {typeof item.messageCount === "number" && item.messageCount > 0 ? <small className="native-source-count">{item.messageCount}</small> : null}
                    <ArrowUpRight size={12} className="native-source-arrow" aria-hidden="true" />
                  </button>
                  {onUnlink ? (
                    <button
                      type="button"
                      className="native-tool native-source-unlink-btn"
                      disabled={busy}
                      aria-label={t(`解除关联 ${title}`, `Unlink ${title}`)}
                      title={t("解除关联", "Unlink")}
                      onClick={() => onUnlink(item.id)}
                    >
                      <Unlink size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="native-sources-empty">
            {t("暂未关联对话，可点上方「加入」。", "No linked chats yet. Click Add above.")}
          </p>
        )}
      </details>
    </section>
  );
}
