import { searchMatcher } from "../search/query";
import type { ConversationCapture, ConversationMessage } from "../shared/types";
import { isInternalSearchQueryMessage } from "../shared/conversation-text";
import { getDatabase } from "./db";
import { cachedReaderMessages, invalidateMessageReadCache } from "./message-read-cache";
import { sourceVersion } from "./source-versions";
import { invalidateMessageSearchReaders } from "../search/message-search-invalidation";
import { imageLinks } from "../shared/conversation-images";
import { materializeCaptureImages } from "../shared/capture-images";
import { readableSourceMessages, sameSourceText, sourceMessageDelta } from "../shared/source-message-delta";
import { sourceMessageSignature } from "../shared/source-signature";

let indexVersion = 0;
let rebuilding: Promise<number> | null = null;
let messageSearchIndex: Array<{ message: ConversationMessage; normalized: string; question?: ConversationMessage }> | null = null;
const readRevisions = new Map<string, string>();

export function invalidateStoredMessageSearchIndex(): void {
  messageSearchIndex = null; indexVersion++; rebuilding = null;
  invalidateMessageSearchReaders();
}

export async function rebuildStoredMessageSearchIndex(): Promise<number> {
  const version = indexVersion;
  const db = await getDatabase();
  const index: NonNullable<typeof messageSearchIndex> = [];
  let cursor = await db.transaction("messages").store.openCursor();
  while (cursor) {
    if (!isInternalSearchQueryMessage(cursor.value)) index.push({ message: cursor.value, normalized: cursor.value.content.toLocaleLowerCase().normalize("NFKC") });
    cursor = await cursor.continue();
  }
  index.sort((a, b) => a.message.conversationId.localeCompare(b.message.conversationId) || a.message.messageIndex - b.message.messageIndex);
  let question: ConversationMessage | undefined;
  let conversationId: string | undefined;
  for (const entry of index) {
    if (entry.message.conversationId !== conversationId) { question = undefined; conversationId = entry.message.conversationId; }
    if (entry.message.role === "user") question = entry.message;
    entry.question = question;
  }
  if (version === indexVersion) messageSearchIndex = index;
  return index.length;
}

export async function getMessagesForConversation(conversationId: string, options: { cache?: boolean } = {}): Promise<ConversationMessage[]> {
  const db = await getDatabase(), metadata = await db.get("conversations", conversationId);
  const load = async () => {
    const messages = await db.getAllFromIndex("messages", "by-conversation", conversationId);
    return messages.sort((a, b) => a.messageIndex - b.messageIndex);
  };
  if (options.cache === false) return load();
  if (!metadata) { invalidateMessageReadCache(conversationId); return load(); }
  const revision = JSON.stringify([metadata.rawRevision, metadata.sourceRevision, metadata.updatedAt, metadata.messageCount, metadata.sourceUpdatedAt]);
  if (readRevisions.get(conversationId) !== revision) invalidateMessageReadCache(conversationId);
  readRevisions.set(conversationId, revision);
  return [...await cachedReaderMessages(conversationId, load)];
}

async function readySearchIndex() {
  while (!messageSearchIndex) {
    rebuilding ??= rebuildStoredMessageSearchIndex();
    const pending = rebuilding;
    try { await pending; } finally { if (rebuilding === pending) rebuilding = null; }
  }
  return messageSearchIndex;
}

export async function searchStoredMessages(query: string, limit = 30, matcher?: (normalized: string) => number, conversationIds?: ReadonlySet<string>): Promise<ConversationMessage[]> {
  if (query.trim().length < 2) return [];
  const index = await readySearchIndex();
  const found: Array<{ message: ConversationMessage; score: number }> = [];
  const rank = matcher ?? searchMatcher(query, true, true);
  let lastYield = performance.now();
  for (let position = 0; position < index.length; position++) {
    const entry = index[position];
    if (conversationIds && !conversationIds.has(entry.message.conversationId)) continue;
    const score = rank(entry.normalized);
    if (score) found.push({ message: entry.message, score });
    if (performance.now() - lastYield >= 8) { await new Promise((resolve) => setTimeout(resolve, 0)); lastYield = performance.now(); }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit).map((item) => item.message);
}

export interface StoredDiscussionMatch { message: ConversationMessage; question?: ConversationMessage }

/** One strongest passage per source, filtered before ranking. Browsing never invokes AI. */
export async function searchStoredDiscussions(query: string, conversationIds: ReadonlySet<string>): Promise<StoredDiscussionMatch[]> {
  if (!query.trim() || !conversationIds.size) return [];
  const index = await readySearchIndex();
  const rank = searchMatcher(query, false, true);
  const best = new Map<string, { match: StoredDiscussionMatch; score: number }>();
  let lastYield = performance.now();
  for (const entry of index) {
    if (conversationIds.has(entry.message.conversationId)) {
      const score = rank(entry.normalized);
      if (score && score > (best.get(entry.message.conversationId)?.score ?? 0)) best.set(entry.message.conversationId, { match: { message: entry.message, question: entry.question }, score });
    }
    if (performance.now() - lastYield >= 8) { await new Promise((resolve) => setTimeout(resolve, 0)); lastYield = performance.now(); }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).map(item => item.match);
}

function plainComparableText(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/\[(?:reference|citation)\s*:\s*\d+\]/giu, "")
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/\|[-:\s|]+\|/gu, "")
    .replace(/[*_`~>|]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function isSameVisibleMessage(saved: ConversationMessage, incoming: ConversationMessage): boolean {
  if (saved.role !== incoming.role) return false;
  if (sameSourceText(saved, incoming)) return true;
  const a = plainComparableText(saved.content);
  const b = plainComparableText(incoming.content);
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  // DOM capture can include/omit platform thinking banners or table formatting while representing the same message.
  if (shorter.length >= 24 && longer.includes(shorter) && shorter.length / longer.length >= 0.72) return true;
  if (shorter.length >= 48) {
    const head = shorter.slice(0, 40);
    const tail = shorter.slice(-40);
    if (longer.includes(head) && longer.includes(tail)) return true;
  }
  return false;
}

export async function saveConversationCapture(capture: ConversationCapture, options: {
  replace?: boolean; preview?: boolean; compareVisible?: boolean; expectedRawRevision?: string;
} = {}) {
  const db = await getDatabase();
  if (capture.messages.some(message => imageLinks(message.content).some(link => !/^atlas-image:sha256-/u.test(link.source)))) {
    const previous = await db.getAllFromIndex("messages", "by-conversation", capture.conversation.id);
    const retained = new Map<string, string>();
    const ambiguous = new Set<string>();
    for (const message of previous) for (const source of message.imageSources ?? []) {
      if (retained.has(source.reference) && retained.get(source.reference) !== source.assetId) ambiguous.add(source.reference);
      retained.set(source.reference, source.assetId);
    }
    for (const reference of ambiguous) retained.delete(reference);
    capture = await materializeCaptureImages(capture, [], retained);
  }
  const tx = db.transaction(["conversations", "messages", "sourceVersions", "imageAssets"], "readwrite");
  const existing = await tx.objectStore("conversations").get(capture.conversation.id);
  if (options.expectedRawRevision !== undefined && existing?.rawRevision !== options.expectedRawRevision) {
    tx.abort(); await tx.done.catch(() => undefined);
    throw Error("Source changed while fetching images");
  }
  if (existing?.sourceAccount && capture.conversation.sourceAccount && existing.sourceAccount !== capture.conversation.sourceAccount) {
    tx.abort(); await tx.done.catch(() => undefined);
    throw Error("Source account differs from saved content");
  }
  const messageStore = tx.objectStore("messages");
  const existingMessages = await messageStore.index("by-conversation").getAll(capture.conversation.id);
  const existingById = new Map(existingMessages.map((message) => [message.id, message]));
  const existingByPosition = new Map(existingMessages.map((message) => [`${message.messageIndex}:${message.role}`, message]));
  const existingByPlatformId = new Map(existingMessages.filter(message => message.platformMessageId).map(message => [`${message.role}:${message.platformMessageId}`, message]));
  const authoritativeOrder=capture.conversation.hydrationState==="hydrated"&&["chatgpt_live","chatgpt_export"].includes(capture.conversation.source??"");
  const visibleWebCapture=options.replace===false&&(options.preview&&options.compareVisible || capture.conversation.platform!=="chatgpt"&&capture.conversation.source===`${capture.conversation.platform}_dom`);
  const fromVisiblePage=options.replace===false&&!authoritativeOrder;
  const claimedExisting = new Set<string>();
  const sortedExisting = existingMessages.slice().sort((a, b) => a.messageIndex - b.messageIndex);
  const idRemap = new Map<string, string>();
  let visibleRevision = false;
  const normalizedMessages = capture.messages.map((message) => {
    const atPosition = existingByPosition.get(`${message.messageIndex}:${message.role}`);
    let matched = existingById.get(message.id)
      ?? (message.platformMessageId ? existingByPlatformId.get(`${message.role}:${message.platformMessageId}`) : undefined)
      ?? (!visibleWebCapture && atPosition
        && (!atPosition.platformMessageId || !message.platformMessageId || atPosition.platformMessageId === message.platformMessageId)
        && sameSourceText(atPosition, message) ? atPosition : undefined);
    // Visible DOM captures on DeepSeek/Claude/Gemini/etc. often synthesize hash-based IDs that differ
    // from native-history API IDs (or shift on refresh). Match against existing messages with identical
    // comparable text (or same remapped user question's reply) so a page refresh never duplicates messages.
    if (!matched && visibleWebCapture) {
      const textMatches = sortedExisting.filter(candidate =>
        !claimedExisting.has(candidate.id)
        && isSameVisibleMessage(candidate, message));
      if (textMatches.length === 1) {
        matched = textMatches[0];
      } else if (textMatches.length > 1) {
        matched = textMatches.reduce((best, candidate) =>
          Math.abs(candidate.messageIndex - message.messageIndex) < Math.abs(best.messageIndex - message.messageIndex) ? candidate : best);
      } else if (message.role === "assistant" && message.replyToMessageId) {
        const mappedQuestionId = idRemap.get(message.replyToMessageId) ?? message.replyToMessageId;
        const questionIndex = sortedExisting.findIndex(candidate => candidate.id === mappedQuestionId);
        if (questionIndex >= 0) {
          const following = sortedExisting[questionIndex + 1];
          if (following && following.role === "assistant" && !claimedExisting.has(following.id)) {
            const incomingPlain = plainComparableText(message.content);
            const savedPlain = plainComparableText(following.content);
            const incomingLead = incomingPlain.slice(0, 48);
            const savedLead = savedPlain.slice(0, 48);
            const incomingTail = incomingPlain.slice(-48);
            const savedTail = savedPlain.slice(-48);
            if (incomingLead && savedLead && (
              incomingLead === savedLead
              || savedPlain.includes(incomingLead)
              || incomingPlain.includes(savedLead)
              || (incomingTail.length >= 24 && savedPlain.includes(incomingTail))
              || (savedTail.length >= 24 && incomingPlain.includes(savedTail))
            )) {
              matched = following;
            }
          }
        }
      }
    }
    if (matched) claimedExisting.add(matched.id);
    if (matched && matched.id !== message.id) idRemap.set(message.id, matched.id);
    if (options.preview && options.compareVisible && matched && !sameSourceText(matched, message)) {
      const before = plainComparableText(matched.content), after = plainComparableText(message.content);
      // A page may show only part of a stored answer. Updating or extending the answer warrants a native read.
      if (before && after && !before.includes(after)) visibleRevision = true;
    }
    // A visible DOM capture may not contain the original widget payload or authoritative native-API markdown.
    // Do not overwrite an unchanged message (or an authoritative native-history message with minor DOM formatting diffs).
    const preserveExistingContent = fromVisiblePage && matched && (
      sameSourceText(matched, message)
      || (visibleWebCapture && (isSameVisibleMessage(matched, message) || Boolean(existing?.nativeHistorySourceId && matched.role === "assistant")))
    );
    if (preserveExistingContent && matched) {
      return { ...message, content: matched.content, preview: matched.preview, contentHash: matched.contentHash,
        id: matched.id, platformMessageId: matched.platformMessageId ?? message.platformMessageId, messageIndex: matched.messageIndex,
        replyToMessageId: matched.replyToMessageId ?? message.replyToMessageId, sourceCreatedAt: matched.sourceCreatedAt ?? message.sourceCreatedAt,
        contentKind: matched.contentKind ?? message.contentKind,
        imageSources: message.imageSources?.length ? message.imageSources : matched.imageSources,
        uiParts: matched.content === message.content && message.uiParts?.length ? message.uiParts : matched.uiParts };
    }
    const timestamped = { ...message, ...(fromVisiblePage && matched ? { messageIndex: matched.messageIndex } : {}), sourceCreatedAt: message.sourceCreatedAt ?? matched?.sourceCreatedAt };
    const preserved = matched?.content === message.content && !message.uiParts?.length && matched.uiParts?.length ? { ...timestamped, uiParts: matched.uiParts } : timestamped;
    return matched && matched.id !== message.id ? { ...preserved, id: matched.id, platformMessageId: options.replace === false ? matched.platformMessageId ?? message.platformMessageId : message.platformMessageId ?? matched.platformMessageId } : preserved;
  }).map((message) => ({ ...message, replyToMessageId: message.replyToMessageId ? idRemap.get(message.replyToMessageId) ?? message.replyToMessageId : undefined }));
  const capturedIds = new Set(normalizedMessages.map((message) => message.id));
  // Guard against a single-page/tail snapshot wiping out earlier saved turns.
  let preservedPrefix: ConversationMessage[] = [];
  if (options.replace !== false && normalizedMessages.length > 0 && normalizedMessages.length < sortedExisting.length) {
    const firstIncoming = normalizedMessages[0];
    let firstPos = sortedExisting.findIndex(item => item.id === firstIncoming.id);
    if (firstPos < 0) {
      const textHits = sortedExisting
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => isSameVisibleMessage(item, firstIncoming));
      if (textHits.length === 1 && textHits[0].idx > 0) firstPos = textHits[0].idx;
    }
    if (firstPos > 0) {
      preservedPrefix = sortedExisting.slice(0, firstPos).filter(item => !capturedIds.has(item.id));
    }
  }
  let nextMessages = preservedPrefix.length
    ? [...preservedPrefix, ...normalizedMessages].map((message, messageIndex) => ({ ...message, messageIndex }))
    : [...(options.replace === false ? existingMessages.filter(message => !capturedIds.has(message.id)) : []), ...normalizedMessages];
  if(fromVisiblePage){
    // Visible windows restart their DOM index at zero. Use saved ID anchors to
    // insert newly loaded history/new replies, retaining every unseen message.
    const ordered=existingMessages.slice().sort((a,b)=>a.messageIndex-b.messageIndex).map(message=>message.id);
    let anchor:string|undefined;
    for(let index=0;index<normalizedMessages.length;index++){
      const message=normalizedMessages[index];
      if(!ordered.includes(message.id)){
        const following=normalizedMessages.slice(index+1).find(item=>ordered.includes(item.id));
        const position=following?ordered.indexOf(following.id):anchor?ordered.indexOf(anchor)+1:ordered.length;
        ordered.splice(position,0,message.id);
      }
      anchor=message.id;
    }
    const byId=new Map(nextMessages.map(message=>[message.id,message]));
    nextMessages=ordered.map((id,messageIndex)=>({...byId.get(id)!,messageIndex}));
  }
  const retainedIds = new Set(nextMessages.map((message) => message.id));
  const previous = readableSourceMessages(existingMessages);
  const signatures = Object.fromEntries(previous.map(message => [message.id, sourceMessageSignature(message.content)]));
  const delta = sourceMessageDelta(nextMessages, signatures, undefined, previous.map(message => message.id), existingMessages);
  const change = !previous.length ? "imported" : visibleRevision || delta.addedIds.length || delta.changedIds.length || delta.removedIds.length || delta.reordered ? "updated" : "unchanged";
  const result = { change, messageCount: nextMessages.length, addedCount: delta.addedIds.length, changedCount: delta.changedIds.length } as const;
  if (options.preview) { await tx.done; return result; }
  for (const asset of capture.imageAssets ?? []) await tx.objectStore("imageAssets").put(asset);
  for (const messages of [existingMessages, nextMessages]) if (messages.length) {
    const version = sourceVersion(capture.conversation.id, messages, messages === existingMessages ? existing?.updatedAt ?? capture.capturedAt : capture.capturedAt);
    if (!await tx.objectStore("sourceVersions").get(version.id)) await tx.objectStore("sourceVersions").add(version);
  }
  await tx.objectStore("conversations").put({
    ...existing,
    ...capture.conversation,
    ...(options.replace === false && existing?.nativeHistorySourceId ? { source: existing.source, sourceAccount: existing.sourceAccount, nativeHistorySourceId: existing.nativeHistorySourceId, historyCoverage: normalizedMessages.some(message => existingById.get(message.id)?.contentHash !== message.contentHash) ? "loaded" as const : existing.historyCoverage } : {}),
    ...(preservedPrefix.length ? { historyCoverage: existing?.historyCoverage ?? "loaded" } : {}),
    createdAt: existing?.createdAt ?? capture.conversation.createdAt ?? capture.capturedAt,
    updatedAt: options.expectedRawRevision !== undefined ? Math.max(capture.capturedAt, existing?.updatedAt ?? 0) : capture.capturedAt,
    messageCount: nextMessages.length,
    sourceCreatedAt: capture.conversation.sourceCreatedAt ?? existing?.sourceCreatedAt,
    sourceUpdatedAt: capture.conversation.sourceUpdatedAt ?? existing?.sourceUpdatedAt,
    hydratedSourceUpdatedAt: capture.conversation.sourceUpdatedAt ?? existing?.sourceUpdatedAt,
    rawRevision: sourceVersion(capture.conversation.id, nextMessages, capture.capturedAt).fingerprint,
    importState: "complete",
    hydrationState: "hydrated",
  });
  await Promise.all([
    ...(options.replace === false ? [] : existingMessages.filter((message) => !retainedIds.has(message.id)).map((message) => messageStore.delete(message.id))),
    ...(fromVisiblePage || preservedPrefix.length ? nextMessages : normalizedMessages).map((message) => messageStore.put({
      ...message,
      createdAt: existingById.get(message.id)?.createdAt ?? message.createdAt,
    })),
  ]);
  await tx.done;
  invalidateStoredMessageSearchIndex();
  invalidateMessageReadCache(capture.conversation.id);
  // Bulk imports persist the original text; build search passages when they are actually needed.
  // Background imports have no DOM, and no visible reader to warm. Its later
  // page/worker search rebuilds on demand from committed originals and revisions.
  return result;
}
