import { AlertTriangle, ChevronDown, Download, FileText, MessageSquare, Plug, Quote, RefreshCw, ShieldCheck, Sparkles, Terminal } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { downloadAgentInstaller } from "../../export/agent-installer";
import { AGENT_INSTRUCTION_LIMIT, LOCAL_AGENTS, type AgentFailure, type AgentUpdate, type AgentUpdateMessage, type LocalAgent, type LocalAgentReply } from "../../shared/agent-update";
import type { FocusSession } from "../../shared/focus-session";
import type { Conversation } from "../../shared/types";
import { projectIdentity } from "../../shared/project-continuation";
import { sentenceDiff } from "../../shared/text-diff";
import { wikiEvidenceTarget } from "../../shared/wiki-evidence-link";
import { agentProjectSourceIds, countProjectUnorganizedMessages } from "../../storage/agent-markdown";
import { readSessionSource } from "../../storage/source-versions";
import { AGENT_GOAL_PRESETS, formatAgentDraftWarning, formatAgentFailureText } from "../agent-draft-warnings";
import { AIPlatformIcon } from "./AIPlatformIcon";
import { AgentRunProgress, formatAgentDraftMetrics } from "./AgentRunProgress";
import { ReaderGuide } from "./ReaderGuide";
import { WorkbenchDialog } from "./WorkbenchDialog";
import "../settings-panel.css";

const messages: Record<AgentFailure | "busy", [string, string]> = {
  bridge: ["找不到本地连接程序。安装后再检测。", "Install the local bridge and try again."],
  auth_required: ["请先登录本地 Agent 或刷新登录凭据。", "Sign in to the local agent or refresh its credentials."],
  rate_limited: ["本地 Agent 已达到速率或用量限制，请稍后重试。", "The agent reached a rate or usage limit. Try again later."],
  timed_out: ["本地 Agent 整理超时，请重试。", "The local agent timed out. Try again."],
  agent_missing: ["本机未找到这个 Agent 的命令行程序。", "This agent’s CLI is missing."],
  agent_failed: ["整理失败。请检查 Agent 的版本及登录状态后重试。", "The agent failed. Check its version and sign-in status, then retry."],
  interrupted: ["连接中断或整理超时，请重试。", "The connection closed or timed out. Try again."],
  too_large: ["内容超过单次整理限制。缩小来源范围后重试。", "This update exceeds the size limit. Select fewer sources and try again."],
  empty: ["所选对话还没有同步到正文。", "The selected chats have no synced messages."],
  source_changed: ["项目或来源已变化。请打开最新版再试。", "Open the latest project version and try again."],
  invalid_draft: ["Agent 返回的草稿缺少可核对的新引用，或包含无法定位的引用。", "The draft is missing a verifiable new citation or has an unresolved citation."],
  busy: ["请先处理正在整理或待核对的草稿。", "Finish reviewing the pending draft or wait for the current run."],
};

export function LocalAgentDialog({ project, conversations, state, zh, onClose, onApply }: {
  project: FocusSession; conversations: Conversation[]; state?: AgentUpdate; zh: boolean;
  onClose: () => void; onApply: (token: string) => Promise<void>;
}) {
  const ids = agentProjectSourceIds(project);
  const [agent, setAgent] = useState<LocalAgent>(state?.agent ?? "codex");
  const [auto, setAuto] = useState(state?.auto ?? false);
  const [selection, setSelection] = useState(() => new Set(state?.sourceIds ?? ids));
  const [instruction, setInstruction] = useState(state?.instruction ?? "");
  const [unorganizedCount, setUnorganizedCount] = useState<number>();
  const [available, setAvailable] = useState<LocalAgent[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"preview" | "diff">("preview");
  const [source, setSource] = useState<{ title: string; content: string }>();
  const [installerDownloaded, setInstallerDownloaded] = useState(false);
  const autoDescription = useId();
  const sourceHeading = useId();
  const instructionId = useId();
  const fail = (code?: AgentFailure | "busy", detail?: string) => new Error(formatAgentFailureText(code, detail, LOCAL_AGENTS[agent], zh));
  const selected = useMemo(() => ids.filter(id => selection.has(id)), [ids, selection]);
  const selectedKey = selected.join("|");
  const draft = state?.draft;
  const draftWarnings = draft?.warnings ?? [];
  const expired = draft && (draft.baseId !== project.id || draft.baseUpdatedAt !== project.updatedAt);
  const active = state?.status === "running" || state?.status === "queued";
  const current = project.sections.filter(section => section.origin === "markdown").map(section => section.body).join("\n\n");
  const proposed = draft?.update.sections[0]?.body ?? "";
  const diff = useMemo(() => mode === "diff" && current.length + proposed.length <= 24_000
    ? sentenceDiff(current, proposed).filter(part => part.kind !== "same") : undefined, [mode, current, proposed]);

  useEffect(() => {
    if (draft || !selected.length) { setUnorganizedCount(undefined); return; }
    let alive = true;
    void countProjectUnorganizedMessages(project, selected)
      .then(count => { if (alive) setUnorganizedCount(count); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [draft, project, selected, selectedKey]);

  useEffect(() => {
    let alive = true;
    void chrome.permissions.contains({ permissions: ["nativeMessaging"] }).then(granted => {
      if (!granted) return;
      return chrome.runtime.sendMessage({ type: "ATLAS_AGENT_CONNECT" } satisfies AgentUpdateMessage).then((reply: LocalAgentReply) => {
        if (alive && reply?.ok && "agents" in reply) setAvailable(reply.agents);
      });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const perform = async (work: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try { await work(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : fail().message); }
    finally { setBusy(false); }
  };
  const connect = async () => {
    if (!await chrome.permissions.request({ permissions: ["nativeMessaging"] })) throw fail("bridge");
    const reply = await chrome.runtime.sendMessage({ type: "ATLAS_AGENT_CONNECT" } satisfies AgentUpdateMessage) as LocalAgentReply;
    if (!reply?.ok || !("agents" in reply)) throw fail("bridge");
    setAvailable(reply.agents);
    return reply.agents;
  };
  const configure = (run: boolean) => perform(async () => {
    if ((run || auto) && !(available ?? await connect()).includes(agent)) throw fail("agent_missing");
    const trimmed = instruction.trim();
    const reply = await chrome.runtime.sendMessage({
      type: "ATLAS_AGENT_CONFIGURE", projectId: project.id, agent, auto, sourceIds: selected, run,
      ...(run && trimmed ? { instruction: trimmed } : {}),
    } satisfies AgentUpdateMessage);
    if (!reply?.ok) throw fail(reply?.code, reply?.detail);
    onClose();
  });
  const pause = () => perform(async () => {
    const reply = await chrome.runtime.sendMessage({ type: "ATLAS_AGENT_PAUSE", projectId: projectIdentity(project) } satisfies AgentUpdateMessage);
    if (!reply?.ok) throw fail();
    setAuto(false);
  });
  const discard = () => perform(async () => {
    if (!draft) return;
    const reply = await chrome.runtime.sendMessage({ type: "ATLAS_AGENT_DISCARD", projectId: projectIdentity(project), token: draft.token } satisfies AgentUpdateMessage);
    if (!reply?.ok) throw fail();
    setMode("preview");
    setSource(undefined);
  });
  const cite = async (href: string) => {
    const ref = draft?.update.evidence.find(item => item.id === wikiEvidenceTarget(href)?.id);
    if (!ref) return;
    const evidence = draft?.update.evidence ?? [];
    const messages = await readSessionSource({ ...project, evidence }, ref.conversationId, ref.messageId, ref.sourceVersionId);
    const original = messages.find(item => item.id === ref.messageId || item.platformMessageId === ref.messageId);
    setSource({ title: ref.title, content: original?.content ?? (zh ? "找不到保存的原文。" : "The saved original is unavailable.") });
  };
  const install = () => perform(async () => {
    await downloadAgentInstaller(zh);
    setInstallerDownloaded(true);
  });
  const agentDetected = available?.includes(agent);
  const connectionLabel = available === undefined ? (zh ? "未连接" : "Not connected")
    : agentDetected ? (zh ? "已检测到" : "Detected") : (zh ? "未检测到" : "Not detected");
  return <WorkbenchDialog title={draft ? (zh ? "核对 Agent 草稿" : "Review agent draft") : (zh ? "Agent 整理" : "Agent updates")}
    description={project.title}
    closeLabel={zh ? "关闭" : "Close"} className={`workbench-form-dialog local-agent-dialog${draft ? " has-draft" : ""}`}
    onClose={() => { if (!busy) onClose(); }}>
    <div className="workbench-form-body">
      {draft ? <section className="settings-form-group agent-markdown-preview local-agent-draft">
        <div className="local-agent-preview-bar">
          <div className="settings-group-heading"><FileText size={16} aria-hidden="true"/>
            <h3>{LOCAL_AGENTS[state?.agent ?? agent]}</h3>
            <span className="settings-meta-pill">{zh ? `${draft.update.evidence.length} 条引用` : `${draft.update.evidence.length} citations`}</span>
            {draft.metrics ? <span className="settings-meta-pill">{formatAgentDraftMetrics(draft.metrics, zh)}</span> : null}
          </div>
          <div className="local-agent-view-options" role="group" aria-label={zh ? "查看草稿" : "View draft"}>
            <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>{zh ? "草稿" : "Draft"}</button>
            <button type="button" aria-pressed={mode === "diff"} onClick={() => setMode("diff")}>{zh ? "查看变化" : "Changes"}</button>
          </div>
        </div>
        {expired ? <p className="workbench-form-notice">{messages.source_changed[zh ? 0 : 1]}</p> : null}
        {draftWarnings.length ? <div className="local-agent-warnings" role="status">
          {draftWarnings.map((warning, index) => <p key={index}><AlertTriangle size={14} aria-hidden="true" /><span>{formatAgentDraftWarning(warning, zh)}</span></p>)}
        </div> : null}
        {mode === "preview" ? <div className="agent-markdown-preview-content local-agent-content" onClick={event => {
          const link = (event.target as Element).closest<HTMLAnchorElement>("a");
          if (!link) return;
          event.preventDefault();
          void cite(link.getAttribute("href") ?? "").catch(() => setError(zh ? "无法读取原文。" : "Could not open the original."));
        }}><ReaderGuide zh={zh} complete document content={proposed} /></div>
          : <div className="local-agent-content local-agent-diff">{diff ? diff.length ? diff.map((part, index) =>
            <p key={index} data-kind={part.kind}><span aria-hidden="true">{part.kind === "added" ? "+" : "−"}</span> {part.text}</p>)
            : <p>{zh ? "正文差异仅涉及格式或引用，请查看草稿。" : "Only formatting or citations changed. Open the draft to review them."}</p>
            : <><details><summary>{zh ? "当前正文" : "Saved Markdown"}</summary><pre>{current}</pre></details>
              <details open><summary>{zh ? "草稿正文" : "Proposed Markdown"}</summary><pre>{proposed}</pre></details></>}</div>}
        {mode === "preview" && source ? <aside className="local-agent-original" aria-label={zh ? "原文依据" : "Original evidence"}>
          <div className="local-agent-original-heading">
            <div className="settings-group-heading"><Quote size={15} aria-hidden="true"/><h3>{source.title}</h3></div>
            <button type="button" onClick={() => setSource(undefined)}>{zh ? "关闭原文" : "Close original"}</button>
          </div>
          <ReaderGuide zh={zh} complete document content={source.content} />
        </aside> : null}
      </section> : <>
        <section className="settings-form-group">
          <div className="settings-group-heading">
            <Terminal size={16} aria-hidden="true"/><h3>{zh ? "本地 Agent" : "Local agent"}</h3>
            <span className={`settings-connection-pill${agentDetected ? " is-verified" : ""}`} role="status">
              <span className="settings-connection-dot" aria-hidden="true"/>{connectionLabel}
            </span>
          </div>
          <div className="local-agent-connect-row">
            <div className="settings-select-wrap">
              <select aria-label={zh ? "负责整理的 Agent" : "Agent"} value={agent}
                onChange={event => setAgent(event.target.value as LocalAgent)} disabled={busy || active}>
                {Object.entries(LOCAL_AGENTS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              <ChevronDown size={15} className="settings-select-chevron" aria-hidden="true"/>
            </div>
            <button type="button" className="local-agent-connect" disabled={busy} onClick={() => void perform(async () => { await connect(); })}>
              {available ? <RefreshCw size={14} aria-hidden="true"/> : <Plug size={15} aria-hidden="true"/>}
              {available ? (zh ? "重新检测" : "Check again") : (zh ? "连接本地 Agent" : "Connect agent")}
            </button>
          </div>
          {!available ? <div className="local-agent-setup">
            {/^Win/u.test(navigator.platform) ? <>
              <button type="button" className="local-agent-install" disabled={busy} onClick={() => void install()}>
                <Download size={14} aria-hidden="true"/>{zh ? "下载一键安装器" : "Download installer"}
              </button>
              <p role={installerDownloaded ? "status" : undefined}>{installerDownloaded
                ? (zh ? "打开下载的安装器，完成后即可生成草稿。" : "Open the downloaded installer once, then generate a draft.")
                : (zh ? "首次连接需运行一次 Windows 安装器。" : "Run the Windows installer once to connect.")}</p>
            </> : <p>{zh ? "本地连接程序当前支持 Windows。" : "The local bridge currently supports Windows."}</p>}
          </div> : null}
        </section>
        <section className="settings-form-group">
          <div className="settings-group-heading"><MessageSquare size={16} aria-hidden="true"/>
            <h3 id={sourceHeading}>{zh ? "允许整理的对话" : "Allowed conversations"}</h3>
            {unorganizedCount ? <span className="settings-meta-pill is-accent">{zh ? `${unorganizedCount} 条新消息待整理` : `${unorganizedCount} new to organize`}</span> : null}
            {ids.length ? <span className="settings-meta-pill">{selected.length} / {ids.length}</span> : null}
          </div>
          {ids.length ? <fieldset className="local-agent-sources" aria-labelledby={sourceHeading} disabled={busy || active}>
            {ids.map(id => {
              const conversation = conversations.find(item => item.id === id);
              return <label key={id}>
                <AIPlatformIcon platform={conversation?.platform ?? ""}/>
                <span className="local-agent-source-title">{conversation?.title ?? project.evidence.find(ref => ref.conversationId === id)?.title ?? id}</span>
                <input type="checkbox" checked={selection.has(id)} onChange={event => {
                  const checked = event.target.checked;
                  setSelection(previous => {
                    const next = new Set(previous);
                    if (checked) next.add(id); else next.delete(id);
                    return next;
                  });
                }}/>
              </label>;
            })}
          </fieldset> : null}
          {!ids.length ? <p className="workbench-form-help">{zh ? "先在工作台把对话加入项目。" : "Add conversations to this project from the workbench."}</p> : null}
        </section>
        <section className="settings-form-group local-agent-instruction">
          <div className="settings-group-heading">
            <Sparkles size={15} aria-hidden="true"/>
            <label htmlFor={instructionId}><h3>{zh ? "本轮整理意图（可选）" : "Guidance for this run (optional)"}</h3></label>
          </div>
          <div className="reorganize-presets" role="group" aria-label={zh ? "快捷整理意图" : "Quick guidance presets"}>
            {AGENT_GOAL_PRESETS.map(item => {
              const text = zh ? item.promptCn : item.promptEn;
              return <button key={item.id} type="button" disabled={busy || active} className={`reorganize-preset-chip${instruction.trim() === text ? " is-active" : ""}`}
                onClick={() => setInstruction(currentText => currentText.trim() === text ? "" : text)}>
                {zh ? item.cn : item.en}
              </button>;
            })}
          </div>
          <textarea id={instructionId} rows={2} maxLength={AGENT_INSTRUCTION_LIMIT} disabled={busy || active} value={instruction}
            onChange={event => setInstruction(event.target.value)}
            placeholder={zh ? "例如：聚焦最新架构取舍，或只补充排查过程…" : "e.g. Focus on the latest architecture decisions, or add troubleshooting steps…"} />
        </section>
        <label className="settings-form-group local-agent-auto">
          <RefreshCw size={16} aria-hidden="true"/>
          <span className="local-agent-auto-copy"><strong>{zh ? "自动整理" : "Automatic updates"}</strong>
            <small id={autoDescription}>{zh ? "对话同步后自动生成待核对草稿" : "Generate a draft for review after syncing"}</small>
          </span>
          <input type="checkbox" role="switch" aria-label={zh ? "自动整理" : "Automatic updates"} aria-describedby={autoDescription}
            checked={auto} disabled={busy || active} onChange={event => setAuto(event.target.checked)} />
          <span className="local-agent-switch-track" aria-hidden="true"/>
        </label>
        <p className="workbench-form-help settings-privacy-note local-agent-data-note"><ShieldCheck size={14} aria-hidden="true"/>
          <span>{zh ? "Agent 会收到当前 Markdown、所选对话的新消息和相关上下文。" :
            "The agent receives the current Markdown, new messages from selected chats, and nearby context."}</span>
        </p>
        {active ? <AgentRunProgress
          agentName={LOCAL_AGENTS[state?.agent ?? agent]}
          status={state?.status}
          progress={state?.progress}
          fallbackSourceCount={selected.length}
          fallbackMessageCount={unorganizedCount}
          zh={zh}
          onCancel={() => void perform(async () => {
            await chrome.runtime.sendMessage({ type: "ATLAS_AGENT_CANCEL", projectId: projectIdentity(project) } satisfies AgentUpdateMessage);
          })}
          cancelling={busy}
        /> : null}
        {state?.status === "failed" && state.failure ? <p role="alert" className="workbench-form-error">{formatAgentFailureText(state.failure, state.failureDetail, LOCAL_AGENTS[state.agent], zh)}</p> : null}
      </>}
      {error ? <p role="alert" className="workbench-form-error">{error}</p> : null}
    </div>
    <footer className="workbench-form-footer">
      {state?.auto && (draft || active) ? <button type="button" className="workbench-form-secondary" disabled={busy} onClick={() => void pause()}>{zh ? "暂停自动整理" : "Pause automatic updates"}</button> : null}
      {draft ? <>
        <button type="button" disabled={busy} onClick={() => void discard()}>{zh ? "丢弃草稿" : "Discard draft"}</button>
        <button type="button" className="primary" disabled={busy || expired} onClick={() => void perform(() => onApply(draft.token))}>{zh ? "采用并保存新版本" : "Apply as new version"}</button>
      </> : <>
        <button type="button" disabled={busy || active || !selected.length} onClick={() => void configure(false)}>{zh ? "保存设置" : "Save settings"}</button>
        <button type="button" className="primary" disabled={busy || active || !selected.length} onClick={() => void configure(true)}>{zh ? "生成草稿" : "Generate draft"}</button>
      </>}
    </footer>
  </WorkbenchDialog>;
}
