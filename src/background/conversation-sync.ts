import { AUTO_SYNC_KEY, AUTO_SYNC_SCOPE_KEY, SYNC_ACTIVITY_KEY, syncConversationAt, type AutoSyncScope, type SyncActivity } from "../shared/conversation-sync";
import type { AtlasMessage, CaptureCommandResponse } from "../shared/messages";
import type { ConversationCapture } from "../shared/types";
import { getConversation } from "../storage/conversations";
import { saveConversationCapture } from "../storage/messages";

interface SyncCounts {
  messageCount?: number;
  addedCount?: number;
  changedCount?: number;
}

export function createConversationSync({ accepts, nativeSnapshot, save, isLinked }: {
  accepts: (capture: ConversationCapture, url?: string) => Promise<boolean>;
  nativeSnapshot: (tabId: number, conversationId: string) => Promise<ConversationCapture>;
  save: (capture: ConversationCapture, replace?: boolean) => Promise<CaptureCommandResponse>;
  isLinked?: (conversationId: string) => Promise<boolean>;
}) {
  const inFlight = new Map<string, Promise<CaptureCommandResponse>>();
  let activityWrite: Promise<void> = Promise.resolve();
  const autoEnabled = async () => (await chrome.storage.local.get(AUTO_SYNC_KEY))[AUTO_SYNC_KEY] === true;
  const autoScope = async (): Promise<AutoSyncScope> => {
    const raw = (await chrome.storage.local.get(AUTO_SYNC_SCOPE_KEY))[AUTO_SYNC_SCOPE_KEY];
    if (raw === "all" || raw === "linked") return raw;
    return isLinked ? "linked" : "all";
  };

  function mutateActivity(updater: (items: SyncActivity[]) => SyncActivity[] | undefined) {
    const write = activityWrite.catch(() => undefined).then(async () => {
      const stored = (await chrome.storage.local.get(SYNC_ACTIVITY_KEY))[SYNC_ACTIVITY_KEY];
      const items: SyncActivity[] = Array.isArray(stored) ? stored : [];
      const next = updater(items);
      if (next) await chrome.storage.local.set({ [SYNC_ACTIVITY_KEY]: next });
    });
    activityWrite = write;
    return write;
  }

  function record(capture: ConversationCapture, change: "imported" | "updated" | "unchanged", status: SyncActivity["status"], counts?: SyncCounts) {
    const { id, title, platform, url } = capture.conversation;
    return mutateActivity(items => {
      const previous = items.find(item => item.id === id);
      const kind = previous?.status === "pending" && (previous.change === "imported" || change === "unchanged") ? previous.change : change;
      if (kind === "unchanged") return undefined;
      const next: SyncActivity = {
        id, title, platform, url, change: kind, status, at: Date.now(),
        ...(counts?.messageCount !== undefined ? { messageCount: counts.messageCount } : previous?.messageCount !== undefined ? { messageCount: previous.messageCount } : {}),
        ...(counts?.addedCount !== undefined ? { addedCount: counts.addedCount } : previous?.addedCount !== undefined ? { addedCount: previous.addedCount } : {}),
        ...(counts?.changedCount !== undefined ? { changedCount: counts.changedCount } : previous?.changedCount !== undefined ? { changedCount: previous.changedCount } : {}),
      };
      const rest = items.filter(item => item.id !== id);
      const pending = rest.filter(item => item.status === "pending");
      const recent = rest.filter(item => item.status === "synced").slice(0, status === "synced" ? 7 : 8);
      return [next, ...pending, ...recent];
    });
  }

  function clearPending(conversationId: string) {
    return mutateActivity(items => {
      if (!items.some(item => item.id === conversationId && item.status === "pending")) return undefined;
      return items.filter(item => !(item.id === conversationId && item.status === "pending"));
    });
  }

  function pruneClosedPending(openIds: ReadonlySet<string>) {
    return mutateActivity(items => {
      const filtered = items.filter(item => item.status !== "pending" || openIds.has(item.id));
      return filtered.length === items.length ? undefined : filtered;
    });
  }

  function markSynced(capture: ConversationCapture, counts: SyncCounts & { change: "imported" | "updated" | "unchanged" }) {
    const { id, title, platform, url } = capture.conversation;
    return mutateActivity(items => {
      const previous = items.find(item => item.id === id);
      if (!previous || previous.status !== "pending") return undefined;
      const kind = counts.change === "unchanged" ? previous.change : counts.change;
      const next: SyncActivity = {
        id, title: title || previous.title, platform: platform || previous.platform, url: url || previous.url,
        change: kind, status: "synced", at: Date.now(),
        messageCount: counts.messageCount ?? previous.messageCount,
        addedCount: counts.addedCount ?? previous.addedCount,
        changedCount: counts.changedCount ?? previous.changedCount,
      };
      const rest = items.filter(item => item.id !== id);
      const pending = rest.filter(item => item.status === "pending");
      const recent = rest.filter(item => item.status === "synced").slice(0, 7);
      return [next, ...pending, ...recent];
    });
  }

  async function inspect(capture: ConversationCapture, tabId: number, address: string, manual: boolean) {
    const { id, platform } = capture.conversation;
    const visible = await saveConversationCapture(capture, { replace: false, preview: true, compareVisible: true });
    if (visible.change === "unchanged" && !manual) {
      await clearPending(id);
      return { ok: true };
    }
    let candidate = capture;
    let comparison = visible;
    let replace = false;
    const currentTabMatches = async () => syncConversationAt((await chrome.tabs.get(tabId).catch(() => undefined))?.url)?.url === address;
    try {
      const existing = await getConversation(id);
      if (platform === "chatgpt" || existing || manual) {
        try {
          const snapshot = await nativeSnapshot(tabId, id);
          if (snapshot.conversation.id !== id || snapshot.conversation.platform !== platform) throw Error("The conversation changed before syncing.");
          candidate = snapshot;
          replace = platform !== "chatgpt" && snapshot.conversation.historyCoverage === "complete";
          comparison = await saveConversationCapture(candidate, { replace, preview: true });
        } catch (error) {
          if (platform === "chatgpt" || existing?.sourceAccount || error instanceof Error && /仍在回复|still replying|changed before syncing/iu.test(error.message)) throw error;
          candidate = capture;
          replace = false;
          comparison = await saveConversationCapture(capture, { replace, preview: true });
        }
      }
      if (!await currentTabMatches()) throw Error("The conversation changed before syncing.");
      candidate = { ...candidate, conversation: { ...candidate.conversation, url: address } };
      if (comparison.change === "unchanged") {
        if (manual) await record(candidate, "unchanged", "synced", comparison);
        else await clearPending(id);
        return { ok: true, summary: { conversationId: id, title: candidate.conversation.title, savedAt: candidate.capturedAt, ...comparison } };
      }
      await record(candidate, comparison.change, "pending", comparison);
      if (!manual) {
        if (!await autoEnabled()) return { ok: true };
        if (isLinked && await autoScope() === "linked" && !await isLinked(id)) return { ok: true };
      }
      if (!await currentTabMatches()) throw Error("The conversation changed before syncing.");
      const result = await save(candidate, replace);
      if (result.ok) {
        await record(candidate, result.summary?.change ?? comparison.change, "synced", {
          messageCount: result.summary?.messageCount ?? comparison.messageCount,
          addedCount: comparison.addedCount,
          changedCount: comparison.changedCount,
        });
      }
      return result;
    } catch (error) {
      // Keep a detectable update available for a manual retry when the native read fails.
      if (await currentTabMatches() && visible.change !== "unchanged") {
        await record(capture, visible.change, "pending", visible);
      }
      return { ok: !manual, error: error instanceof Error ? error.message : "Conversation sync failed." };
    }
  }

  async function observe(capture: ConversationCapture, sender: chrome.runtime.MessageSender, manual: boolean) {
    const tabId = sender.tab?.id;
    const expected = syncConversationAt(sender.url ?? sender.tab?.url);
    const incoming = syncConversationAt(capture.conversation.url);
    const { id, platform } = capture.conversation;
    if (tabId === undefined || sender.frameId && sender.frameId !== 0 || !expected || expected.id !== id || expected.platform !== platform || incoming?.url !== expected.url || capture.messages.some(message => message.conversationId !== id)) {
      return { ok: false, error: "The page no longer matches this conversation." };
    }
    if (platform !== "chatgpt" && !await accepts(capture, sender.url ?? sender.tab?.url)) return { ok: false, error: "Website access is unavailable." };
    const task = (inFlight.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const current = syncConversationAt((await chrome.tabs.get(tabId)).url);
      return current?.url === expected.url ? inspect(capture, tabId, expected.url, manual) : { ok: false, error: "The page no longer matches this conversation." };
    });
    inFlight.set(id, task);
    try { return await task; } finally { if (inFlight.get(id) === task) inFlight.delete(id); }
  }

  async function openTargets() {
    const targets = new Map<string, number>();
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      const thread = syncConversationAt(tab.url);
      if (thread && tab.id !== undefined && (!targets.has(thread.id) || tab.active)) targets.set(thread.id, tab.id);
    }
    return targets;
  }

  return {
    observe,
    markSynced,
    async check() {
      const targets = await openTargets();
      await pruneClosedPending(new Set(targets.keys()));
      const entries = [...targets];
      let connected = 0;
      for (let offset = 0; offset < entries.length; offset += 4) {
        const results = await Promise.allSettled(entries.slice(offset, offset + 4).map(([conversationId, tab]) => chrome.tabs.sendMessage(tab, { type: "ATLAS_CHECK_SYNC", conversationId } satisfies AtlasMessage)));
        connected += results.filter(result => result.status === "fulfilled" && result.value).length;
      }
      return { ok: true, connected, open: targets.size };
    },
    async sync(conversationId: string): Promise<CaptureCommandResponse> {
      const tab = (await openTargets()).get(conversationId);
      if (tab === undefined) return { ok: false, code: "needs_tab", error: "Open the original conversation before syncing." };
      try {
        const response = await chrome.tabs.sendMessage(tab, { type: "ATLAS_CAPTURE_NOW", conversationId } satisfies AtlasMessage) as CaptureCommandResponse | undefined;
        return response?.ok && response.summary?.conversationId === conversationId ? response : { ok: false, error: response?.error ?? "The conversation could not be saved." };
      } catch { return { ok: false, code: "needs_tab", error: "Refresh the original tab and try again." }; }
    },
  };
}
