import type { Conversation, ConversationCapture, ImportFailureCategory } from "../shared/types";
import { materializeCaptureImages } from "../shared/capture-images";
import { bytesDataUrl, imageLinks, MAX_IMAGE_BYTES, originalImageReference, sniffImageMime, type ImportedImageResource } from "../shared/conversation-images";
import { normalizeHistoryConversation, normalizeHistoryItem, type RawConversation, type RawConversationPage } from "./chatgpt-normalizer";
export { normalizeHistoryConversation, normalizeHistoryItem } from "./chatgpt-normalizer";

const CHATGPT_FILE_POINTER = /^(sediment|file-service):\/\/([\w-]+)$/iu;
const ALLOWED_IMAGE_MIME = /^image\/(?:png|jpe?g|gif|webp|avif|bmp)$/iu;

export class ChatGPTSyncError extends Error {
  constructor(message: string, readonly retryable = false, readonly category: ImportFailureCategory = "unknown", readonly status?: number, readonly retryAfterMs?: number) { super(message); }
}

/** Isolates ChatGPT's undocumented web-session endpoints from the rest of ClearChat. */
export class ChatGPTSyncAdapter {
  private token: string | null = null;
  private sessionChecked = false;

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch("https://chatgpt.com/api/auth/session", { credentials: "include", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) return false;
      const session = await response.json() as { accessToken?: string; user?: unknown };
      this.sessionChecked = true;
      this.token = session.accessToken ?? null;
      return Boolean(session.accessToken || session.user);
    } catch { return false; }
  }

  private async accessToken(): Promise<string | null> {
    if (this.sessionChecked) return this.token;
    const response = await fetch("https://chatgpt.com/api/auth/session", { credentials: "include", signal: AbortSignal.timeout(20_000) });
    this.sessionChecked = true;
    if (!response.ok) return null;
    const session = await response.json() as { accessToken?: string };
    this.token = session.accessToken ?? null;
    return this.token;
  }

  private async get<T>(path: string): Promise<T> {
    const request = async () => {
      const token = await this.accessToken();
      try { return await fetch(`https://chatgpt.com${path}`, { credentials: "include", headers: token ? { authorization: `Bearer ${token}` } : undefined, signal: AbortSignal.timeout(55_000) }); }
      catch (error) {
        const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
        const timedOut = /timed?\s*out|timeouterror|abort/iu.test(message);
        throw new ChatGPTSyncError(
          timedOut
            ? "读取 ChatGPT 历史超时，请保持来源页打开并稍后重试 / ChatGPT history request timed out."
            : "ChatGPT history request lost its network connection.",
          true,
          "network",
        );
      }
    };
    let response = await request();
    if (response.status === 401 && this.token) { this.token = null; this.sessionChecked = false; response = await request(); }
    if (response.status === 401) throw new ChatGPTSyncError("ChatGPT web-session access is unavailable. Sign in or use Export ZIP.", false, "auth", response.status);
    if (response.status === 403) throw new ChatGPTSyncError("This ChatGPT conversation is not accessible.", false, "permission", response.status);
    if (response.status === 404) throw new ChatGPTSyncError("This ChatGPT conversation no longer exists.", false, "not_found", response.status);
    if (!response.ok) {
      const retryAfter = response.headers.get("Retry-After");
      const seconds = retryAfter ? Number(retryAfter) : NaN;
      const retryAfterMs = Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : retryAfter ? Math.max(0, Date.parse(retryAfter) - Date.now()) : undefined;
      throw new ChatGPTSyncError(response.status === 429 ? "ChatGPT rate-limited the import. ClearChat will retry." : `ChatGPT history request failed (${response.status}).`, response.status === 429 || response.status >= 500, response.status === 429 ? "rate_limit" : response.status >= 500 ? "network" : "unknown", response.status, Number.isFinite(retryAfterMs) ? retryAfterMs : undefined);
    }
    try { return await response.json() as T; } catch { throw new ChatGPTSyncError("ChatGPT returned an unexpected history response.", false, "parse_error"); }
  }

  async discoverConversations(cursor = "0", limit = 50, archived = false): Promise<{ page: RawConversationPage; nextCursor?: string }> {
    const offset = Number(cursor);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new ChatGPTSyncError("Invalid history cursor.");
    const page = await this.get<RawConversationPage>(`/backend-api/conversations?offset=${offset}&limit=${limit}${archived ? "&is_archived=true" : ""}`);
    if (!Array.isArray(page.items)) throw new ChatGPTSyncError("ChatGPT history format changed. Use Export ZIP instead.", false, "parse_error");
    if (page.items.length && page.items.some((item) => !item.id)) throw new ChatGPTSyncError("ChatGPT returned conversations without IDs; its history format may have changed.", false, "parse_error");
    const hasMore = page.items.length === limit && (typeof page.total !== "number" || offset + page.items.length < page.total);
    if (import.meta.env.DEV) console.info("[ClearChat import] Inventory", { archived, requestStatus: 200, rawCount: page.items.length, cursor, nextCursor: hasMore ? String(offset + page.items.length) : null });
    return { page, nextCursor: hasMore ? String(offset + page.items.length) : undefined };
  }

  async fetchConversation(id: string): Promise<RawConversation> {
    const raw = await this.get<RawConversation>(`/backend-api/conversation/${encodeURIComponent(id)}`);
    if (!raw.mapping) throw new ChatGPTSyncError("ChatGPT conversation format changed. Use Export ZIP instead.", false, "parse_error");
    return { ...raw, id: raw.id || id };
  }

  normalizeConversation(raw: RawConversation): Conversation | null { return normalizeHistoryItem(raw); }
  normalizeMessages(raw: RawConversation): Promise<ConversationCapture> { return normalizeHistoryConversation(raw); }

  async list(offset: number, limit = 50, archived = false): Promise<{ conversations: Conversation[]; hasMore: boolean }> {
    const { page, nextCursor } = await this.discoverConversations(String(offset), limit, archived);
    const conversations = (page.items ?? []).map(normalizeHistoryItem).filter((item): item is Conversation => Boolean(item));
    if (import.meta.env.DEV) console.info("[ClearChat import] Normalized inventory", { count: conversations.length, archived, cursor: offset });
    return { conversations, hasMore: Boolean(nextCursor) };
  }

  private collectDomSignedUrls(): Map<string, string> {
    const byFileId = new Map<string, string>();
    if (typeof document === "undefined") return byFileId;
    for (const img of document.querySelectorAll<HTMLImageElement>("img[src]")) {
      const url = img.currentSrc || img.src || "";
      if (!/^https?:\/\//iu.test(url)) continue;
      const idMatch = /[?&]id=(file[-_][\w-]+)|\/files\/(?:download\/)?(file[-_][\w-]+)/iu.exec(url);
      const fileId = idMatch?.[1] ?? idMatch?.[2];
      if (fileId && !byFileId.has(fileId)) byFileId.set(fileId, url);
    }
    return byFileId;
  }

  private async fetchSameOriginImageBytes(url: string, headers: Record<string, string> | undefined, timeoutMs: number): Promise<string | undefined> {
    try {
      const response = await fetch(url, { credentials: "include", headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) return undefined;
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (contentType && !ALLOWED_IMAGE_MIME.test(contentType) && !/^(?:application\/octet-stream|binary\/octet-stream)$/iu.test(contentType)) {
        return undefined;
      }
      const buffer = await response.arrayBuffer();
      if (!buffer.byteLength || buffer.byteLength > MAX_IMAGE_BYTES) return undefined;
      const bytes = new Uint8Array(buffer);
      const mime = ALLOWED_IMAGE_MIME.test(contentType) ? contentType : sniffImageMime(bytes);
      return mime ? bytesDataUrl(bytes, mime) : undefined;
    } catch {
      return undefined;
    }
  }

  private async resolveFileImages(capture: ConversationCapture, hintsOnly = false): Promise<ConversationCapture> {
    const pointers: Array<{ reference: string; scheme: string; fileId: string }> = [];
    const seen = new Set<string>();
    const scan = (text: string) => {
      for (const link of imageLinks(text)) {
        if (/^atlas-image:sha256-/iu.test(link.source)) continue;
        const reference = originalImageReference(link.source);
        if (seen.has(reference)) continue;
        const match = CHATGPT_FILE_POINTER.exec(reference);
        if (match) {
          seen.add(reference);
          pointers.push({ reference, scheme: match[1].toLowerCase(), fileId: match[2] });
        }
      }
    };
    for (const message of capture.messages) {
      scan(message.content);
      for (const part of message.uiParts ?? []) if (part.fallbackText) scan(part.fallbackText);
    }
    if (!pointers.length) return capture;

    const domUrls = this.collectDomSignedUrls();
    if (hintsOnly) {
      const urls = Object.fromEntries(pointers.flatMap(({ reference, fileId }) =>
        domUrls.has(fileId) ? [[reference, domUrls.get(fileId)!]] : []));
      return Object.keys(urls).length ? { ...capture, resolvedImageUrls: urls } : capture;
    }
    const token = await this.accessToken().catch(() => null);
    const authHeaders = token ? { authorization: `Bearer ${token}` } : undefined;
    const resources: ImportedImageResource[] = [];
    const resolvedImageUrls: Record<string, string> = {};
    const maxInlineBytes = 16 * 1024 * 1024;
    const deadline = Date.now() + Math.min(25_000, Math.max(10_000, pointers.length * 1_200));
    let retainedBytes = 0;
    let cursor = 0;
    const concurrency = Math.min(4, pointers.length);

    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (cursor < pointers.length && Date.now() < deadline) {
        const { reference, fileId } = pointers[cursor++];
        const remainingMs = Math.max(1_500, Math.min(7_000, deadline - Date.now()));
        const domUrl = domUrls.get(fileId);
        if (domUrl) {
          resolvedImageUrls[reference] = domUrl;
          if (/^https:\/\/chatgpt\.com\//iu.test(domUrl) && retainedBytes < maxInlineBytes) {
            const dataUrl = await this.fetchSameOriginImageBytes(domUrl, authHeaders, remainingMs);
            if (dataUrl && retainedBytes + dataUrl.length <= maxInlineBytes) {
              retainedBytes += dataUrl.length;
              resources.push({ references: [reference], dataUrl });
              continue;
            }
          }
          continue;
        }

        const encoded = encodeURIComponent(fileId);
        const endpoints = [
          `https://chatgpt.com/backend-api/files/download/${encoded}?inline=false`,
          `https://chatgpt.com/backend-api/files/${encoded}/download`,
          `https://chatgpt.com/backend-api/estuary/content?id=${encoded}`,
        ];
        for (const endpoint of endpoints) {
          try {
            const response = await fetch(endpoint, { credentials: "include", headers: authHeaders, signal: AbortSignal.timeout(remainingMs) });
            if (!response.ok) continue;
            const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
            if (contentType === "application/json" || contentType.endsWith("+json")) {
              const body = await response.json().catch(() => undefined) as { download_url?: unknown } | undefined;
              if (typeof body?.download_url === "string" && /^https?:\/\//iu.test(body.download_url)) {
                resolvedImageUrls[reference] = body.download_url;
                break;
              }
              continue;
            }
            const buffer = await response.arrayBuffer();
            if (!buffer.byteLength || buffer.byteLength > MAX_IMAGE_BYTES) continue;
            const bytes = new Uint8Array(buffer);
            const mime = ALLOWED_IMAGE_MIME.test(contentType) ? contentType : sniffImageMime(bytes);
            if (mime) {
              const dataUrl = bytesDataUrl(bytes, mime);
              if (retainedBytes + dataUrl.length <= maxInlineBytes) {
                retainedBytes += dataUrl.length;
                resources.push({ references: [reference], dataUrl });
              }
              break;
            }
          } catch {
            // Try next endpoint.
          }
        }
      }
    }));

    const materialized = resources.length ? await materializeCaptureImages(capture, resources) : capture;
    return Object.keys(resolvedImageUrls).length ? { ...materialized, resolvedImageUrls } : materialized;
  }

  async getConversation(id: string, textFirst = false): Promise<ConversationCapture> {
    const capture = await this.normalizeMessages(await this.fetchConversation(id));
    if (!capture.messages.length) throw new ChatGPTSyncError("ChatGPT returned no readable messages for this conversation.");
    return this.resolveFileImages(capture, textFirst).catch(() => capture);
  }
}
