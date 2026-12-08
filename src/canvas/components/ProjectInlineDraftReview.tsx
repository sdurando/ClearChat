import { AlertTriangle, Check, FileDiff, FileText, Sparkles, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { LOCAL_AGENTS, type AgentUpdate, type AgentUpdateMessage } from "../../shared/agent-update";
import type { FocusEvidence, FocusSession } from "../../shared/focus-session";
import { projectIdentity } from "../../shared/project-continuation";
import { sentenceDiff } from "../../shared/text-diff";
import { WIKI_EVIDENCE_LINK, wikiEvidenceTarget } from "../../shared/wiki-evidence-link";
import { formatAgentDraftWarning, formatAgentFailureText } from "../agent-draft-warnings";
import type { EvidencePoint, WorkspaceEvidenceOptions } from "../workspace-evidence-context";
import { formatAgentDraftMetrics } from "./AgentRunProgress";
import { ReaderGuide } from "./ReaderGuide";

const sourceSelector = `a[href^="${WIKI_EVIDENCE_LINK}"]`;

export function ProjectInlineDraftReview({
  project,
  state,
  zh,
  onLocate,
  onApply,
  onClose,
}: {
  project: FocusSession;
  state: AgentUpdate;
  zh: boolean;
  onLocate: (ref: FocusEvidence, options?: WorkspaceEvidenceOptions) => void;
  onApply: (token: string) => Promise<void>;
  onClose: () => void;
}) {
  const draft = state.draft;
  const [mode, setMode] = useState<"preview" | "diff">("preview");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const current = useMemo(
    () => project.sections.filter(section => section.origin === "markdown").map(section => section.body).join("\n\n"),
    [project.sections],
  );
  const proposed = draft?.update.sections[0]?.body ?? "";
  const expired = Boolean(draft && (draft.baseId !== project.id || draft.baseUpdatedAt !== project.updatedAt));
  const warnings = draft?.warnings ?? [];
  const diff = useMemo(
    () => mode === "diff" && current.length + proposed.length <= 24_000
      ? sentenceDiff(current, proposed).filter(part => part.kind !== "same")
      : undefined,
    [mode, current, proposed],
  );
  const byId = useMemo(
    () => new Map((draft?.update.evidence ?? []).map(ref => [ref.id, ref])),
    [draft?.update.evidence],
  );

  if (!draft) return null;

  const agentLabel = LOCAL_AGENTS[state.agent] ?? state.agent;

  const handleApply = async () => {
    setError("");
    setBusy(true);
    try {
      await onApply(draft.token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : formatAgentFailureText(undefined, undefined, agentLabel, zh));
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    setError("");
    setBusy(true);
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "ATLAS_AGENT_DISCARD",
        projectId: projectIdentity(project),
        token: draft.token,
      } satisfies AgentUpdateMessage);
      if (!reply?.ok) throw new Error(formatAgentFailureText(reply?.code, reply?.detail, agentLabel, zh));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : formatAgentFailureText(undefined, undefined, agentLabel, zh));
    } finally {
      setBusy(false);
    }
  };

  const openCitation = (container: HTMLElement, selected: HTMLAnchorElement) => {
    const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>(sourceSelector));
    const citations = anchors.flatMap((link, index) => {
      const target = wikiEvidenceTarget(link.getAttribute("href") ?? "");
      const reference = target && byId.get(target.id);
      if (!target || !reference) return [];
      const point: EvidencePoint = {
        key: `draft-citation:${index}`,
        reference,
        references: [reference],
        claim: link.closest("p, li, td, th, h1, h2, h3, h4, h5, h6")?.textContent?.trim() ?? "",
        quote: reference.excerpt,
        tableTarget: target.table,
        citationLabel: link.textContent?.trim(),
        source: "other",
        placed: true,
      };
      return [{ link, point }];
    });
    const currentItem = citations.find(item => item.link === selected);
    if (!currentItem) return;
    const points = citations.map(item => item.point);
    const { reference, claim, quote, tableTarget } = currentItem.point;
    onLocate(reference, {
      mode: "view",
      claim,
      quote,
      references: [reference],
      points,
      pointIndex: citations.indexOf(currentItem),
      tableTarget,
      locationRevision: performance.now(),
    });
  };

  return (
    <article className="project-inline-draft" aria-label={zh ? "原位核对 Agent 草稿" : "Inline agent draft review"}>
      <header className="project-inline-draft-header">
        <div className="project-inline-draft-title">
          <span className="project-inline-draft-badge">
            <Sparkles size={13} aria-hidden="true" />
            {zh ? `${agentLabel} 草稿待核对` : `${agentLabel} draft ready`}
          </span>
          <span className="project-inline-draft-meta">
            {draft.metrics
              ? formatAgentDraftMetrics(draft.metrics, zh)
              : (zh ? `${draft.update.evidence.length} 条可核对引用` : `${draft.update.evidence.length} verifiable citations`)}
          </span>
        </div>
        <div className="project-inline-draft-controls">
          <div className="project-inline-draft-tabs" role="group" aria-label={zh ? "草稿视图" : "Draft view"}>
            <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>
              <FileText size={13} aria-hidden="true" />
              <span>{zh ? "草稿预览" : "Preview"}</span>
            </button>
            <button type="button" aria-pressed={mode === "diff"} onClick={() => setMode("diff")}>
              <FileDiff size={13} aria-hidden="true" />
              <span>{zh ? "查看差异" : "Changes"}</span>
            </button>
          </div>
          <div className="project-inline-draft-actions">
            <button type="button" className="project-inline-draft-discard" disabled={busy} onClick={() => void handleDiscard()}>
              <Trash2 size={13} aria-hidden="true" />
              <span>{zh ? "丢弃" : "Discard"}</span>
            </button>
            <button type="button" className="primary project-inline-draft-apply" disabled={busy || expired} onClick={() => void handleApply()}>
              <Check size={14} aria-hidden="true" />
              <span>{zh ? "采用为新版本" : "Apply as new version"}</span>
            </button>
            <button type="button" className="project-inline-draft-close" disabled={busy} onClick={onClose} aria-label={zh ? "返回已发布正文" : "Back to published document"} title={zh ? "返回已发布正文" : "Back to published document"}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {expired ? (
        <p className="project-inline-draft-expired" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{zh ? "整理期间项目或来源已变化，当前草稿不可直接采用。请丢弃后重新整理。" : "The project or its sources changed while drafting. Discard this draft and run again."}</span>
        </p>
      ) : null}

      {warnings.length ? (
        <div className="project-inline-draft-warnings" role="status">
          {warnings.map((warning, index) => (
            <p key={index}>
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{formatAgentDraftWarning(warning, zh)}</span>
            </p>
          ))}
        </div>
      ) : null}

      {error ? <p className="project-inline-draft-error" role="alert">{error}</p> : null}

      {mode === "preview" ? (
        <div
          className="chapter-guide project-markdown-prose project-inline-draft-body"
          onClick={event => {
            const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(sourceSelector) : null;
            if (!link) return;
            event.preventDefault();
            openCitation(event.currentTarget, link);
          }}
        >
          <p className="project-inline-draft-hint">
            {zh ? "点击文中任意引用标签，即可在右侧对照原始对话核对依据。" : "Click any citation link below to verify the original quote side by side."}
          </p>
          <ReaderGuide zh={zh} complete document content={proposed} />
        </div>
      ) : (
        <div className="project-inline-draft-diff">
          {diff ? (
            diff.length ? (
              diff.map((part, index) => (
                <p key={index} data-kind={part.kind}>
                  <span aria-hidden="true">{part.kind === "added" ? "+" : "−"}</span>
                  <span>{part.text}</span>
                </p>
              ))
            ) : (
              <p className="project-inline-draft-empty">
                {zh ? "正文差异仅涉及格式或引用，请切换到草稿预览核对。" : "Only formatting or citations changed. Switch to Preview to inspect them."}
              </p>
            )
          ) : (
            <div className="project-inline-draft-raw">
              <details>
                <summary>{zh ? "当前正文" : "Saved Markdown"}</summary>
                <pre>{current}</pre>
              </details>
              <details open>
                <summary>{zh ? "草稿正文" : "Proposed Markdown"}</summary>
                <pre>{proposed}</pre>
              </details>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
