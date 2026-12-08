import { chatGPTConversationId } from "./native-discussion";
import { webConversation } from "./web-capture";

export const AUTO_SYNC_KEY = "atlas-conversation-auto-sync";
export const AUTO_SYNC_SCOPE_KEY = "atlas-conversation-auto-sync-scope";
export const SYNC_ACTIVITY_KEY = "atlas-conversation-sync-activity";

export type AutoSyncScope = "linked" | "all";

export interface SyncActivity {
  id: string;
  platform: string;
  title: string;
  url: string;
  change: "imported" | "updated";
  status: "pending" | "synced";
  at: number;
  messageCount?: number;
  addedCount?: number;
  changedCount?: number;
}

/** Match conversation routes, not the platform homepage or an open composer. */
export function syncConversationAt(url?: string) {
  if (!url) return undefined;
  try {
    const address = new URL(url);
    if (address.origin === "https://chatgpt.com") {
      const id = chatGPTConversationId(address.pathname);
      return id ? { id: decodeURIComponent(id), platform: "chatgpt", url: `${address.origin}${address.pathname}` } : undefined;
    }
    const thread = webConversation(url);
    return thread ? { id: thread.id, platform: thread.site.id, url: thread.url } : undefined;
  } catch { return undefined; }
}
