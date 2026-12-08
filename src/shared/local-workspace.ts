import type { AgentMarkdownDraft } from "./agent-markdown";
import type { AgentSourceSnapshot } from "./agent-update";
import type { ProjectPage, ProjectPageKind } from "./project-pages";
import { platformName } from "./platforms";

export const LOCAL_WORKSPACE_SIGNAL = "specleaf-local-workspace-changed";
export const WORKSPACE_PROGRESS_FILENAME = "项目进展.md";
export const WORKSPACE_HTML_LIMIT = 4 * 1024 * 1024;
export const DEFAULT_AGENT_MODE_KEY = "specleaf-default-agent-mode";
export type WorkspaceAgentMode = "page" | "progress" | "both";

export function readDefaultAgentMode(): WorkspaceAgentMode {
  try {
    const value = globalThis.localStorage?.getItem(DEFAULT_AGENT_MODE_KEY);
    if (value === "page" || value === "progress" || value === "both") return value;
  } catch { /* ignore storage errors */ }
  return "page";
}

export function writeDefaultAgentMode(mode: WorkspaceAgentMode): void {
  try {
    globalThis.localStorage?.setItem(DEFAULT_AGENT_MODE_KEY, mode);
  } catch { /* ignore storage errors */ }
}

export type WorkspacePermissionState = "unsupported" | "unconfigured" | "needs_permission" | "ready";
export interface WorkspaceRootStatus { state: WorkspacePermissionState; name?: string }

export interface WorkspaceRootRecord {
  id: string;
  handle: FileSystemDirectoryHandle;
  name: string;
  updatedAt: number;
  workspaceKey: string;
}
export interface WorkspaceRootUnlinkedRecord {
  id: string;
  unlinked: true;
  updatedAt: number;
}
export interface WorkspaceConversationState { filename: string; aliases: Record<string, string>; title?: string; platform?: string }
export interface WorkspaceProjectRecord {
  id: string;
  folderName: string;
  lastSyncedAt: number;
  covered: AgentSourceSnapshot[];
  /** Exported messages processed by a Markdown or HTML revision. */
  consumedCovered?: AgentSourceSnapshot[];
  lastConsumedAt?: number;
  lastObservedDocHash?: string;
  lastDocHash?: string;
  lastDocMtime?: number;
  lastHandoffId?: string;
  /** Tracks the browser side independently of the exact bytes and marker on disk. */
  lastProjectDocHash?: string;
  workspaceKey: string;
  conversations: Record<string, WorkspaceConversationState>;
  nextAliasIndex: number;
}

export interface WorkspaceIncomingDocument {
  draft: AgentMarkdownDraft;
  mtime: number;
  hash: string;
  conflict: boolean;
}

export interface WorkspaceSyncResult {
  folderRelativePath: string;
  conversationsWritten: number;
  newMessagesCount: number;
  editedMessagesCount?: number;
  removedMessagesCount?: number;
  totalMessagesCount?: number;
  addedConversations?: Array<{ filename: string; title: string; platform: string; messageCount: number }>;
  updatedConversations?: Array<{ filename: string; title: string; platform: string; addedCount: number; editedCount: number; removedCount: number }>;
  emptyConversations?: Array<{ id: string; title: string; platform: string }>;
  imagesExported: number;
  imagesMissing?: number;
  documentUpdated: boolean;
  incomingDocument?: WorkspaceIncomingDocument;
  pages: ProjectPage[];
  skippedPages: string[];
}

export interface WorkspaceSyncOptions {
  zh: boolean;
  readPages?: boolean;
  onProgress?: (progress: WorkspaceSyncProgress) => void;
  pushDocument?: boolean;
  /** Pass the reviewed disk hash (null if absent) for an explicit overwrite tied to that revision. */
  expectedDocumentHash?: string | null;
}

export type WorkspaceSyncProgress =
  | { phase: "prepare" | "outputs" }
  | { phase: "messages"; processed: number; total: number };

export type WorkspacePageFocus = "custom" | "auto" | "product" | "study" | "notes" | "quiz" | "visual";
export type WorkspaceProgressFocus = "custom" | "auto" | "project" | "study" | "research" | "writing";

type WorkspacePromptDelta = Pick<WorkspaceSyncResult,
  "editedMessagesCount" | "removedMessagesCount" | "totalMessagesCount" | "addedConversations" | "updatedConversations">;
type PromptProject = { projectTitle: string; folderRelativePath: string; instruction?: string; zh: boolean } & WorkspacePromptDelta;
export type WorkspaceProgressPromptOptions = PromptProject & {
  newMessagesCount: number;
  focus?: WorkspaceProgressFocus;
};
export type WorkspacePagePromptOptions = PromptProject & {
  kind?: ProjectPageKind | "custom";
  focus?: WorkspacePageFocus;
  existingFilename?: string;
  hasProgressDoc?: boolean;
  newMessagesCount?: number;
};
export type WorkspaceCombinedPromptOptions = WorkspacePagePromptOptions & {
  newMessagesCount: number;
  progressFocus?: WorkspaceProgressFocus;
};

export function mapPageFocusToProgressFocus(focus: WorkspacePageFocus | undefined): WorkspaceProgressFocus {
  switch (focus) {
    case "custom": return "custom";
    case "product": return "project";
    case "study": return "study";
    default: return "auto";
  }
}

function focusPreferenceHint(focus: WorkspacePageFocus | undefined, zh: boolean): string | undefined {
  switch (focus) {
    case "product":
      return zh
        ? "阅读目标：回顾产品或系统的现状、决策依据与未决问题。按读者需要选用 product 的相关模块；核心任务是横向选型时可用 comparison。"
        : "Reading goal: recover the product or system's current state, decision rationale, and open questions. Use the product modules that support that goal. Use comparison when the main task is choosing between options.";
    case "study":
      return zh
        ? "阅读目标：接着学或验证能否独立作答。用 study 呈现材料支持的笔记和练习，需要分阶段续学时启用 path。"
        : "Reading goal: resume learning or check independent recall. Use study for notes and exercises supported by the source, with path when readers need to resume a staged plan.";
    case "notes":
      return zh
        ? "轻偏好提示：偏重结构化笔记、清晰目录与复习进度（按需搭配图解或小测）。"
        : "Soft preference: lean toward structured study notes with clear outline and review tracking.";
    case "quiz":
      return zh
        ? "轻偏好提示：偏重刷题自测、闪卡回忆与错题巩固（按需搭配精简笔记）。"
        : "Soft preference: lean toward active-recall flashcards, self-test quizzes, and a mistake review list.";
    case "visual":
      return zh
        ? "轻偏好提示：偏重产品/架构图解、演进脉络或对比矩阵等可视化表达（按需搭配精炼结论）。"
        : "Soft preference: lean toward interactive architecture/evolution diagrams and comparison matrices paired with concise takeaways.";
    default:
      return undefined;
  }
}

function safeExistingPageTarget(existingFilename?: string): string | undefined {
  return existingFilename && !/[\\/:*?"<>|\p{Cc}]/u.test(existingFilename) && /\.html$/iu.test(existingFilename)
    ? JSON.stringify(existingFilename)
    : undefined;
}

function workspaceSkillGuide(skill: "clearchat-summarize" | "clearchat-interactive-page", zh: boolean): string {
  return `.agents/skills/${skill}/${zh ? "SKILL.md" : "SKILL.en.md"}`;
}

function pageLanguageInstruction(zh: boolean): string {
  return zh
    ? '网页正文、标题、导航、状态、题目与解析使用简体中文，模板输入设置 `"lang": "zh"`（自定义 HTML 设置 `lang="zh-CN"`）。保留引用原话及代码。'
    : 'Write page content, titles, navigation, statuses, questions, and explanations in English. Set `"lang": "en"` in the template input or `lang="en"` in custom HTML. Preserve quoted source text and code.';
}

function progressFocusHint(focus: WorkspaceProgressFocus | undefined, zh: boolean): string | undefined {
  switch (focus) {
    case "project":
      return zh
        ? "文档模式偏好：采用 project（项目与产品）模式，按「当前状态与下一步」、定位与竞品边界、关键转向与阶段路线、验证清单组织。"
        : "Document profile preference: use the `project` profile (Current State & Next Steps, scope & landscape, key pivots & roadmap, verification checklist).";
    case "study":
      return zh
        ? "文档模式偏好：采用 study（学习与刷题）模式，按「学习进度与下次续学」、概念与公式速查、卡点纠偏、完整原题/错题与分步题解组织，禁止抽样略题。"
        : "Document profile preference: use the `study` profile (Learning Progress & Next Practice, concepts & formulas, misconceptions, full worked exercises & mistakes without sampling).";
    case "research":
      return zh
        ? "文档模式偏好：采用 research（调研对比）模式，按「核心判断与未决分歧」、硬约束与已淘汰项、共享维度对比表（区分一手核验与模型口述并标注时效）、按场景推荐口径与跨来源分歧组织。"
        : "Document profile preference: use the `research` profile (Key Findings & Open Questions, hard constraints & eliminated options, shared comparison table distinguishing verified facts from unverified model claims with recency, scenario picks, and cross-source disagreements).";
    case "writing":
      return zh
        ? "文档模式偏好：采用 writing（写作构思）模式，顶置当前可直接使用成稿、可复用的语气风格与禁用表达清单、候选方向演进（已淘汰草稿收敛为 1 句理由）与高辨识度原话反馈。"
        : "Document profile preference: use the `writing` profile (Intent & Selection Criteria, ready-to-use current favorite draft up top, reusable voice/taboo style list, concise candidate evolution, and preserved phrasing/feedback).";
    default:
      return undefined;
  }
}

function customProgressInstruction(instruction: string | undefined, isCustom: boolean, zh: boolean): string | undefined {
  const trimmed = instruction?.trim();
  if (isCustom) {
    if (trimmed) {
      return zh
        ? `自由定制模式：以用户的定制要求为第一优先级自由设计文档结构与呈现方式（不必强套固定文档模式），同时严格遵守 ClearChat 基础底座契约（全量核对原对话、真实锚点链接、保留 handoffMarker、交付前 --check）。\n\n用户定制要求：${trimmed}`
        : `Custom mode: prioritize the user's custom instructions to design the document structure freely (no need to force a fixed profile), while keeping ClearChat's base contract (grounded in full conversations, real message anchors, handoffMarker, and --check verification).\n\nUser custom prompt: ${trimmed}`;
    }
    return zh
      ? "自由定制模式（未填额外要求）：请根据对话内容自由决定最清晰的标题、章节与表达形式（可直接选用匹配的文档模式，也可自由组织），同时遵守 ClearChat 基础底座契约。"
      : "Custom mode (no extra prompt supplied): choose the clearest structure and phrasing for this conversation freely (either using a matching profile or a custom layout) while keeping ClearChat's base contract.";
  }
  return trimmed;
}

function customPageInstruction(instruction: string | undefined, isCustom: boolean, zh: boolean): string | undefined {
  const trimmed = instruction?.trim();
  if (isCustom) {
    if (trimmed) {
      return zh
        ? `自由定制模式：严格以用户的定制要求为第一优先级，自由设计最契合的页面版面、视觉与交互（不必强套 product / review 固定模板），但必须遵守 ClearChat 基础底座契约（忠实原对话事实、离线单文件 ≤ 4 MiB、零外链 CDN、保留 handoffMarker、支持亮暗主题切换及 [1] specleaf-cite 原文引用协议）。\n\n用户定制要求：${trimmed}`
        : `Custom mode: prioritize the user's custom instructions to freely design the layout, visuals, and interactions (no need to force a built-in product/review template), while keeping ClearChat's base contract (grounded in source conversations, offline single file ≤ 4 MiB, zero external CDNs, handoffMarker, light/dark theme sync, and [1] specleaf-cite citations).\n\nUser custom prompt: ${trimmed}`;
    }
    return zh
      ? "自由定制模式（未填额外要求）：按对话特点自由决定最有助于理解的排版与交互（可直接复用内置模板，也可自由编写单文件 HTML），同时遵守 ClearChat 基础底座契约。"
      : "Custom mode (no extra prompt supplied): choose the clearest layout and interactions for this conversation freely (either a built-in template or custom single-file HTML) while keeping ClearChat's base contract.";
  }
  return trimmed
    ? (zh ? `补充想法：${trimmed}` : `Additional idea: ${trimmed}`)
    : undefined;
}

function workspaceDeltaHint({ zh, newMessagesCount, editedMessagesCount, removedMessagesCount, addedConversations, updatedConversations }:
  WorkspacePromptDelta & { zh: boolean; newMessagesCount?: number }): string {
  const newChats = addedConversations ?? [];
  const added = newMessagesCount === undefined ? updatedConversations?.reduce((sum, chat) => sum + chat.addedCount, 0) ?? 0
    : Math.max(0, newMessagesCount - newChats.reduce((sum, chat) => sum + chat.messageCount, 0));
  const edited = editedMessagesCount ?? updatedConversations?.reduce((sum, chat) => sum + chat.editedCount, 0) ?? 0;
  const removed = removedMessagesCount ?? updatedConversations?.reduce((sum, chat) => sum + chat.removedCount, 0) ?? 0;
  const chatLabel = (chat: { platform: string; filename: string }) =>
    `${JSON.stringify(platformName(chat.platform, zh ? "zh-CN" : "en"))} · ${JSON.stringify(chat.filename)}`;
  const hints: string[] = [];
  if (addedConversations !== undefined) {
    hints.push(zh ? `本次新并入 ${newChats.length} 条新对话。` : `${newChats.length} newly included conversations.`);
    for (const chat of newChats) hints.push(`- ${chatLabel(chat)} (${chat.messageCount} ${zh ? "条消息" : "messages"})`);
  }
  if (addedConversations !== undefined || updatedConversations !== undefined || edited || removed) {
    hints.push(zh ? `已有对话新增 ${added} 条 / 修改 ${edited} 条 / 分支移除 ${removed} 条消息。`
      : `Existing conversations: ${added} added / ${edited} edited / ${removed} removed messages.`);
    for (const chat of updatedConversations ?? []) {
      hints.push(`- ${chatLabel(chat)} (+${chat.addedCount} / ~${chat.editedCount} / −${chat.removedCount})`);
    }
  } else if (newMessagesCount && newMessagesCount > 0) {
    hints.push(zh ? `本次新增 ${newMessagesCount} 条消息。` : `This export includes ${newMessagesCount} new messages.`);
  }
  hints.push(zh
    ? "以 state.json 和 conversations/index.md 为准，按时间读跨平台讨论。区分新增对话与已有对话的 added / edited / removed，复核受修改或移除锚点影响的结论和引用。"
    : "Follow the chronology in state.json and conversations/index.md. Distinguish newly included conversations from added / edited / removed messages in existing ones, then review affected claims and citations.");
  return hints.join("\n");
}

function pageRevisionInstruction(target: string, zh: boolean): string {
  const extract = `node "../../.agents/skills/clearchat-interactive-page/scripts/build-review.mjs" --extract-data ${target} "review-data.json"`;
  return zh
    ? `从项目目录原地修订 ${target}。对内置模板页先运行 ${extract} 提取内置 JSON，只增量合并变更，再用 build-review.mjs 重新编译到同一文件并加 --check。保留稳定 ID、未受影响的内容和有效引用，禁止从零重写。自定义页没有内置数据时，直接在原文件中增量修改。`
    : `From the project directory, revise ${target} in place. For template pages, first run ${extract} to extract embedded JSON, merge changes incrementally, then rebuild to the same file with build-review.mjs --check. Keep stable IDs, unaffected content, and valid citations. Do not rewrite from scratch. Patch custom pages without embedded data directly.`;
}

export function buildWorkspaceProgressPrompt({ projectTitle, folderRelativePath, focus, instruction, zh, ...delta }: WorkspaceProgressPromptOptions) {
  const folder = JSON.stringify(folderRelativePath), title = JSON.stringify(projectTitle);
  const isCustom = focus === "custom";
  return [
    zh ? `使用 clearchat-summarize Skill，在 ClearChat 工作区的 ${folder} 更新 ${title} 的总结文档（同步入口文件名固定为 项目进展.md，文内标题与结构${isCustom ? "优先按用户定制要求自由编排" : "按对话类型选用对应文档模式"}）。`
      : `Use the clearchat-summarize skill to update the summary document for ${title} under ${folder} in the ClearChat workspace (write to the fixed sync filename 项目进展.md, ${isCustom ? "organizing headings and structure around the user's custom prompt" : "choosing the title, lead section, and structure from the matching document profile"}).`,
    zh ? `从工作区根目录读取 ${workspaceSkillGuide("clearchat-summarize", zh)}，用简体中文写正文，引用原话保留原语言。`
      : `From the workspace root, read ${workspaceSkillGuide("clearchat-summarize", zh)}. Write the document in English and preserve quotations in their source language.`,
    workspaceDeltaHint({ zh, ...delta }),
    zh ? "先读 state.json 和 conversations/index.md，并运行 md-audit.mjs --scan 获取全量轮次与截图地图，精读关键转折后更新文档。交付前运行 md-audit.mjs --check 核验引用、覆盖空白与段落长度。"
      : "Read state.json and conversations/index.md first, run md-audit.mjs --scan to map all turns and screenshots before deep-reading key pivots, preserve existing structure and valid citations, and run md-audit.mjs --check before delivery.",
    progressFocusHint(focus, zh),
    customProgressInstruction(instruction, isCustom, zh),
  ].filter(Boolean).join("\n\n");
}

export function buildWorkspacePagePrompt({
  projectTitle,
  folderRelativePath,
  kind,
  focus,
  existingFilename,
  hasProgressDoc = false,
  instruction,
  zh,
  ...delta
}: WorkspacePagePromptOptions) {
  const folder = JSON.stringify(folderRelativePath), title = JSON.stringify(projectTitle);
  const target = safeExistingPageTarget(existingFilename);
  const focusHint = focusPreferenceHint(focus, zh);
  const isCustom = focus === "custom";
  const sourceGuide = hasProgressDoc
    ? (zh
      ? "先读 state.json、conversations/index.md 与 conversations/*.md 原始对话。可参考已有 项目进展.md，但必须以原始对话为全量事实依据，不要仅对 MD 做二次压缩。"
      : "Read state.json, conversations/index.md, and conversations/*.md. You may reference existing 项目进展.md, but ground all details in the full conversations rather than compressing the summary.")
    : (zh
      ? "先读 state.json、conversations/index.md 与 conversations/*.md 原始对话，直接基于原对话制作网页（当前没有 项目进展.md，无需先生成 MD）。"
      : "Read state.json, conversations/index.md, and conversations/*.md and build the page directly from the conversations (no 项目进展.md exists yet; do not generate one first).");
  return [
    zh ? `使用 clearchat-interactive-page Skill，在 ClearChat 工作区的 ${folder} 为项目 ${title} ${target ? "修订" : "制作"}离线互动网页。`
      : `Use the clearchat-interactive-page skill to ${target ? "revise" : "create"} an offline interactive HTML page for ${title} under ${folder} in the ClearChat workspace.`,
    zh ? `从工作区根目录读取 ${workspaceSkillGuide("clearchat-interactive-page", zh)}。`
      : `From the workspace root, read ${workspaceSkillGuide("clearchat-interactive-page", zh)}.`,
    pageLanguageInstruction(zh),
    sourceGuide,
    workspaceDeltaHint({ zh, ...delta }),
    zh ? "按内容特点选择最有助于理解的排版、交互与可视化，保持留白清爽；仅在关键结论旁放轻量的 [1] 静默引用角标（data-alias=\"m0001\"）供按需溯源。"
      : "Choose the clearest layout, visuals, and interactive controls for the material; keep verification as quiet [1] superscript citations (data-alias=\"m0001\") on key claims.",
    target
      ? pageRevisionInstruction(target, zh)
      : zh ? "在项目目录下保存一个命名清晰的离线单文件 .html（与 项目进展.md 同级）。" : "Save one descriptively named single-file .html in the project directory (alongside 项目进展.md).",
    focusHint,
    !focusHint && !isCustom && kind && kind !== "auto" && kind !== "custom"
      ? zh ? `在材料支持的地方采用 ${kind} 的呈现方式。` : `Use the ${kind} format where it fits the source material.`
      : undefined,
    customPageInstruction(instruction, isCustom, zh),
  ].filter(Boolean).join("\n\n");
}

export function buildWorkspaceCombinedPrompt({
  projectTitle,
  folderRelativePath,
  kind,
  focus,
  progressFocus,
  existingFilename,
  instruction,
  zh,
  ...delta
}: WorkspaceCombinedPromptOptions) {
  const folder = JSON.stringify(folderRelativePath), title = JSON.stringify(projectTitle);
  const target = safeExistingPageTarget(existingFilename);
  const focusHint = focusPreferenceHint(focus, zh);
  const resolvedProgressFocus = progressFocus ?? mapPageFocusToProgressFocus(focus);
  const mdFocusHint = progressFocusHint(resolvedProgressFocus, zh);
  const isCustom = focus === "custom";
  const total = delta.totalMessagesCount;
  const longConversationHint = total === undefined || total >= 150
    ? (zh
      ? `${total === undefined ? "如果 state.json 的 totalMessagesCount 达到 150" : `当前共有 ${total} 条消息`}，先完整生成 项目进展.md 并通过 md-audit.mjs --check，再依据全量事实增量编译 HTML，不得压缩或省略对话后半段的有效内容。`
      : `${total === undefined ? "If totalMessagesCount in state.json is at least 150" : `This project contains ${total} messages`}, complete 项目进展.md and pass md-audit.mjs --check before incrementally rebuilding the HTML from the full source facts. Do not compress or omit substantive material from the latter half.`)
    : undefined;
  return [
    zh ? `在 ClearChat 工作区的 ${folder} 为项目 ${title} 依次完成两项产物。先通读 state.json、conversations/index.md 与相关 conversations/*.md 原始对话。`
      : `Complete two deliverables for ${title} under ${folder} in the ClearChat workspace. Read state.json, conversations/index.md, and the relevant conversations/*.md first.`,
    workspaceDeltaHint({ zh, ...delta }),
    longConversationHint,
    zh ? `1. 使用 clearchat-summarize Skill 生成或增量更新 项目进展.md（${isCustom ? "按用户定制要求自由编排结构" : "按对话类型选文档模式"}，写前跑 md-audit.mjs --scan、写后跑 --check），保留有效结构与原话引用。`
      : `1. Use the clearchat-summarize skill to create or update 项目进展.md (${isCustom ? "tailoring structure to the user's custom prompt" : "choosing the matching document profile"}; run md-audit.mjs --scan before writing and --check afterward) while preserving valid structure and citations.`,
    zh ? `2. 复用刚才读过的完整原对话，使用 clearchat-interactive-page Skill ${target ? `原地修订 ${target}` : "在项目目录下制作一份离线互动网页 .html（与 项目进展.md 同级）"}，以原对话为全量事实依据，仅在关键结论旁放轻量的 [1] 静默引用角标（data-alias="m0001"）。`
      : `2. Reusing those full conversations, use the clearchat-interactive-page skill to ${target ? `revise ${target} in place` : "create an offline interactive .html in the project directory (alongside 项目进展.md)"}, grounded in the full conversations with quiet [1] citations (data-alias="m0001").`,
    zh ? `从工作区根目录读取 ${workspaceSkillGuide("clearchat-summarize", zh)} 和 ${workspaceSkillGuide("clearchat-interactive-page", zh)}，总结文档正文使用简体中文。`
      : `From the workspace root, read ${workspaceSkillGuide("clearchat-summarize", zh)} and ${workspaceSkillGuide("clearchat-interactive-page", zh)}. Write the summary document in English.`,
    pageLanguageInstruction(zh),
    target && pageRevisionInstruction(target, zh),
    mdFocusHint,
    focusHint,
    !focusHint && !isCustom && kind && kind !== "auto" && kind !== "custom"
      ? zh ? `网页呈现偏向 ${kind}。` : `Use the ${kind} format for the page where appropriate.`
      : undefined,
    customPageInstruction(instruction, isCustom, zh),
  ].filter(Boolean).join("\n\n");
}
