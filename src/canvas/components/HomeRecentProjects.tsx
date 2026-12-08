import { useMemo, useState } from "react";
import { FolderGit2, Globe, MessageSquareText, Plus, Search, Sparkles } from "lucide-react";
import type { FocusSession } from "../../shared/focus-session";
import { projectIdentity } from "../../shared/project-continuation";
import { groupFocusVersions } from "../focus-versions";
import { relativeDay } from "../relative-day";
import "../project-knowledge-links.css";

/** How many projects the home shows before 查看全部, and from how many a search box helps find one. */
const SHOWN = 6, SEARCH_FROM = 7;

function extractProgressExcerpt(session: FocusSession): string {
  const raw = session.sections.map(section => section.body || "").join("\n");
  if (!raw.trim()) return "";
  const lines = raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .map(line => line
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s*[-*+]\s+/, "")
      .replace(/^\s*\d+\.\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_~>]/g, "")
      .trim())
    .filter(line => line.length > 0 && !/^[-|: ]+$/.test(line));
  return lines.slice(0, 2).join(" · ").slice(0, 140);
}

export function HomeRecentProjects({ sessions, zh, draftIds, pageCounts, unsyncedCounts, searchQuery = "", onOpen, onCreate }: {
  sessions: FocusSession[]; zh: boolean; draftIds?: ReadonlySet<string>;
  pageCounts?: ReadonlyMap<string, number>; unsyncedCounts?: ReadonlyMap<string, number>;
  searchQuery?: string;
  onOpen: (id: string) => void; onCreate?: () => void;
}) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => groupFocusVersions(sessions.filter(session => session.mode === "work")), [sessions]);
  if (!groups.length && !onCreate) return null;
  const words = (searchQuery || query).trim().toLowerCase();
  const filtered = words
    ? groups.filter(group => group.versions.some(session => `${session.title} ${session.goal}`.toLowerCase().includes(words)))
    : groups;
  const shown = all || words ? filtered : filtered.slice(0, SHOWN);
  return <section className="home-section home-recent-projects" aria-label={zh ? "我的项目" : "My projects"}>
    <header className="home-list-header">
      <div className="home-project-list-title"><h2>{zh ? "我的项目" : "My projects"}</h2><span className="home-list-count">{groups.length}</span></div>
      <div className="home-project-list-actions">
        {groups.length > SHOWN ? <button type="button" className="home-list-toggle" aria-expanded={all} onClick={() => { setAll(!all); setQuery(""); }}>{all ? zh ? "收起" : "Show less" : zh ? `查看全部 ${groups.length} 个项目` : `View all ${groups.length} projects`}</button> : null}
      </div>
    </header>
    {!groups.length ? <p className="library-projects-empty">{zh ? "创建项目，把跨平台对话、项目进展文档与互动网页收在一处。" : "Create a project to keep cross-platform chats, living docs, and interactive pages together."}</p> : null}
    {all && !searchQuery && groups.length >= SEARCH_FROM ? <label className="home-list-search"><Search size={14} aria-hidden="true"/><span className="sr-only">{zh ? "搜索项目" : "Search projects"}</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={zh ? "按名称查找项目" : "Find a project by name"}/></label> : null}
    <div className={all ? "home-list is-all" : "home-project-grid"}>
      {shown.map(group => {
        const session = group.latest, updated = Math.max(...group.versions.map(item => item.updatedAt));
        const identity = projectIdentity(session);
        const sources = new Set([...session.sourceConversationIds, ...session.sidecarConversationIds ?? []]).size;
        const pageCount = pageCounts?.get(identity) ?? 0;
        const unsynced = unsyncedCounts?.get(identity) ?? 0;
        const excerpt = extractProgressExcerpt(session);
        const hasDraft = Boolean(draftIds?.has(identity));
        const statusBadge = hasDraft
          ? <small className="home-list-state is-ready-draft"><Sparkles size={11} aria-hidden="true" />{zh ? "草稿待核对" : "Draft ready"}</small>
          : session.status === "preview"
            ? <small className="home-list-state is-pending">{zh ? "待确认预览" : "Preview to review"}</small>
            : null;
        return <div key={group.id} className={`${all ? "home-list-item" : "home-project-card"}${hasDraft ? " has-draft" : ""}`}>
        {all ? (
          <button type="button" className="home-list-row" onClick={() => onOpen(session.id)}>
            <span className="home-project-icon" aria-hidden="true"><FolderGit2 size={15} /></span>
            <strong title={session.title}>{session.title}</strong>
            <span className="home-list-meta">
              {statusBadge}
              <small className="home-list-time" title={new Date(updated).toLocaleString(zh ? "zh-CN" : "en")}>{relativeDay(updated, zh)}</small>
            </span>
          </button>
        ) : (
          <button type="button" className="home-project-card-body" onClick={() => onOpen(session.id)}>
            <div className="home-project-card-top">
              <span className="home-project-icon" aria-hidden="true"><FolderGit2 size={15} /></span>
              <strong className="home-project-card-title" title={session.title}>{session.title}</strong>
              {statusBadge ?? <small className="home-list-time" title={new Date(updated).toLocaleString(zh ? "zh-CN" : "en")}>{relativeDay(updated, zh)}</small>}
            </div>
            <p className={`home-project-card-excerpt${excerpt ? "" : " is-empty"}`}>
              {excerpt || (zh ? "暂未整理总结，同步工作区后可用 Agent 生成" : "No summary yet — sync workspace for your agent")}
            </p>
            <div className="home-project-card-footer">
              <span className="home-project-meta-pills">
                <small className="home-project-stats">
                  <MessageSquareText size={13} aria-hidden="true" />
                  <span>{sources > 0 ? (zh ? `${sources} 条对话` : `${sources} ${sources === 1 ? "chat" : "chats"}`) : (zh ? "暂无对话" : "No chats")}</span>
                </small>
                {pageCount > 0 ? (
                  <small className="home-project-stats">
                    <Globe size={13} aria-hidden="true" />
                    <span>{zh ? `${pageCount} 个网页` : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`}</span>
                  </small>
                ) : null}
              </span>
              {unsynced > 0 ? (
                <small className="home-project-unsynced-pill">
                  {zh ? `+${unsynced} 待同步` : `+${unsynced} new`}
                </small>
              ) : null}
            </div>
          </button>
        )}</div>;
      })}
      {!all && !words && onCreate && groups.length > 0 && groups.length < 3 ? (
        <button type="button" className="home-project-card-add" onClick={onCreate}>
          <Plus size={16} aria-hidden="true" />
          <span>{zh ? "新建项目" : "New project"}</span>
        </button>
      ) : null}
      {(all || words) && !shown.length ? <p className="home-list-empty">{zh ? "没有匹配的项目。" : "No matching projects."}</p> : null}
    </div>
  </section>;
}
