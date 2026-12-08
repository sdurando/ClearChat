import { enabledWebCapturePlatforms, webCaptureSite, WEB_CAPTURE_KEY } from "../shared/web-capture";
import { geminiTaskPageMatches } from "../shared/gemini-codex-task";
import type { AtlasMessage, CaptureCommandResponse } from "../shared/messages";
import { buildConversationCapture } from "./capture-builder";
import { WebChatAdapter } from "./web-chat-adapter";
import { PageCapture } from "./page-capture";
import {locateDiscussion} from "./locate-discussion";
import {clearProjectComposer,fillProjectComposer} from "./project-handoff";
import {webChatEntry} from "./web-chat-entry";
import {readWebChatHistory} from "./web-chat-history";
import { pageTheme, watchPageTheme } from "./page-theme";
import { watchComposerFiles } from "./project-files";

const site = webCaptureSite(location.href);
if (site) {
  const host = window as Window & { __chatAtlasWebCaptureDispose?: () => void };
  try { host.__chatAtlasWebCaptureDispose?.(); } catch { /* A previous extension context may already be invalid. */ }
  const adapter = new WebChatAdapter(site.id);
  const entry=webChatEntry(site.id);
  const capture = new PageCapture(async () => {
    if (adapter.isStreaming()) return null;
    const address = location.href, batch = await buildConversationCapture(adapter);
    return location.href === address && !adapter.isStreaming() ? batch : null;
  }, async (batch, manual) => {
    return await chrome.runtime.sendMessage({ type: "ATLAS_SYNC_OBSERVATION", capture: batch, manual } satisfies AtlasMessage) as CaptureCommandResponse;
  });
  let enabled = false, disposed = false, address = location.href, settingsRevision = 0, wasStreaming = false;
  const projectFiles = watchComposerFiles(() => adapter.detectConversation()?.id ?? "", () => adapter.composer(), () => enabled && !disposed);
  capture.pause();
  let entryFrame: number | undefined;
  const scheduleEntry = () => {
    if (!enabled || entryFrame !== undefined) return;
    entryFrame = requestAnimationFrame(() => {
      entryFrame = undefined;
      if (enabled) entry.ensure();
    });
  };
  const checkStreamingTransition = () => {
    const streaming = adapter.isStreaming();
    if (wasStreaming && !streaming) {
      wasStreaming = false;
      capture.schedule(900);
      return true;
    }
    wasStreaming = streaming;
    return false;
  };
  const schedule = () => { if (enabled) { if (!checkStreamingTransition()) capture.schedule(); scheduleEntry(); } };
  const observer = new MutationObserver(schedule);
  const apply = (value: unknown) => {
    if (disposed) return;
    enabled = enabledWebCapturePlatforms(value).includes(site.id);
    observer.disconnect();
    if (enabled) { capture.resume(); observer.observe(document.documentElement, {childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:["data-is-streaming","aria-busy","hidden","aria-hidden"]}); capture.schedule(250); }
    else {capture.pause();entry.remove();}
    if(enabled){entry.ensure();}
  };
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local" && changes[WEB_CAPTURE_KEY]) { settingsRevision++; apply(changes[WEB_CAPTURE_KEY].newValue); } };
  const message = (value: AtlasMessage, _sender: chrome.runtime.MessageSender, reply: (response: unknown) => void) => {
    if(value.type==="ATLAS_PROJECT_FILE_RECEIVE"){reply(projectFiles.receive(value));return false;}
    if(value.type==="ATLAS_PROJECT_FILE_DRAG_READY"){reply(projectFiles.arm(value));return false;}
    if(value.type==="ATLAS_PAGE_THEME"){reply({theme:pageTheme()});return false;}
    if(value.type==="ATLAS_PING"){reply({ready:enabled,conversation:adapter.detectConversation()});return false;}
    if(value.type==="ATLAS_WEB_HISTORY_PAGE"){reply(enabled?readWebChatHistory():{entries:[],scope:"loaded"});return false;}
    if(value.type==="ATLAS_FILL_COMPOSER"){
      if(!enabled){reply({ok:false,reason:"unavailable"});return false;}
      if(value.geminiSourceUrl !== undefined && !geminiTaskPageMatches(location.href,value.geminiSourceUrl)){
        reply({ok:false,reason:"changed"});return false;
      }
      void (value.undo?clearProjectComposer(value.text,value.conversationId,location.href,()=>adapter.composer()):fillProjectComposer(value.text,value.conversationId,location.href,()=>adapter.composer())).then(reply).catch(()=>reply({ok:false,reason:"failed"}));return true;
    }
    if(value.type==="ATLAS_LOCATE_MESSAGE"){
      if(!enabled){reply({ok:false});return false;}
      void locateDiscussion(adapter,value.conversationId,value.identity).then(ok=>reply({ok})).catch(()=>reply({ok:false}));return true;
    }
    if (value.type === "ATLAS_WEB_PAGE_INSPECT") { reply(enabled ? adapter.inspect() : {state:"disabled",messageCount:0}); return false; }
    if (value.type !== "ATLAS_CAPTURE_NOW" && value.type !== "ATLAS_CHECK_SYNC") return false;
    if (value.type === "ATLAS_CAPTURE_NOW" && value.pageUrl !== undefined && value.pageUrl !== location.href) {
      reply({ ok: false, error: "The chat changed." }); return false;
    }
    if (value.conversationId && value.conversationId !== adapter.detectConversation()?.id) { reply({ok:false,error:"Conversation changed. Refresh the open conversations list."}); return false; }
    if (value.type === "ATLAS_CAPTURE_NOW" && value.fullHistory) {
      void (async (): Promise<CaptureCommandResponse> => {
        if (!enabled) return { ok: false, error: "Page capture is disabled" };
        if (adapter.isStreaming()) return { ok: false, error: "AI 仍在回复，结束后重试。" };
        const startAddress = location.href;
        const before = await buildConversationCapture(adapter);
        let latestResponse: CaptureCommandResponse | undefined;
        await adapter.loadFullHistory({
          onStep: async () => {
            if (location.href !== startAddress || adapter.isStreaming()) return;
            const stepBatch = await buildConversationCapture(adapter);
            if (stepBatch?.messages.length) {
              latestResponse = await chrome.runtime.sendMessage({ type: "ATLAS_CAPTURE_BATCH", capture: stepBatch } satisfies AtlasMessage) as CaptureCommandResponse;
            }
          },
        });
        if (location.href !== startAddress) return { ok: false, error: "The chat changed." };
        if (adapter.isStreaming()) return { ok: false, error: "AI 仍在回复，结束后重试。" };
        const after = await buildConversationCapture(adapter);
        if (after?.messages.length) {
          latestResponse = await chrome.runtime.sendMessage({ type: "ATLAS_CAPTURE_BATCH", capture: after } satisfies AtlasMessage) as CaptureCommandResponse;
        }
        if (before?.messages.length && (!after || before.messages.at(-1)?.contentHash !== after.messages.at(-1)?.contentHash)) {
          latestResponse = await chrome.runtime.sendMessage({ type: "ATLAS_CAPTURE_BATCH", capture: before } satisfies AtlasMessage) as CaptureCommandResponse;
        }
        return latestResponse ?? { ok: false, error: "No completed conversation messages are available" };
      })().then(reply).catch(error => reply({ ok: false, error: String(error) }));
      return true;
    }
    void capture.capture(true, value.type === "ATLAS_CAPTURE_NOW").then(reply).catch(error => reply({ok:false,error:String(error)})); return true;
  };
  const navigation = setInterval(() => {
    if (location.href !== address) { address = location.href; wasStreaming = false; projectFiles.pageChanged(); schedule(); return; }
    if (enabled) checkStreamingTransition();
  }, 1000);
  const hidden = () => capture.pause(), restored = () => { if (enabled) { capture.resume(); schedule(); } };
  window.addEventListener("pagehide", hidden); window.addEventListener("pageshow", restored);
  window.addEventListener("resize", scheduleEntry);
  window.addEventListener("focus", scheduleEntry);
  document.addEventListener("transitionend", scheduleEntry);
  chrome.storage.onChanged.addListener(changed); chrome.runtime.onMessage.addListener(message);
  // The side panel matches the site's light or dark theme as it changes.
  const unwatchTheme = watchPageTheme(theme => {
    scheduleEntry();
    void chrome.runtime.sendMessage({ type: "ATLAS_PAGE_THEME_CHANGED", theme } satisfies AtlasMessage).catch(() => undefined);
  });
  void chrome.storage.local.get(WEB_CAPTURE_KEY).then(value => { if(settingsRevision===0)apply(value[WEB_CAPTURE_KEY]); }).catch(() => {if(settingsRevision===0)capture.pause();});
  host.__chatAtlasWebCaptureDispose = () => {
    projectFiles.dispose();
    disposed = true; enabled = false; observer.disconnect(); unwatchTheme(); capture.pause();entry.remove(); clearInterval(navigation);
    chrome.storage.onChanged.removeListener(changed); chrome.runtime.onMessage.removeListener(message);
    window.removeEventListener("pagehide", hidden); window.removeEventListener("pageshow", restored);
    window.removeEventListener("resize", scheduleEntry);
    window.removeEventListener("focus", scheduleEntry);
    document.removeEventListener("transitionend", scheduleEntry);
    if (entryFrame !== undefined) cancelAnimationFrame(entryFrame);
  };
}
