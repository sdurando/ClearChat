import { materializeCaptureImages } from "../shared/capture-images";
import { bytesDataUrl, imageLinks, MAX_IMAGE_BYTES, originalImageReference, sniffImageMime, type ImportedImageResource } from "../shared/conversation-images";
import type { ConversationCapture } from "../shared/types";

const ALLOWED_IMAGE_MIME = /^image\/(?:png|jpe?g|gif|webp|avif|bmp)$/iu;
const CHATGPT_FILE_POINTER = /^(sediment|file-service):\/\/([\w-]+)$/iu;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function readImageResponse(response: Response): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
  if (!response.ok) return undefined;
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) return undefined;
  const headerMime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (headerMime && !ALLOWED_IMAGE_MIME.test(headerMime) && !/^(?:application\/octet-stream|binary\/octet-stream)$/iu.test(headerMime)) {
    return undefined;
  }
  let bytes: Uint8Array;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.length;
        if (size > MAX_IMAGE_BYTES) {
          await reader.cancel().catch(() => undefined);
          return undefined;
        }
        chunks.push(result.value);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
  } else {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) return undefined;
    bytes = new Uint8Array(buffer);
  }
  if (!bytes.length) return undefined;
  const mime = ALLOWED_IMAGE_MIME.test(headerMime) ? headerMime : sniffImageMime(bytes);
  return mime ? { bytes, mime } : undefined;
}

/** Downloads an external image URL from the extension background, bypassing page CORS and retrying without cookies for signed CDNs. */
export async function fetchBackgroundImage(
  source: string,
  fetcher: FetchLike = fetch,
  timeoutMs = 10_000,
): Promise<ImportedImageResource | undefined> {
  if (!/^https?:\/\//iu.test(source)) return undefined;
  for (const credentials of ["include", "omit"] as const) {
    try {
      const response = await fetcher(source, { credentials, signal: AbortSignal.timeout(timeoutMs) });
      const loaded = await readImageResponse(response);
      if (loaded) return { references: [source], dataUrl: bytesDataUrl(loaded.bytes, loaded.mime) };
      if (response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 403) return undefined;
    } catch {
      // Retry once without credentials; signed blob CDNs may reject credentialed fetches.
    }
  }
  return undefined;
}

async function fetchChatGPTAccessToken(fetcher: FetchLike, timeoutMs: number): Promise<string | null> {
  try {
    const response = await fetcher("https://chatgpt.com/api/auth/session", {
      credentials: "include",
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8_000)),
    });
    if (!response.ok) return null;
    const session = await response.json() as { accessToken?: string };
    return typeof session?.accessToken === "string" && session.accessToken ? session.accessToken : null;
  } catch {
    return null;
  }
}

/** Resolves ChatGPT sediment:// and file-service:// asset pointers into local data URLs. */
async function fetchChatGPTFileImage(
  reference: string,
  fetcher: FetchLike,
  getToken: () => Promise<string | null>,
  timeoutMs: number,
): Promise<ImportedImageResource | undefined> {
  const match = CHATGPT_FILE_POINTER.exec(reference);
  if (!match) return undefined;
  const scheme = match[1].toLowerCase();
  const fileId = encodeURIComponent(match[2]);
  const token = await getToken();
  const headers = token ? { authorization: `Bearer ${token}` } : undefined;
  const endpoints = scheme === "sediment"
    ? [
      `https://chatgpt.com/backend-api/estuary/content?id=${fileId}`,
      `https://chatgpt.com/backend-api/files/download/${fileId}?inline=false`,
      `https://chatgpt.com/backend-api/files/${fileId}/download`,
    ]
    : [
      `https://chatgpt.com/backend-api/files/download/${fileId}?inline=false`,
      `https://chatgpt.com/backend-api/files/${fileId}/download`,
      `https://chatgpt.com/backend-api/estuary/content?id=${fileId}`,
    ];

  for (const endpoint of endpoints) {
    try {
      const response = await fetcher(endpoint, {
        credentials: "include",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) continue;
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (contentType === "application/json" || contentType.endsWith("+json")) {
        const body = await response.json().catch(() => undefined) as { download_url?: unknown } | undefined;
        if (typeof body?.download_url === "string" && /^https?:\/\//iu.test(body.download_url)) {
          const downloaded = await fetchBackgroundImage(body.download_url, fetcher, timeoutMs);
          if (downloaded) return { references: [reference], dataUrl: downloaded.dataUrl };
        }
        continue;
      }
      const loaded = await readImageResponse(response);
      if (loaded) return { references: [reference], dataUrl: bytesDataUrl(loaded.bytes, loaded.mime) };
    } catch {
      // Try next ChatGPT file endpoint.
    }
  }
  return undefined;
}

export function unresolvedRemoteImages(capture: ConversationCapture, skipReferences?: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const collect = (text: string) => {
    for (const link of imageLinks(text)) {
      if (/^atlas-image:sha256-/iu.test(link.source)) continue;
      const reference = originalImageReference(link.source);
      if ((/^https?:\/\//iu.test(reference) || CHATGPT_FILE_POINTER.test(reference)) && !skipReferences?.has(reference)) {
        seen.add(reference);
      }
    }
  };
  for (const message of capture.messages) {
    collect(message.content);
    for (const part of message.uiParts ?? []) {
      if (part.fallbackText) collect(part.fallbackText);
    }
  }
  return [...seen];
}

/** Hydrates unresolved remote and ChatGPT file-pointer image links into content-addressed local imageAssets. */
export async function hydrateCaptureImages(
  capture: ConversationCapture,
  options: { fetcher?: FetchLike; maxTotalBytes?: number; timeoutMs?: number; concurrency?: number; skipReferences?: ReadonlySet<string> } = {},
): Promise<ConversationCapture> {
  const resolvedImageUrls = capture.resolvedImageUrls;
  const cleanCapture: ConversationCapture = resolvedImageUrls ? { ...capture } : capture;
  if (resolvedImageUrls) delete cleanCapture.resolvedImageUrls;
  const sources = unresolvedRemoteImages(cleanCapture, options.skipReferences);
  if (!sources.length) return cleanCapture;
  const fetcher = options.fetcher ?? fetch;
  const maxTotalBytes = options.maxTotalBytes ?? 24 * 1024 * 1024;
  const defaultTimeout = Math.min(35_000, Math.max(12_000, sources.length * 1_500));
  const deadline = Date.now() + (options.timeoutMs ?? defaultTimeout);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, sources.length));
  let tokenPromise: Promise<string | null> | undefined;
  const getToken = () => {
    if (!tokenPromise) tokenPromise = fetchChatGPTAccessToken(fetcher, Math.max(1_000, deadline - Date.now()));
    return tokenPromise;
  };
  const resources: ImportedImageResource[] = [];
  let next = 0;
  let retained = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < sources.length && retained < maxTotalBytes && Date.now() < deadline) {
      const source = sources[next++];
      const remainingMs = Math.max(1_000, Math.min(8_000, deadline - Date.now()));
      const hintedUrl = resolvedImageUrls?.[source];
      let resource: ImportedImageResource | undefined;
      if (typeof hintedUrl === "string" && /^https?:\/\//iu.test(hintedUrl)) {
        const downloaded = await fetchBackgroundImage(hintedUrl, fetcher, remainingMs);
        if (downloaded) resource = { references: [source], dataUrl: downloaded.dataUrl };
      }
      if (!resource) {
        resource = CHATGPT_FILE_POINTER.test(source)
          ? await fetchChatGPTFileImage(source, fetcher, getToken, remainingMs)
          : await fetchBackgroundImage(source, fetcher, remainingMs);
      }
      if (resource && retained + resource.dataUrl.length <= maxTotalBytes) {
        retained += resource.dataUrl.length;
        resources.push(resource);
      }
    }
  }));
  if (!resources.length) return cleanCapture;
  return materializeCaptureImages(cleanCapture, resources);
}
