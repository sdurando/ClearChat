import { bytesDataUrl, imageLinks, MAX_IMAGE_BYTES, originalImageReference, rasterDataUrl, sniffImageMime, type ImportedImageResource } from "../shared/conversation-images";
import type { ParsedChatMessage } from "./capture-adapter";

const ALLOWED_IMAGE_MIME = /^image\/(?:png|jpe?g|gif|webp|avif|bmp)$/iu;
const MAX_CANVAS_EDGE = 4096;

// Only resources actually present in a captured message are read, in the source page's session.
const cache = new Map<string, Promise<ImportedImageResource | undefined>>();

function readRenderedImageElement(source: string, messages: ParsedChatMessage[]): ImportedImageResource | undefined {
  for (const message of messages) {
    const images = message.element?.querySelectorAll?.<HTMLImageElement>("img");
    if (!images?.length) continue;
    for (const img of images) {
      const candidate = img.currentSrc || img.getAttribute("src") || "";
      if (candidate !== source || !img.complete || !img.naturalWidth || !img.naturalHeight) continue;
      try {
        const scale = Math.min(1, MAX_CANVAS_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/png");
        if (rasterDataUrl(dataUrl)) return { references: [source], dataUrl };
      } catch {
        // Cross-origin tainted canvases throw SecurityError; the extension Service Worker fetches those cleanly.
      }
    }
  }
  return undefined;
}

async function readImage(source: string, messages: ParsedChatMessage[]): Promise<ImportedImageResource | undefined> {
  if (rasterDataUrl(source)) return { references: [source], dataUrl: source };
  if (!/^(?:https?:\/\/|blob:)/iu.test(source)) return;
  try {
    const url = new URL(source, location.href);
    const response = await fetch(url.href, { credentials: url.origin === location.origin ? "include" : "omit", signal: AbortSignal.timeout(8000) });
    if (response.ok && Number(response.headers.get("content-length")) <= MAX_IMAGE_BYTES && response.body) {
      const headerMime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let size = 0;
      let exceeded = false;
      try {
        for (;;) {
          const result = await reader.read(); if (result.done) break;
          size += result.value.length;
          if (size > MAX_IMAGE_BYTES) { await reader.cancel(); exceeded = true; break; }
          chunks.push(result.value);
        }
      } finally { reader.releaseLock(); }
      if (!exceeded && size > 0) {
        const bytes = new Uint8Array(size); let at = 0;
        for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
        const mime = ALLOWED_IMAGE_MIME.test(headerMime) ? headerMime : sniffImageMime(bytes);
        if (mime) return { references: [source], dataUrl: bytesDataUrl(bytes, mime) };
      }
    }
  } catch {
    // Fall back to already-rendered same-origin / blob <img> canvas capture.
  }
  return readRenderedImageElement(source, messages);
}

export async function captureImageResources(messages: ParsedChatMessage[]): Promise<ImportedImageResource[]> {
  const sources = [...new Set(messages.flatMap(message => imageLinks(message.text).map(link => originalImageReference(link.source))))];
  const results: ImportedImageResource[] = [];
  let next = 0, retained = 0;
  const deadline = Date.now() + 10_000, limit = 24 * 1024 * 1024;
  await Promise.all(Array.from({ length: Math.min(2, sources.length) }, async () => {
    while (next < sources.length && retained < limit && Date.now() < deadline) {
      const source = sources[next++];
      let pending = cache.get(source);
      if (!pending) {
        pending = readImage(source, messages).catch(() => undefined);
        cache.set(source, pending);
        while (cache.size > 8) cache.delete(cache.keys().next().value!);
      }
      const result = await pending;
      if (result && retained + result.dataUrl.length <= limit) { retained += result.dataUrl.length; results.push(result); }
      else cache.delete(source); // A temporarily expired session may succeed on the next capture.
    }
  }));
  return results;
}
