import type { AgentMarkdownDraft } from "./agent-markdown";

export const LOCAL_AGENTS = { codex: "Codex", claude: "Claude Code", gemini: "Gemini CLI", opencode: "OpenCode", cursor: "Cursor Agent" } as const;
export type LocalAgent = keyof typeof LOCAL_AGENTS;
export interface LocalAgentCapabilities { supportsSummarize: boolean; supportsCodeTask: boolean }
export const LOCAL_AGENT_CAPABILITIES = {
  codex: { supportsSummarize: true, supportsCodeTask: true },
  claude: { supportsSummarize: true, supportsCodeTask: true },
  gemini: { supportsSummarize: true, supportsCodeTask: true },
  opencode: { supportsSummarize: true, supportsCodeTask: true },
  cursor: { supportsSummarize: true, supportsCodeTask: true },
} as const satisfies Record<LocalAgent, LocalAgentCapabilities>;

export interface LocalAgentDetail extends LocalAgentCapabilities {
  available: boolean;
  source?: "configured" | "desktop" | "ide" | "path";
  path?: string;
}
export type LocalAgentDetails = Record<LocalAgent, LocalAgentDetail>;
export const AGENT_HOST = "com.specleaf.agent";
export const AGENT_UPDATE_SIGNAL = "specleaf-agent-update-changed";
export const AGENT_UPDATE_ALARM = "specleaf-agent-update";
export const AGENT_UPDATE_DELAY = 180_000;
export const AGENT_AUTO_MIN_NEW_MESSAGES = 10;
export const AGENT_HOST_RESPONSE_TIMEOUT = 315_000;
export const AGENT_INSTRUCTION_LIMIT = 2_000;

export function isAgentInstruction(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string" && value.length <= AGENT_INSTRUCTION_LIMIT;
}

export type AgentUpdateStatus = "queued" | "running" | "failed" | "current" | "ready";
export type AgentUpdatePhase = "preparing" | "thinking" | "writing" | "verifying";

export interface AgentUpdateProgress {
  phase: AgentUpdatePhase;
  startedAt: number;
  sourceCount: number;
  messageCount: number;
  promptChars: number;
  charsGenerated?: number;
  latestHeading?: string;
  /** 最多保留尾部约 600 个字符的纯文本。 */
  previewTail?: string;
  cancellable?: boolean;
}

export interface AgentDraftMetrics {
  durationMs: number;
  sourceCount: number;
  messageCount: number;
  citationCount: number;
}

export type AgentUpdateTrigger = "manual" | "auto";
export type LocalAgentProgress = Pick<AgentUpdateProgress, "charsGenerated" | "latestHeading" | "previewTail" | "cancellable">
  & { phase: "thinking" | "writing" };

export const AGENT_HOST_FAILURE_CODES = ["auth_required", "rate_limited", "timed_out", "agent_missing", "too_large", "agent_failed"] as const;
export type AgentFailure = typeof AGENT_HOST_FAILURE_CODES[number] | "bridge" | "interrupted" | "empty" | "source_changed" | "invalid_draft";

export interface AgentSourceSnapshot {
  id: string;
  fingerprint: string;
  messages: Record<string, string>;
}

export type AgentDraftWarning =
  | { code: "unresolved_citations"; references: string[] }
  | { code: "no_new_message_citations" };

export interface LocalAgentDraft {
  token: string;
  baseId: string;
  baseUpdatedAt: number;
  update: AgentMarkdownDraft;
  sources: AgentSourceSnapshot[];
  warnings?: AgentDraftWarning[];
  metrics?: AgentDraftMetrics;
  origin?: AgentUpdateTrigger;
}

export interface AgentUpdate {
  id: string;
  agent: LocalAgent;
  auto: boolean;
  sourceIds: string[];
  status: AgentUpdateStatus;
  dueAt?: number;
  running?: { token: string; expiresAt: number };
  progress?: AgentUpdateProgress;
  runTrigger?: AgentUpdateTrigger;
  failure?: AgentFailure;
  failureDetail?: string;
  /** Guidance for the next run, cleared when it finishes. */
  instruction?: string;
  requestId?: string;
  lastAttempt?: string;
  covered?: AgentSourceSnapshot[];
  draft?: LocalAgentDraft;
}

export type AgentUpdateMessage =
  | { type: "ATLAS_AGENT_CONNECT" }
  | { type: "ATLAS_AGENT_PICK_PATH"; agent?: LocalAgent; zh?: boolean }
  | { type: "ATLAS_AGENT_SET_PATH"; agent: LocalAgent; path: string }
  | { type: "ATLAS_AGENT_PAUSE"; projectId: string }
  | { type: "ATLAS_AGENT_CANCEL"; projectId: string }
  | { type: "ATLAS_AGENT_CONFIGURE"; projectId: string; agent: LocalAgent; sourceIds: string[]; auto: boolean; run: boolean; instruction?: string }
  | { type: "ATLAS_AGENT_DISCARD"; projectId: string; token: string };

export type SidecarAgentRun = {
  type: "ATLAS_AGENT_SIDECAR_RUN"; projectId: string; versionId: string; updatedAt: number;
  conversationId: string; requestId: string; instruction?: string;
};

export type LocalAgentRequest = { type: "hello" } | { type: "run"; agent: LocalAgent; prompt: string; runId?: string }
  | { type: "run_cancel"; runId: string }
  | { type: "agent_pick_path"; agent?: LocalAgent; zh: boolean }
  | { type: "agent_set_path"; agent: LocalAgent; path: string };
export type LocalAgentPathFailure = "invalid_path" | "settings_unavailable" | "cancelled" | "picker" | "upgrade";
export type LocalAgentReply = { ok: true; agents: LocalAgent[]; agentDetails?: LocalAgentDetails } | { ok: true; markdown: string }
  | { ok: false; code: AgentFailure | "cancelled"; detail?: string };
export type LocalAgentPathReply = { ok: true; path: string } | { ok: false; code: LocalAgentPathFailure };
export type NativeAgentReply = LocalAgentReply | LocalAgentPathReply | { ok: true; progress: LocalAgentProgress };
