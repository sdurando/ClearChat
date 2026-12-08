import { Copy, FileText, Upload } from "lucide-react";
import { useState } from "react";
import type { AgentMarkdownDraft } from "../../shared/agent-markdown";
import type { FocusSession } from "../../shared/focus-session";
import { currentAgentMarkdown, previewAgentMarkdown } from "../../storage/agent-markdown";
import { ReaderGuide } from "./ReaderGuide";
import { WorkbenchDialog } from "./WorkbenchDialog";

const MAX_MARKDOWN_BYTES = 8 * 1024 * 1024;

export function AgentMarkdownDialog({ project, updating, zh, onImport, onClose }: {
  project: FocusSession;
  updating: boolean;
  zh: boolean;
  onImport: (draft: AgentMarkdownDraft) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AgentMarkdownDraft>();
  const [filename, setFilename] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const close = () => { if (!busy) onClose(); };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const read = (file: File) => {
    if (busy) return;
    setDraft(undefined);
    setFilename("");
    void run(async () => {
      if (!/\.(?:md|markdown)$/iu.test(file.name)) throw new Error(zh ? "请选择 .md 或 .markdown 文件。" : "Choose an .md or .markdown file.");
      if (file.size > MAX_MARKDOWN_BYTES) throw new Error(zh ? "请选择不超过 8 MB 的 Markdown 文件。" : "Choose a Markdown file up to 8 MB.");
      const next = await previewAgentMarkdown(project, await file.text(), file.name, updating);
      if (!next.sections.length) throw new Error(zh ? "文件里没有可导入的正文。" : "The file has no Markdown to import.");
      setFilename(file.name);
      setDraft(next);
    });
  };
  return <WorkbenchDialog title={updating ? (zh ? "更新 MD" : "Update MD") : (zh ? "导入 Markdown" : "Import Markdown")} closeLabel={zh ? "关闭" : "Close"}
    className="workbench-form-dialog agent-markdown-dialog" onClose={close}>
    <div className="workbench-form-body">
      {updating && <div className="agent-markdown-baseline">
        <p className="workbench-form-help">{zh ? "手动交给 Agent 更新时，可复制带原文引用的当前正文。" : "Copy the current document with its source links when handing it to an agent."}</p>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          await navigator.clipboard.writeText(currentAgentMarkdown(project));
          setCopied(true);
        })}><Copy size={14} aria-hidden="true" />{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制当前正文" : "Copy current document")}</button>
      </div>}
      <label className={`agent-markdown-upload${dragging ? " is-dragging" : ""}${draft ? " has-file" : ""}`}
        onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) read(file); }}>
        <input className="sr-only" type="file" accept=".md,.markdown,text/markdown" disabled={busy}
          aria-label={zh ? "选择 Agent 整理后的 Markdown" : "Choose the Markdown written by your agent"} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) read(file);
          }} />
        <span className="agent-markdown-upload-icon" aria-hidden="true">{draft ? <FileText size={22}/> : <Upload size={22}/>}</span>
        <strong>{busy && !draft ? (zh ? "正在解析 Markdown…" : "Reading Markdown…") : filename || (zh ? "选择或拖入 Markdown 文件" : "Choose or drop a Markdown file")}</strong>
        <small>{draft ? (zh ? "点击更换文件" : "Choose a different file") : ".md, .markdown · 8 MB"}</small>
      </label>
      {draft ? <section className="agent-markdown-preview" aria-label={zh ? "导入预览" : "Import preview"}>
        <p className="workbench-form-help" role="status">{updating
          ? (zh ? "确认后将更新当前项目正文" : "Confirm to update the current project document")
          : (zh ? "预览文档正文" : "Document preview")} · {zh ? `${draft.evidence.length} 条原文引用` : `${draft.evidence.length} source ${draft.evidence.length === 1 ? "citation" : "citations"}`}</p>
        {!draft.handoffFound ? <p className="workbench-form-notice">{zh ? "未找到此项目的导出记录。正文可导入，新引用需要对应的导出标记。" : "No matching project export was found. You can import the text. New citations need the marker from their source export."}</p> : null}
        {draft.unresolved.length ? <p className="workbench-form-notice">{zh ? "无法定位的引用" : "Unresolved citations"} · {draft.unresolved.join("、")}</p> : null}
        <div className="agent-markdown-preview-content" onClick={event => { if ((event.target as Element).closest("a")) event.preventDefault(); }}>
          <ReaderGuide zh={zh} complete document content={draft.sections[0].body} />
        </div>
      </section> : null}
      {error ? <p className="workbench-form-error" role="alert">{error}</p> : null}
    </div>
    <footer className="workbench-form-footer">
      <button type="button" disabled={busy} onClick={close}>{zh ? "取消" : "Cancel"}</button>
      <button type="button" className="primary" disabled={!draft || busy} onClick={() => { if (draft) void run(() => onImport(draft)); }}>{updating ? (zh ? "更新文档" : "Update document") : (zh ? "添加到工作区" : "Add to workspace")}</button>
    </footer>
  </WorkbenchDialog>;
}
