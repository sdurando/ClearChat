import type { AgentDraftWarning, AgentFailure } from "../shared/agent-update";

export const AGENT_GOAL_PRESETS = [
  {
    id: "progress",
    cn: "项目进展与决策",
    en: "Status & decisions",
    promptCn: "重点提炼当前进展、已定方案、关键取舍依据与待决问题。",
    promptEn: "Focus on current status, agreed decisions with rationale, and open questions.",
  },
  {
    id: "architecture",
    cn: "架构与技术设计",
    en: "Architecture",
    promptCn: "聚焦系统架构、接口契约、数据流、边界条件与风险取舍。",
    promptEn: "Focus on architecture, contracts, data flow, edge cases, and technical trade-offs.",
  },
  {
    id: "study",
    cn: "学习笔记与推导",
    en: "Study notes",
    promptCn: "保留核心概念推导、例题、易错点与纠错过程，便于后续复习。",
    promptEn: "Retain reasoning steps, worked examples, misconceptions, and corrections for review.",
  },
  {
    id: "debug",
    cn: "排障与复盘记录",
    en: "Troubleshooting",
    promptCn: "按问题现象、排查假设、已验证结论、最终修复与遗留风险整理。",
    promptEn: "Organize by symptoms, hypotheses tested, verified findings, resolution, and remaining risks.",
  },
] as const;

export function formatAgentDraftWarning(warning: AgentDraftWarning, zh: boolean): string {
  if (warning.code === "unresolved_citations") {
    const refs = warning.references.join(zh ? "、" : ", ");
    return zh
      ? `部分引用无法定位原文（${refs}），可核对后决定是否采纳。`
      : `Some citations could not be resolved (${refs}). Review before applying.`;
  }
  return zh
    ? "本次草稿未引用新增消息，仅保留或改写了已有内容，请先查看差异。"
    : "This draft does not cite newly added messages; it only revises or keeps existing content. Check the diff before applying.";
}

export function formatAgentFailureText(code: AgentFailure | "busy" | undefined, detail: string | undefined, agentName: string, zh: boolean): string {
  const base = (() => {
    switch (code) {
      case "bridge":
        return zh ? "找不到本地连接程序。安装或更新后再试。" : "Install or update the local bridge and try again.";
      case "auth_required":
        return zh ? `请先登录 ${agentName} 或刷新登录凭据。` : `Sign in to ${agentName} or refresh its credentials.`;
      case "rate_limited":
        return zh ? `${agentName} 已达到速率或用量限制，请稍后重试。` : `${agentName} reached a rate or usage limit. Try again later.`;
      case "timed_out":
        return zh ? `${agentName} 整理超时，可缩小来源范围后重试。` : `${agentName} timed out. Try again or narrow the sources.`;
      case "agent_missing":
        return zh ? `本机未找到 ${agentName} 的命令行程序。` : `${agentName} CLI was not found on this device.`;
      case "interrupted":
        return zh ? "本地 Agent 连接中断，请检查连接程序后重试。" : "The local bridge connection was interrupted. Try again.";
      case "too_large":
        return zh ? "内容超过单次整理限制，请缩小来源范围后重试。" : "This update exceeds the size limit. Select fewer sources and try again.";
      case "empty":
        return zh ? "所选对话还没有可整理的正文。" : "The selected chats have no synced messages to summarize.";
      case "source_changed":
        return zh ? "整理期间项目或来源已更新，请重试。" : "The project or sources changed during drafting. Try again.";
      case "invalid_draft":
        return zh ? "Agent 返回的草稿缺少可核对的新引用，或包含无法定位的引用。" : "The draft is missing a verifiable new citation or has an unresolved citation.";
      case "busy":
        return zh ? "请先处理正在整理或待核对的草稿。" : "Finish reviewing the pending draft or wait for the current run.";
      default:
        return zh ? `${agentName} 整理失败，请检查版本及登录状态后重试。` : `${agentName} failed. Check its version and sign-in status, then retry.`;
    }
  })();
  return detail?.trim() ? `${base} (${detail.trim()})` : base;
}

export function exportSourcesFilename(projectTitle?: string): string {
  const cleaned = (projectTitle ?? "")
    .trim()
    .replace(/[<>:"/\\|?*\p{Cc}]+/gu, "-")
    .replace(/\s+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[.-]+|[.-]+$/gu, "")
    .slice(0, 48);
  return cleaned ? `${cleaned}-sources.md` : "atlas-sources.md";
}
