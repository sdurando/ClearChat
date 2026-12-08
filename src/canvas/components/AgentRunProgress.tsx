import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentDraftMetrics, AgentUpdatePhase, AgentUpdateProgress, AgentUpdateStatus } from "../../shared/agent-update";
import "../agent-run-progress.css";

const PHASES: readonly AgentUpdatePhase[] = ["preparing", "thinking", "writing", "verifying"];

const PHASE_LABELS: Record<AgentUpdatePhase, [string, string]> = {
  preparing: ["准备资料", "Preparing"],
  thinking: ["分析中", "Thinking"],
  writing: ["撰写草稿", "Drafting"],
  verifying: ["校验引用", "Verifying"],
};

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatCharCount(chars: number, zh: boolean): string {
  if (chars >= 10_000) return zh ? `${(chars / 1000).toFixed(1)}k 字` : `${(chars / 1000).toFixed(1)}k chars`;
  return zh ? `${chars.toLocaleString()} 字` : `${chars.toLocaleString()} chars`;
}

export function formatAgentDraftMetrics(metrics: AgentDraftMetrics | undefined, zh: boolean): string {
  if (!metrics) return "";
  const parts: string[] = [];
  const seconds = Math.max(1, Math.round(metrics.durationMs / 1000));
  const durationText = seconds >= 60
    ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    : `${seconds}s`;
  parts.push(zh ? `耗时 ${durationText}` : `Took ${durationText}`);
  if (metrics.messageCount > 0) {
    parts.push(zh ? `合并 ${metrics.messageCount} 条消息` : `${metrics.messageCount} msgs`);
  }
  if (metrics.citationCount > 0) {
    parts.push(zh ? `${metrics.citationCount} 处引用` : `${metrics.citationCount} citations`);
  }
  return parts.join(" · ");
}

export function AgentRunProgress({
  agentName,
  status,
  preparing = false,
  progress,
  fallbackSourceCount,
  fallbackMessageCount,
  zh,
  compact = false,
  onCancel,
  cancelling = false,
}: {
  agentName: string;
  status?: AgentUpdateStatus;
  preparing?: boolean;
  progress?: AgentUpdateProgress;
  fallbackSourceCount?: number;
  fallbackMessageCount?: number;
  zh: boolean;
  compact?: boolean;
  onCancel?: () => void;
  cancelling?: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const queued = !preparing && status === "queued";
  const active = preparing || status === "running" || status === "queued";
  const fallbackStartRef = useRef<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    if (!active) {
      fallbackStartRef.current = null;
      setPreviewOpen(false);
      return;
    }
    fallbackStartRef.current ??= Date.now();
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (!active) return null;

  const phase: AgentUpdatePhase = progress?.phase ?? (preparing ? "preparing" : "thinking");
  const phaseIndex = PHASES.indexOf(phase);
  const startedAt = progress?.startedAt ?? fallbackStartRef.current ?? now;
  const elapsed = formatElapsed(now - startedAt);
  const sourceCount = progress?.sourceCount ?? fallbackSourceCount ?? 0;
  const messageCount = progress?.messageCount ?? fallbackMessageCount ?? 0;
  const promptChars = progress?.promptChars ?? 0;
  const charsGenerated = progress?.charsGenerated ?? 0;
  const latestHeading = progress?.latestHeading?.trim();
  const previewTail = progress?.previewTail?.trim();

  const title = preparing
    ? t("正在读取项目资料…", "Preparing project sources…")
    : queued
      ? t("已排队，等待本地 Agent…", "Queued for the local agent…")
      : t(`${agentName} 正在整理…`, `${agentName} is drafting…`);

  const scopeParts: string[] = [];
  if (sourceCount > 0) scopeParts.push(zh ? `${sourceCount} 个对话` : `${sourceCount} ${sourceCount === 1 ? "chat" : "chats"}`);
  if (messageCount > 0) scopeParts.push(zh ? `${messageCount} 条消息` : `${messageCount} msgs`);
  if (promptChars > 0) scopeParts.push(formatCharCount(promptChars, zh));

  const outputParts: string[] = [];
  if (charsGenerated > 0) outputParts.push(zh ? `已生成 ${formatCharCount(charsGenerated, true)}` : `${formatCharCount(charsGenerated, false)} written`);
  if (latestHeading) outputParts.push(zh ? `正在写「${latestHeading}」` : `Writing “${latestHeading}”`);

  return (
    <div className={`agent-run-progress${compact ? " is-compact" : ""}`} role="status" aria-live="polite">
      <div className="agent-run-progress-head">
        <span className="agent-run-progress-title">
          <Loader2 size={13} className="spin" aria-hidden="true" />
          <strong>{title}</strong>
        </span>
        <div className="agent-run-progress-right">
          <span className="agent-run-progress-elapsed" aria-label={t("已耗时", "Elapsed time")}>{elapsed}</span>
          {onCancel && !preparing ? (
            <button
              type="button"
              className="agent-run-cancel-btn"
              disabled={cancelling}
              onClick={onCancel}
            >
              {cancelling ? t("取消中…", "Stopping…") : t("取消", "Cancel")}
            </button>
          ) : null}
        </div>
      </div>
      {!queued ? (
        <div className="agent-run-progress-steps" aria-label={t("整理阶段", "Progress steps")}>
          {PHASES.map((item, idx) => {
            const state = idx < phaseIndex ? "done" : idx === phaseIndex ? "active" : "pending";
            return (
              <div key={item} className={`agent-run-step is-${state}`}>
                <span className="agent-run-step-bar" aria-hidden="true" />
                <span className="agent-run-step-label">{PHASE_LABELS[item][zh ? 0 : 1]}</span>
              </div>
            );
          })}
        </div>
      ) : null}
      {scopeParts.length > 0 ? (
        <p className="agent-run-progress-meta">
          <span>{t("本次范围：", "Scope: ")}</span>
          {scopeParts.join(" · ")}
        </p>
      ) : null}
      {outputParts.length > 0 ? (
        <p className="agent-run-progress-output">{outputParts.join(" · ")}</p>
      ) : null}
      {previewTail ? (
        <div className="agent-run-progress-preview">
          <button
            type="button"
            className="agent-run-preview-toggle"
            aria-expanded={previewOpen}
            onClick={() => setPreviewOpen(open => !open)}
          >
            {previewOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span>{previewOpen ? t("收起实时输出", "Hide live output") : t("查看实时输出", "Show live output")}</span>
          </button>
          {previewOpen ? <pre className="agent-run-preview-body">{previewTail}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}
