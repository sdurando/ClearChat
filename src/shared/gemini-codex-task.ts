import { webConversation } from "./web-capture";
import { chatGPTConversationId } from "./native-discussion";

export const CODE_TASK_TYPE = "specleaf.code-task.v1";
export const LEGACY_CODE_TASK_TYPE = "specleaf.codex-task.v1";
export type CodeTaskProtocol = typeof CODE_TASK_TYPE | typeof LEGACY_CODE_TASK_TYPE;
const TITLE_LIMIT = 120;
const INSTRUCTION_LIMIT = 20_000;
const CRITERION_LIMIT = 1_000;
const ACCEPTANCE_COUNT = 8;

export interface CodeTask {
  title: string;
  instruction: string;
  acceptanceCriteria: string[];
}

export type GeminiCodexTask = CodeTask;

function taskPrompt(zh: boolean, type: CodeTaskProtocol) {
  const agent = type === LEGACY_CODE_TASK_TYPE ? "Codex" : zh ? "Coding Agent" : "coding agent";
  const template = [
    "```json",
    JSON.stringify({
      type,
      title: zh ? "任务短标题" : "Short task title",
      instruction: zh ? `请写明要 ${agent} 实现什么、修改范围、已有约束及哪些内容应保留。`
        : `State the work ${type === LEGACY_CODE_TASK_TYPE ? agent : `the ${agent}`} should do, the scope, the constraints, and what to preserve.`,
      acceptanceCriteria: [zh ? "可以实际检查的验收条件" : "A verifiable acceptance criterion"],
    }, null, 2),
    "```",
  ].join("\n");
  return [
    zh
      ? `请把当前对话中已经明确的需求整理为一项交给本地 ${agent} 的开发任务。遇到关键缺失或需要我决定的内容，请先提问。`
      : `Turn the requirements agreed in this conversation into one implementation task for ${type === LEGACY_CODE_TASK_TYPE ? "local" : "a local"} ${agent}. Ask me first if any material decision or requirement is missing.`,
    zh
      ? "等任务明确后，只输出一段 JSON 代码块，沿用下面的字段，列出 1–8 条可验证的验收条件。"
      : "Once ready, reply with one fenced JSON block using the fields below and 1–8 verifiable acceptance criteria.",
    template,
  ].join("\n\n");
}

export const codeTaskPrompt = (zh: boolean) => taskPrompt(zh, CODE_TASK_TYPE);
export const geminiCodexTaskPrompt = (zh: boolean) => taskPrompt(zh, LEGACY_CODE_TASK_TYPE);

function boundedText(value: unknown, limit: number) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= limit
    ? value.trim() : undefined;
}

/** Read exactly one structured proposal. Code blocks in captured messages may lose their language label. */
export function parseCodeTaskProposal(reply: string): { protocol: CodeTaskProtocol; task: CodeTask } | undefined {
  const containsProtocol = (text: string) => text.includes(CODE_TASK_TYPE) || text.includes(LEGACY_CODE_TASK_TYPE);
  const blocks: string[] = [];
  let fence: string | undefined;
  let lines: string[] = [];
  for (const line of reply.split(/\r?\n/u)) {
    if (!fence) {
      fence = /^ {0,3}(`{3,}|~{3,})[\w-]*\s*$/u.exec(line)?.[1];
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/u.exec(line)?.[1];
    if (close?.[0] === fence[0] && close.length >= fence.length) {
      const body = lines.join("\n");
      if (containsProtocol(body)) blocks.push(body);
      fence = undefined;
      lines = [];
    } else lines.push(line);
  }
  if (blocks.length !== 1 || containsProtocol(lines.join("\n"))) return;
  try {
    const value = JSON.parse(blocks[0]);
    if (!value || value.type !== CODE_TASK_TYPE && value.type !== LEGACY_CODE_TASK_TYPE || Object.keys(value).length !== 4) return;
    const title = boundedText(value.title, TITLE_LIMIT);
    const instruction = boundedText(value.instruction, INSTRUCTION_LIMIT);
    const criteria: unknown = value.acceptanceCriteria;
    if (!title || !instruction || !Array.isArray(criteria) || !criteria.length || criteria.length > ACCEPTANCE_COUNT) return;
    const acceptanceCriteria = criteria.map(item => boundedText(item, CRITERION_LIMIT));
    if (acceptanceCriteria.every(item => item !== undefined)) return { protocol: value.type, task: { title, instruction, acceptanceCriteria } };
  } catch { return; }
}

export const parseCodeTask = (reply: string) => parseCodeTaskProposal(reply)?.task;
export const parseGeminiCodexTask = parseCodeTask;

export function codeTaskPageMatches(url: string | undefined, sourceUrl: string): boolean {
  if (typeof url !== "string") return false;
  const source = webConversation(sourceUrl);
  if (source) return webConversation(url)?.url === source.url;
  try {
    const first = new URL(sourceUrl), second = new URL(url);
    const id = chatGPTConversationId(first.pathname);
    return first.origin === "https://chatgpt.com" && second.origin === first.origin && Boolean(id) && chatGPTConversationId(second.pathname) === id;
  } catch { return false; }
}

export function geminiTaskPageMatches(url: string | undefined, sourceUrl: string): boolean {
  const source = webConversation(sourceUrl);
  return source?.site.id === "gemini" && typeof url === "string" && webConversation(url)?.url === source.url;
}
