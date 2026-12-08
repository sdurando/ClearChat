import type { StoreNames } from "idb";
import { invalidateMessageSearchReaders } from "../search/message-search-invalidation";
import { savedFocusProjects } from "../canvas/focus-versions";
import { isCurrentHydrationComplete } from "../sync/import-state";
import { getDatabase, type AtlasDB } from "./db";

type StoreName = StoreNames<AtlasDB>;

/**
 * Disposable derived indexes, completed import logs, diagnostics, and legacy
 * caches. Clearing these never deletes conversations, messages, images,
 * projects, summary documents, interactive pages, files, or sticky notes.
 */
const TEMPORARY_CACHE_STORES: readonly StoreName[] = [
  "messageSearchDocuments",
  "messageSearchManifests",
  "messageSearchState",
  "importJobs",
  "importItems",
  "diagnostics",
  "analysisDiagnostics",
  "semanticDecisionCache",
  "semanticVectors",
  "semanticProfiles",
  "questionSnapshots",
  "transcriptIndexes",
  "agentUpdates",
  "sidecarUpdateDrafts",
  "projectHistoryTasks",
  "focusGenerationTasks",
  "aiUsageEvents",
  "homeResults",
];

export interface LocalStorageOverview {
  projects: number;
  conversations: number;
  syncedConversations: number;
  pendingPlaceholders: number;
  pages: number;
  cacheEntries: number;
  usageBytes?: number;
}

function linkedConversationIds(
  sessions: Array<{ deletedAt?: number; sourceConversationIds: string[]; sidecarConversationIds?: string[] }>,
): Set<string> {
  const linked = new Set<string>();
  for (const session of sessions) {
    if (session.deletedAt) continue;
    for (const id of session.sourceConversationIds) linked.add(id);
    for (const id of session.sidecarConversationIds ?? []) linked.add(id);
  }
  return linked;
}

export function formatStorageBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function inspectLocalStorageOverview(): Promise<LocalStorageOverview> {
  const db = await getDatabase();
  const [conversations, sessions, pages, estimate, ...cacheCounts] = await Promise.all([
    db.getAll("conversations"),
    db.getAll("focusSessions"),
    db.getAll("projectPages"),
    typeof navigator !== "undefined" && navigator.storage?.estimate
      ? navigator.storage.estimate().catch(() => undefined)
      : Promise.resolve(undefined),
    ...TEMPORARY_CACHE_STORES.map(store => db.count(store).catch(() => 0)),
  ]);

  const projects = savedFocusProjects(
    sessions.filter(item => item.mode === "work" && !item.deletedAt && item.status !== "preview"),
  );
  const linked = linkedConversationIds(sessions);
  let syncedConversations = 0;
  let pendingPlaceholders = 0;
  for (const item of conversations) {
    if (isCurrentHydrationComplete(item)) {
      syncedConversations += 1;
    } else if (!linked.has(item.id) && (item.messageCount == null || item.messageCount === 0)) {
      pendingPlaceholders += 1;
    }
  }
  const cacheEntries = cacheCounts.reduce((total, value) => total + value, 0);
  const usageBytes = typeof estimate?.usage === "number" ? estimate.usage : undefined;

  return {
    projects: projects.length,
    conversations: conversations.length,
    syncedConversations,
    pendingPlaceholders,
    pages: pages.length,
    cacheEntries,
    usageBytes,
  };
}

export async function clearTemporaryCache(): Promise<{ clearedEntries: number }> {
  const db = await getDatabase();
  const counts = await Promise.all(TEMPORARY_CACHE_STORES.map(store => db.count(store).catch(() => 0)));
  const clearedEntries = counts.reduce((total, value) => total + value, 0);

  const tx = db.transaction([...TEMPORARY_CACHE_STORES], "readwrite");
  await Promise.all([
    ...TEMPORARY_CACHE_STORES.map(store => tx.objectStore(store).clear()),
    tx.done,
  ]);
  invalidateMessageSearchReaders();
  return { clearedEntries };
}

export async function clearPendingPlaceholders(): Promise<{ removedCount: number }> {
  const db = await getDatabase();
  const [conversations, sessions] = await Promise.all([
    db.getAll("conversations"),
    db.getAll("focusSessions"),
  ]);
  const linked = linkedConversationIds(sessions);
  const candidateIds = conversations
    .filter(item => !isCurrentHydrationComplete(item) && !linked.has(item.id) && (item.messageCount == null || item.messageCount === 0))
    .map(item => item.id);

  if (!candidateIds.length) {
    return { removedCount: 0 };
  }

  // Double-check none of the candidates actually have stored messages before deleting.
  const toDelete: string[] = [];
  for (const id of candidateIds) {
    const storedMessages = await db.countFromIndex("messages", "by-conversation", id);
    if (storedMessages === 0) toDelete.push(id);
  }
  if (!toDelete.length) {
    return { removedCount: 0 };
  }

  const removeSet = new Set(toDelete);
  const tx = db.transaction(["conversations", "importItems", "importJobs"], "readwrite");
  const convStore = tx.objectStore("conversations");
  const itemStore = tx.objectStore("importItems");
  const jobStore = tx.objectStore("importJobs");

  await Promise.all(toDelete.map(id => convStore.delete(id)));

  const allItems = await itemStore.getAll();
  await Promise.all(
    allItems
      .filter(item => removeSet.has(item.conversationId))
      .map(item => itemStore.delete(item.id)),
  );

  // Clear queued import jobs referencing removed placeholders so stale queue badges disappear.
  const jobs = await jobStore.getAll();
  for (const job of jobs) {
    const nextPending = job.pendingIds.filter(id => !removeSet.has(id));
    const nextFailed = job.failedIds.filter(id => !removeSet.has(id));
    if (nextPending.length !== job.pendingIds.length || nextFailed.length !== job.failedIds.length) {
      if (nextPending.length === 0 && nextFailed.length === 0 && job.completed === 0) {
        await jobStore.delete(job.id);
      } else {
        await jobStore.put({
          ...job,
          pendingIds: nextPending,
          failedIds: nextFailed,
          discovered: Math.max(job.completed, job.discovered - (job.pendingIds.length - nextPending.length)),
        });
      }
    }
  }

  await tx.done;
  invalidateMessageSearchReaders();
  return { removedCount: toDelete.length };
}

export async function resetAllLocalExtensionData(): Promise<void> {
  const db = await getDatabase();
  const stores = Array.from(db.objectStoreNames) as StoreName[];
  const tx = db.transaction(stores, "readwrite");
  await Promise.all([
    ...stores.map(store => tx.objectStore(store).clear()),
    tx.done,
  ]);
  invalidateMessageSearchReaders();
}
