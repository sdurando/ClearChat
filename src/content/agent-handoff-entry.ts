import { TASK_SOURCE_LIMIT, type VerifyCodeTaskReply } from "../shared/agent-task";
import { codeTaskPageMatches } from "../shared/gemini-codex-task";
import type { AtlasMessage } from "../shared/messages";
import type { CaptureAdapter } from "./capture-adapter";
import { extensionAlive } from "./extension-alive";

const control = "specleaf-agent-handoff";

export function verifyCodeTaskReply(
  adapter: CaptureAdapter,
  request: VerifyCodeTaskReply,
  streaming: () => boolean,
) {
  const conversation = adapter.detectConversation();
  if (request.type === "ATLAS_TASK_VERIFY_GEMINI" && adapter.platform !== "gemini") return false;
  if (!conversation || conversation.id !== request.conversationId ||
    !codeTaskPageMatches(conversation.url, request.sourceUrl) || streaming()) return false;
  const matches = adapter.parseMessages().filter(message => message.role === "assistant" &&
    (request.platformMessageId ? message.stableId === request.platformMessageId : message.index === request.position));
  return matches.length === 1 && matches[0].text === request.text;
}

export const verifyGeminiCodexReply = verifyCodeTaskReply;

export function watchAgentHandoff(adapter: CaptureAdapter, assistantElements: () => HTMLElement[], enabled: () => boolean, streaming: () => boolean) {
  const controls = new Map<HTMLElement, HTMLElement>();
  let timer: number | undefined;
  const clear = () => {
    window.clearTimeout(timer);
    timer = undefined;
    for (const element of controls.values()) element.remove();
    controls.clear();
  };
  const refresh = () => {
    timer = undefined;
    if (!enabled() || !extensionAlive() || !adapter.detectConversation()) { clear(); return; }
    if (streaming()) return;
    const elements = new Set(assistantElements());
    for (const [element, button] of controls) if (!elements.has(element) || !button.isConnected) {
      button.remove();
      controls.delete(element);
    }
    for (const element of elements) {
      if (controls.has(element) || !element.parentElement) continue;
      const row = document.createElement("div");
      row.className = control;
      const shadow = row.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = ":host{display:block;margin:4px 0 10px}button{font:500 12px/1.4 system-ui,sans-serif;color:inherit;background:transparent;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 22%,transparent);padding:4px 8px;border-radius:7px;cursor:pointer}button:hover{background:color-mix(in srgb,currentColor 8%,transparent)}button:focus-visible{outline:2px solid currentColor;outline-offset:2px}button:disabled{cursor:default;opacity:.7}";
      const button = document.createElement("button");
      const zh = (document.documentElement.lang || navigator.language).toLowerCase().startsWith("zh");
      const label = zh ? "交给 Coding Agent" : "Send to Coding Agent";
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", event => {
        if (!event.isTrusted || !enabled() || !extensionAlive()) return;
        event.stopPropagation();
        const hint = (message: string) => {
          button.textContent = message;
          window.setTimeout(() => { button.textContent = label; }, 2600);
        };
        if (streaming()) { hint(zh ? "回复完成后可交办" : "Wait for the reply to finish"); return; }
        const conversation = adapter.detectConversation();
        const matches = adapter.parseMessages().filter(message => message.role === "assistant" && message.element === element);
        const message = matches.length === 1 ? matches[0] : undefined;
        if (!conversation || !message?.text.trim()) { hint(zh ? "这条回复暂不可读取" : "This reply is unavailable"); return; }
        if (message.text.length > TASK_SOURCE_LIMIT) { hint(zh ? "这条回复超出任务长度上限" : "This reply is too long to hand off"); return; }
        button.disabled = true;
        void chrome.runtime.sendMessage({ type: "ATLAS_TASK_PREPARE", position: message.index, source: {
          conversationId: conversation.id, title: conversation.title, text: message.text, platformMessageId: message.stableId,
        } } satisfies AtlasMessage).then(result => {
          if (!result?.ok) hint(zh ? "对话已变化，请重试" : "Chat changed. Try again");
          else if (!result.opened) hint(zh ? "请打开 ClearChat 侧栏" : "Open the ClearChat sidebar");
        }).catch(() => hint(zh ? "请刷新页面后重试" : "Refresh the page and try again")).finally(() => { button.disabled = false; });
      });
      shadow.append(style, button);
      element.after(row);
      controls.set(element, row);
    }
  };
  return { schedule() { if (timer === undefined) timer = window.setTimeout(refresh, 350); }, clear };
}
