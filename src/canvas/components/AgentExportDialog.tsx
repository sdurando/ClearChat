import { Check, Copy, Download, FolderGit2, Sparkles } from "lucide-react";
import { useState } from "react";
import { downloadFile } from "../../export/download-file";
import type { FocusSession } from "../../shared/focus-session";
import { conversationPlatformGroup, platformName } from "../../shared/platforms";
import type { Conversation } from "../../shared/types";
import { agentProjectSourceIds, currentAgentMarkdown, exportAgentMarkdown } from "../../storage/agent-markdown";
import { createLivingProject } from "../../storage/focus-sessions";
import { linkConversationsToProject } from "../../storage/sidecar-links";
import { AGENT_GOAL_PRESETS, exportSourcesFilename } from "../agent-draft-warnings";
import { AIPlatformIcon } from "./AIPlatformIcon";
import { WorkbenchDialog } from "./WorkbenchDialog";

const NEW_PROJECT = "new-project";

export function AgentExportDialog({ project, projects = [], conversations, selectedIds, zh, onClose, onProjectsChanged, onOpenProject }: {
  project?: FocusSession;
  projects?: FocusSession[];
  conversations: Conversation[];
  selectedIds?: ReadonlySet<string>;
  zh: boolean;
  onClose: () => void;
  onProjectsChanged?: () => Promise<void>;
  onOpenProject?: (id: string) => void;
}) {
  const sourceIds = project ? new Set(agentProjectSourceIds(project)) : selectedIds;
  const sources = conversations.filter(source => sourceIds?.has(source.id));
  const [selected, setSelected] = useState(() => new Set(sources.map(source => source.id)));
  const [target, setTarget] = useState(projects.length ? "" : NEW_PROJECT);
  const [preset, setPreset] = useState<typeof AGENT_GOAL_PRESETS[number]["id"]>("progress");
  const [includeCurrentDocument, setIncludeCurrentDocument] = useState(true);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<FocusSession>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [downloaded, setDownloaded] = useState<{ project: FocusSession; filename: string; includedBaseline: boolean }>();
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const destination = project ?? created ?? projects.find(item => item.id === target);
  const needsName = !destination && target === NEW_PROJECT;
  const allowed = Boolean(selected.size && (destination || needsName && name.trim()));
  const existingBaseline = destination ? currentAgentMarkdown(destination).trim() : "";
  const activePreset = AGENT_GOAL_PRESETS.find(item => item.id === preset) ?? AGENT_GOAL_PRESETS[0];
  const downloadedFile = downloaded?.filename ?? exportSourcesFilename(destination?.title || name);
  const agentPrompt = zh
    ? `请使用 clearchat-summarize Skill 的中文版阅读刚下载的 ${downloadedFile}，${activePreset.promptCn}${downloaded?.includedBaseline ? "文件内已附带「当前项目正文」作为更新基线，请原地更新变化部分，保留无关内容与已有引用。" : ""}用简体中文输出完整 Markdown（推荐保存为 summary.md），保留引用原话，用实际来源文件名引用消息（如 [来源](${downloadedFile}#m0001)），并原样保留文末的导出标记注释。`
    : `Use the English guide (SKILL.en.md) in the clearchat-summarize skill to read ${downloadedFile}. ${activePreset.promptEn}${downloaded?.includedBaseline ? " The file already includes the Current project document as the baseline. Update relevant passages in place and preserve unrelated text and citations." : ""} Return the complete Markdown in English (e.g. summary.md), preserve verbatim quotes, cite messages with the source filename (such as [Source](${downloadedFile}#m0001)), and keep the export marker comment unchanged at the end.`;
  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(agentPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      setError(zh ? "复制失败，请手动复制。" : "Could not copy. Please copy manually.");
    }
  };
  const submit = async () => {
    if (!allowed || busy) return;
    setBusy(true);
    setError("");
    const ids = sources.filter(source => selected.has(source.id)).map(source => source.id);
    let saved = destination;
    const withBaseline = Boolean(existingBaseline && includeCurrentDocument);
    try {
      const markdown = await exportAgentMarkdown(project ?? {
        project: destination,
        commit: async exportedIds => {
          if (destination) saved = await linkConversationsToProject(destination.id, exportedIds);
          else {
            saved = await createLivingProject(name, "", zh ? "zh-CN" : "en", exportedIds);
            setCreated(saved);
          }
          void onProjectsChanged?.().catch(() => undefined);
          return saved;
        },
      }, ids, zh, { includeCurrentDocument: withBaseline });
      const filename = exportSourcesFilename(saved?.title || name);
      downloadFile(markdown, filename, "text/markdown;charset=utf-8");
      if (saved) setDownloaded({ project: saved, filename, includedBaseline: withBaseline });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  };
  const close = () => { if (!busy) onClose(); };

  return <WorkbenchDialog title={zh ? "导出给 Agent" : "Export for an agent"} closeLabel={zh ? "关闭导出" : "Close export"}
    className="workbench-form-dialog agent-export-dialog" onClose={close}>
    <form className="workbench-dialog-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="workbench-form-body">
        {downloaded ? <div role="status" className="workbench-form-notice agent-export-done">
          <strong>{zh ? `已下载 ${downloaded.filename}` : `${downloaded.filename} downloaded`}</strong>
          <p>{zh ? `把文件和下方整理指令交给 Codex 或 Claude Code${downloaded.includedBaseline ? "（文件内已含当前项目正文基线）" : ""}，完成后再把生成的 Markdown 导回「${downloaded.project.title}」。` : `Give the file and prompt below to Codex or Claude Code${downloaded.includedBaseline ? " (the current project document is already included inside)" : ""}, then import the resulting Markdown back into ${downloaded.project.title}.`}</p>
          <div className="agent-export-copy-actions">
            <button type="button" onClick={() => void copyPrompt()}>
              {copiedPrompt ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copiedPrompt ? (zh ? "已复制整理指令" : "Prompt copied") : (zh ? "一键复制 Agent 整理指令" : "Copy prompt for agent")}
            </button>
          </div>
        </div> : <>
          {!project && !created ? <label className="workbench-form-field"><span>{zh ? "回导项目" : "Project for the summary"}</span>
            <select value={target} disabled={busy} required onChange={event => setTarget(event.target.value)}>
              <option value="" disabled>{zh ? "选择已有项目或新建项目" : "Choose or create a project"}</option>
              {projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              <option value={NEW_PROJECT}>{zh ? "新建项目" : "Create a project"}</option>
            </select>
          </label> : <div className="workbench-form-project"><FolderGit2 size={16} aria-hidden="true"/>{destination?.title}</div>}
          {needsName ? <label className="workbench-form-field"><span>{zh ? "项目名称" : "Project name"}</span>
            <input value={name} onChange={event => setName(event.target.value)} disabled={busy} required />
          </label> : null}
          {existingBaseline ? <label className="agent-export-baseline-toggle">
            <input type="checkbox" checked={includeCurrentDocument} disabled={busy} onChange={event => setIncludeCurrentDocument(event.target.checked)} />
            <span>
              <strong>{zh ? "同时附带当前项目正文作为更新基线" : "Include current project document as baseline"}</strong>
              <small>{zh ? "适合增量更新：外部 Agent 可直接原地修订，无需手动复制旧正文。" : "Best for incremental updates: the agent can revise in place without copying the old doc separately."}</small>
            </span>
          </label> : null}
          <div className="agent-export-presets">
            <span className="agent-export-presets-label"><Sparkles size={13} aria-hidden="true" />{zh ? "整理目标（生成快捷指令）" : "Summary focus (for quick prompt)"}</span>
            <div className="reorganize-presets" role="group" aria-label={zh ? "整理目标" : "Summary focus"}>
              {AGENT_GOAL_PRESETS.map(item => <button key={item.id} type="button" className={`reorganize-preset-chip${preset === item.id ? " is-active" : ""}`}
                aria-pressed={preset === item.id} onClick={() => setPreset(item.id)}>
                {zh ? item.cn : item.en}
              </button>)}
            </div>
          </div>
          <fieldset className="agent-export-sources" disabled={busy}>
            <legend>{zh ? "导出的对话" : "Conversations to export"}</legend>
            {sources.length ? <div className="agent-export-list">{sources.map(source => <label key={source.id}>
              <input type="checkbox" checked={selected.has(source.id)} onChange={event => {
                const checked = event.target.checked;
                setSelected(previous => { const next = new Set(previous); if (checked) next.add(source.id); else next.delete(source.id); return next; });
              }} />
              <AIPlatformIcon platform={conversationPlatformGroup(source.platform)} />
              <span>{source.title}</span>
              <small>{platformName(source.platform, zh ? "zh-CN" : "en")}</small>
            </label>)}</div> : <p>{zh ? "先从对话库将对话加入此项目。" : "Add conversations to this project from the library first."}</p>}
          </fieldset>
          <p className="workbench-form-help">{project ? (zh ? "文件包含已保存的正文、消息编号和整理说明。" : "The file includes saved messages, message IDs and instructions for the agent.") : (zh ? "下载时会把有正文的所选对话加入回导项目，方便之后核对引用。" : "Download adds selected chats with saved messages to the project so you can verify citations later.")}</p>
        </>}
        {error ? <p className="workbench-form-error" role="alert">{error}</p> : null}
      </div>
      <footer className="workbench-form-footer">
        <button type="button" onClick={close} disabled={busy}>{downloaded ? (zh ? "完成" : "Done") : (zh ? "取消" : "Cancel")}</button>
        {!downloaded ? <button type="submit" className="primary" disabled={!allowed || busy}><Download size={16} aria-hidden="true"/>{busy ? (zh ? "正在准备…" : "Preparing…") : (zh ? "下载对话 Markdown" : "Download conversation Markdown")}</button> : null}
        {downloaded && onOpenProject ? <button type="button" className="primary" onClick={() => onOpenProject(downloaded.project.id)}>{zh ? "打开项目" : "Open project"}</button> : null}
      </footer>
    </form>
  </WorkbenchDialog>;
}
