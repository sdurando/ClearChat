import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AUTO_SYNC_KEY, SYNC_ACTIVITY_KEY } from "../shared/conversation-sync";
import type { ConversationCapture } from "../shared/types";
import { getDatabase } from "../storage/db";
import { getMessagesForConversation, saveConversationCapture } from "../storage/messages";
import { createConversationSync } from "./conversation-sync";

const url = "https://claude.ai/chat/thread";
const sender = { tab: { id: 3, url }, url, frameId: 0 } as chrome.runtime.MessageSender;
const capture = (contents: string[], at: number): ConversationCapture => ({
  capturedAt: at,
  conversation: { id: "claude:thread", platform: "claude", source: "claude_dom", title: "Project thread", url, updatedAt: at, messageCount: contents.length },
  messages: contents.map((content, messageIndex) => ({
    id: `msg-${messageIndex}`, conversationId: "claude:thread", platformMessageId: `native-${messageIndex}`,
    messageIndex, role: messageIndex % 2 ? "assistant" : "user", content, preview: content, contentHash: content, createdAt: at, updatedAt: at,
  })),
});

beforeEach(async () => {
  const db = await getDatabase();
  for (const store of ["messages", "conversations", "sourceVersions"] as const) await db.clear(store);
});
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const settings: Record<string, unknown> = {};
  const sendMessage = vi.fn(async () => ({ ok: true }));
  const get = vi.fn(async () => ({ id: 3, url }));
  vi.stubGlobal("chrome", {
    tabs: { get, sendMessage, query: async () => [{ id: 2, url }, { id: 3, url, active: true }, { id: 4, url: "https://claude.ai/new" }] },
    storage: { local: { get: async (key: string) => ({ [key]: settings[key] }), set: async (changes: object) => Object.assign(settings, changes) } },
  });
  const nativeSnapshot = vi.fn(async () => { throw Error("Native data unavailable"); });
  const save = vi.fn(async (batch: ConversationCapture, replace?: boolean) => ({
    ok: true,
    summary: { conversationId: batch.conversation.id, title: batch.conversation.title, savedAt: batch.capturedAt, ...await saveConversationCapture(batch, { replace }) },
  }));
  return { settings, sendMessage, get, nativeSnapshot, save, sync: createConversationSync({ accepts: async () => true, nativeSnapshot, save }) };
}

it("detects a new conversation without saving it, then detects and auto-saves new turns on the imported conversation", async () => {
  const { settings, save, sync } = setup();
  const original = capture(["Original question", "Original answer"], 1);
  await sync.observe(original, sender, false);
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ change: "imported", status: "pending" }]);
  expect(save).not.toHaveBeenCalled();
  expect(await getMessagesForConversation(original.conversation.id, { cache: false })).toHaveLength(0);
  await sync.observe(original, sender, true);
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ change: "imported", status: "synced" }]);
  await sync.observe(capture(["Original question", "Original answer"], 2), sender, false);
  expect(save).toHaveBeenCalledOnce();

  const updated = capture(["Original question", "Original answer", "A follow-up", "A completed reply"], 3);
  await sync.observe(updated, sender, false);
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ change: "updated", status: "pending" }]);
  expect(await getMessagesForConversation(original.conversation.id, { cache: false })).toHaveLength(2);
  settings[AUTO_SYNC_KEY] = true;
  await sync.observe(updated, sender, false);
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ change: "updated", status: "synced" }]);
  expect(await getMessagesForConversation(original.conversation.id, { cache: false })).toHaveLength(4);
});

it("checks only one tab per conversation and drops a snapshot if the tab switched threads", async () => {
  const { settings, get, sendMessage, save, sync } = setup();
  expect(await sync.check()).toEqual({ ok: true, open: 1, connected: 1 });
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(3, { type: "ATLAS_CHECK_SYNC", conversationId: "claude:thread" });
  get.mockResolvedValue({ id: 3, url: "https://claude.ai/chat/another" });
  expect(await sync.observe(capture(["Question from the old thread"], 1), sender, true)).toMatchObject({ ok: false });
  expect(settings[SYNC_ACTIVITY_KEY]).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});

it("records message deltas, prunes closed pending tabs, marks external saves synced, and respects linked auto-sync scope", async () => {
  const settings: Record<string, unknown> = {
    [SYNC_ACTIVITY_KEY]: [
      { id: "closed:tab", platform: "claude", title: "Closed tab", url: "https://claude.ai/chat/closed", change: "imported", status: "pending", at: 1 },
    ],
  };
  const sendMessage = vi.fn(async () => ({ ok: true }));
  const get = vi.fn(async () => ({ id: 3, url }));
  vi.stubGlobal("chrome", {
    tabs: { get, sendMessage, query: async () => [{ id: 3, url, active: true }] },
    storage: { local: { get: async (key: string) => ({ [key]: settings[key] }), set: async (changes: object) => Object.assign(settings, changes) } },
  });
  const nativeSnapshot = vi.fn(async () => { throw Error("Native data unavailable"); });
  const save = vi.fn(async (batch: ConversationCapture, replace?: boolean) => ({
    ok: true,
    summary: { conversationId: batch.conversation.id, title: batch.conversation.title, savedAt: batch.capturedAt, ...await saveConversationCapture(batch, { replace }) },
  }));
  const isLinked = vi.fn(async () => false);
  const sync = createConversationSync({ accepts: async () => true, nativeSnapshot, save, isLinked });

  await sync.check();
  expect(settings[SYNC_ACTIVITY_KEY]).toEqual([]);

  const initial = capture(["Q1", "A1"], 10);
  settings[AUTO_SYNC_KEY] = true;
  await sync.observe(initial, sender, false);
  expect(save).not.toHaveBeenCalled();
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ id: "claude:thread", change: "imported", status: "pending", messageCount: 2, addedCount: 2 }]);

  await sync.markSynced(initial, { change: "imported", messageCount: 2, addedCount: 2, changedCount: 0 });
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ id: "claude:thread", status: "synced", messageCount: 2 }]);

  await saveConversationCapture(initial);
  isLinked.mockResolvedValue(true);
  const next = capture(["Q1", "A1", "Q2", "A2"], 20);
  await sync.observe(next, sender, false);
  expect(save).toHaveBeenCalledOnce();
  expect(settings[SYNC_ACTIVITY_KEY]).toMatchObject([{ id: "claude:thread", change: "updated", status: "synced", messageCount: 4, addedCount: 2 }]);
});
