import { LOCAL_AGENTS, type LocalAgent } from "./agent-update";
import { CODE_TASK_TYPE, LEGACY_CODE_TASK_TYPE, type CodeTask, type CodeTaskProtocol } from "./gemini-codex-task";

export const TASK_SOURCE_LIMIT = 120_000;
export const TASK_ACCEPTANCE_LIMIT = 12_000;
export const TASK_RUNTIME_LIMIT = 30 * 60_000;
export const TASK_PICKER_LIMIT = 4 * 60_000;

export const taskDraftKey = (tabId: number) => `specleaf-task-draft:${tabId}`;
export const AGENT_TASK_SIGNAL = "specleaf-task-changed";

export interface AgentTaskSource {
  conversationId: string;
  title: string;
  messageId: string;
  platformMessageId?: string;
  text: string;
  url: string;
  codeTask?: CodeTask;
  codexTask?: CodeTask;
  taskProtocol?: CodeTaskProtocol;
}

export interface AgentTaskDraft extends AgentTaskSource {
  id: string;
  createdAt: number;
  responsePosition?: number;
  documentId?: string;
}

export interface CodexRepository {
  name: string;
  repository: string;
}

export interface AgentTaskResult {
  worktree: string;
  branch: string;
  base: string;
  threadId?: string;
  files: string[];
  filesOmitted?: number;
  checks: Array<{ command: string; exitCode: number }>;
  summary: string;
}

export interface AgentTaskProgress extends Pick<AgentTaskResult, "worktree" | "branch" | "base" | "threadId"> {
  startedAt?: number;
  lastStep?: string;
  lastCommand?: string;
  cancellable?: boolean;
}

export interface AgentTaskDiff {
  stat: string;
  patch: string;
  untrackedFiles: string[];
  truncated: boolean;
}

export type AgentTaskFailure = "bridge" | "upgrade" | "agent_missing" | "repository" | "worktree" | "agent_failed" | "interrupted" | "timed_out"
  | "auth_required" | "rate_limited" | "too_large" | "cancelled";

export interface AgentTask {
  id: string;
  projectId: string;
  projectTitle: string;
  versionId: string;
  versionUpdatedAt: number;
  source: AgentTaskSource;
  repository: string;
  acceptance: string;
  createdAt: number;
  updatedAt: number;
  agent?: LocalAgent;
  status: "running" | "completed" | "failed" | "cancelled";
  progress?: AgentTaskProgress;
  result?: AgentTaskResult;
  failure?: AgentTaskFailure;
  cancelRequestedAt?: number;
  cleanedAt?: number;
}

export type AgentTaskMessage =
  | { type: "ATLAS_TASK_PREPARE"; source: Omit<AgentTaskSource, "url" | "messageId" | "codeTask" | "codexTask" | "taskProtocol">; position: number }
  | { type: "ATLAS_TASK_BIND"; projectId: string; repository: string }
  | { type: "ATLAS_TASK_LIST_REPOSITORIES"; projectId: string }
  | { type: "ATLAS_TASK_PICK_REPOSITORY"; projectId: string; zh: boolean }
  | { type: "ATLAS_TASK_START"; draftId: string; projectId: string; versionId: string; versionUpdatedAt: number; acceptance: string; repository?: string; tabId?: number; agent?: LocalAgent }
  | { type: "ATLAS_TASK_START_DIRECT"; projectId: string; versionId: string; versionUpdatedAt: number; title?: string;
      instruction: string; acceptance: string; includeProjectDoc?: boolean; conversationId?: string; repository?: string; agent?: LocalAgent }
  | { type: "ATLAS_TASK_LIST_AGENTS"; projectId: string }
  | { type: "ATLAS_TASK_CANCEL"; projectId: string; taskId: string }
  | { type: "ATLAS_TASK_DIFF"; projectId: string; taskId: string }
  | { type: "ATLAS_TASK_CLEANUP"; projectId: string; taskId: string; discardChanges?: boolean };

export interface VerifyCodeTaskReply {
  type: "ATLAS_TASK_VERIFY_REPLY" | "ATLAS_TASK_VERIFY_GEMINI";
  conversationId: string;
  sourceUrl: string;
  text: string;
  platformMessageId?: string;
  position: number;
}

export type NativeTaskRequest =
  | { type: "task_list_repositories" }
  | { type: "task_list_agents" }
  | { type: "task_repo"; repository: string }
  | { type: "task_pick_repo"; initialDirectory?: string; zh: boolean }
  | { type: "task_run"; id: string; repository: string; prompt: string; agent?: LocalAgent }
  | { type: "task_cancel"; id: string }
  | { type: "task_diff"; id: string; repository: string; base?: string }
  | { type: "task_cleanup"; id: string; repository: string; base?: string; discardChanges?: boolean };

export type NativeTaskReply =
  | { ok: true; repository: string }
  | { ok: true; repositories: CodexRepository[] }
  | { ok: true; agents: LocalAgent[] }
  | { ok: true; progress: AgentTaskProgress }
  | { ok: true; result: AgentTaskResult }
  | { ok: true; diff: AgentTaskDiff }
  | { ok: true; cleaned: true }
  | { ok: false; code: AgentTaskFailure | "picker" | "busy" | "dirty"; result?: AgentTaskResult };

export function taskReviewText(task: AgentTask, zh: boolean) {
  if (!task.result || task.status !== "completed") return "";
  const { files, filesOmitted, checks, summary } = task.result;
  const agent = LOCAL_AGENTS[task.agent ?? "codex"];
  const proposal = task.source.codeTask ?? task.source.codexTask;
  const title = proposal?.title ?? (task.source.messageId.startsWith("direct:") ? task.source.title : undefined);
  const protocol = task.source.taskProtocol ?? (task.source.codeTask ? CODE_TASK_TYPE : LEGACY_CODE_TASK_TYPE);
  return [zh ? `## ${task.projectTitle} · ${agent} 执行回执` : `## ${task.projectTitle} · ${agent} result`,
    ...(title ? [zh ? `任务：${title}` : `Task: ${title}`,
      ...(task.acceptance ? [zh ? `### 已确认的验收条件\n${task.acceptance}` : `### Approved acceptance criteria\n${task.acceptance}`] : [])] : []),
    ...(task.source.url ? [zh ? `方案来源：${task.source.url}` : `Source: ${task.source.url}`] : []),
    zh ? "### 改动文件" : "### Changed files",
    files.length ? files.map(file => `- ${file}`).join("\n") : (zh ? "Git 未记录文件改动。" : "Git reported no changed files."),
    ...(filesOmitted ? [zh ? `另有 ${filesOmitted} 个文件。` : `${filesOmitted} more files.`] : []),
    zh ? "### 自动记录的验证命令" : "### Recorded verification commands",
    checks.length ? checks.map(check => `- ${check.exitCode === 0 ? (zh ? "通过" : "Passed") : (zh ? `失败 (${check.exitCode})` : `Failed (${check.exitCode})`)} · ${check.command}`).join("\n")
      : (zh ? "未捕获独立的测试或检查命令。" : "No standalone test or check command was captured."),
    zh ? `### ${agent} 说明` : `### ${agent} notes`, summary,
    zh ? "请对照这条对话里的原方案和验收条件复核，并指出还需要确认的地方。" : "Please review this against the original plan and acceptance criteria and identify anything still to verify.",
    ...(proposal ? [zh
      ? `如果需要继续修改，请按 ${protocol} 格式给出一项后续任务。`
      : `If further changes are needed, propose one follow-up task using the ${protocol} format.`] : [])].join("\n\n");
}

