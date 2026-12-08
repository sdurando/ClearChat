import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { getDatabase } from "./db";
import {
  clearPendingPlaceholders,
  clearTemporaryCache,
  formatStorageBytes,
  inspectLocalStorageOverview,
  resetAllLocalExtensionData,
} from "./local-storage-maintenance";

beforeEach(async () => {
  await resetAllLocalExtensionData();
});

describe("local-storage-maintenance", () => {
  it("clears disposable search/import/legacy caches while preserving conversations, messages, and projects", async () => {
    const db = await getDatabase();
    await db.put("conversations", {
      id: "conv-ready",
      platform: "chatgpt",
      title: "已同步对话",
      url: "",
      updatedAt: 100,
      messageCount: 2,
      importState: "complete",
      hydrationState: "hydrated",
    });
    await db.put("messages", {
      id: "msg-1",
      conversationId: "conv-ready",
      role: "user",
      content: "测试正文",
      preview: "测试正文",
      contentHash: "hash-1",
      createdAt: 100,
      updatedAt: 100,
      messageIndex: 0,
    });
    await db.put("messageSearchDocuments", {
      id: "doc-1",
      generation: "g1",
      messageId: "msg-1",
      messageKey: "\"msg-1\"",
      conversationId: "conv-ready",
      platform: "chatgpt",
      title: "已同步对话",
      body: "测试正文",
      terms: ["测试"],
      timestamp: 100,
      chunk: 0,
      sourceStart: 0,
      sourceEnd: 4,
      sourcePart: "content",
      partIndex: -1,
    });
    await db.put("diagnostics", {
      id: "lastImportDiagnostics",
      sessionId: "sess-1",
      stage: "completed",
      discovered: 1,
      persisted: 1,
      hydrated: 1,
      failed: 0,
      retried: 0,
      duration: 10,
      finalState: "completed",
      events: [],
      updatedAt: 100,
    });

    const before = await inspectLocalStorageOverview();
    expect(before.syncedConversations).toBe(1);
    expect(before.cacheEntries).toBe(2);

    const result = await clearTemporaryCache();
    expect(result.clearedEntries).toBe(2);

    const after = await inspectLocalStorageOverview();
    expect(after.cacheEntries).toBe(0);
    expect(after.syncedConversations).toBe(1);
    expect(await db.get("messages", "msg-1")).toBeTruthy();
  });

  it("removes only un-synced unlinked placeholder conversations and keeps synced or project-linked ones", async () => {
    const db = await getDatabase();
    await db.put("conversations", {
      id: "ready-1",
      platform: "chatgpt",
      title: "已同步正文",
      url: "",
      updatedAt: 100,
      messageCount: 3,
      importState: "complete",
      hydrationState: "hydrated",
    });
    await db.put("conversations", {
      id: "pending-unlinked",
      platform: "chatgpt",
      title: "排队标题占位",
      url: "",
      updatedAt: 90,
      messageCount: null,
      importState: "discovered",
      hydrationState: "queued",
    });
    await db.put("conversations", {
      id: "pending-linked",
      platform: "chatgpt",
      title: "已关联项目的待同步对话",
      url: "",
      updatedAt: 80,
      messageCount: null,
      importState: "discovered",
      hydrationState: "queued",
    });
    await db.put("focusSessions", {
      id: "proj-1",
      mode: "work",
      title: "硬件AI项目",
      goal: "",
      sourceConversationIds: ["pending-linked"],
      sections: [],
      evidence: [],
      completedSectionIds: [],
      notes: "",
      activeSectionId: "",
      createdAt: 1,
      updatedAt: 2,
    });

    const before = await inspectLocalStorageOverview();
    expect(before.conversations).toBe(3);
    expect(before.syncedConversations).toBe(1);
    expect(before.pendingPlaceholders).toBe(1);

    const cleaned = await clearPendingPlaceholders();
    expect(cleaned.removedCount).toBe(1);

    expect(await db.get("conversations", "pending-unlinked")).toBeUndefined();
    expect(await db.get("conversations", "ready-1")).toBeTruthy();
    expect(await db.get("conversations", "pending-linked")).toBeTruthy();
  });

  it("formats storage byte sizes cleanly", () => {
    expect(formatStorageBytes(undefined)).toBe("");
    expect(formatStorageBytes(512)).toBe("512 B");
    expect(formatStorageBytes(1536)).toBe("1.5 KB");
    expect(formatStorageBytes(18.4 * 1024 * 1024)).toBe("18.4 MB");
  });
});
