import { describe, expect, it, vi } from "vitest";
import { fetchBackgroundImage, hydrateCaptureImages } from "./image-fetch";
import type { ConversationCapture } from "../shared/types";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

describe("background image capture", () => {
  it("downloads cookie-authenticated cross-origin images and materializes them into local imageAssets", async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.credentials).toBe("include");
      return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
    });
    const capture: ConversationCapture = {
      capturedAt: 100,
      conversation: { id: "gemini:img", platform: "gemini", title: "Image chat", url: "https://gemini.google.com/app/img", updatedAt: 100, messageCount: 1 },
      messages: [{
        id: "m1", conversationId: "gemini:img", messageIndex: 0, role: "user",
        content: "看这张题干\n\n![图片](<https://lh3.googleusercontent.com/gg/sample-photo>)",
        preview: "看这张题干", contentHash: "h1", createdAt: 100, updatedAt: 100,
      }],
    };
    const hydrated = await hydrateCaptureImages(capture, { fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(hydrated.imageAssets).toHaveLength(1);
    expect(hydrated.imageAssets![0].dataUrl).toMatch(/^data:image\/png;base64,/u);
    expect(hydrated.messages[0].content).toContain(`atlas-image:${hydrated.imageAssets![0].id}`);
    expect(hydrated.messages[0].imageSources).toEqual([
      { reference: "https://lh3.googleusercontent.com/gg/sample-photo", assetId: hydrated.imageAssets![0].id },
    ]);
  });

  it("falls back to credential-less fetch and sniffs magic bytes when signed CDNs return octet-stream", async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.credentials === "include") return new Response(null, { status: 403 });
      return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "application/octet-stream" } });
    });
    const resource = await fetchBackgroundImage("https://files.oaiusercontent.com/signed-file", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(resource?.dataUrl).toMatch(/^data:image\/png;base64,/u);
  });

  it("skips already-retained image references without re-fetching", async () => {
    const fetcher = vi.fn();
    const capture: ConversationCapture = {
      capturedAt: 100,
      conversation: { id: "gemini:img", platform: "gemini", title: "Cached", url: "https://gemini.google.com/app/img", updatedAt: 100, messageCount: 1 },
      messages: [{
        id: "m1", conversationId: "gemini:img", messageIndex: 0, role: "user",
        content: "![图片](<https://lh3.googleusercontent.com/gg/cached>)",
        preview: "", contentHash: "h1", createdAt: 100, updatedAt: 100,
      }],
    };
    const result = await hydrateCaptureImages(capture, {
      fetcher,
      skipReferences: new Set(["https://lh3.googleusercontent.com/gg/cached"]),
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result).toBe(capture);
  });

  it("resolves ChatGPT sediment:// and file-service:// image pointers via authenticated session endpoints", async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "https://chatgpt.com/api/auth/session") {
        return new Response(JSON.stringify({ accessToken: "tok-123" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "https://chatgpt.com/backend-api/estuary/content?id=file_sediment1") {
        expect((init?.headers as Record<string, string>)?.authorization).toBe("Bearer tok-123");
        return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (url === "https://chatgpt.com/backend-api/files/download/file-legacy2?inline=false") {
        return new Response(JSON.stringify({ status: "success", download_url: "https://files.oaiusercontent.com/legacy2.png" }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://files.oaiusercontent.com/legacy2.png") {
        return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response(null, { status: 404 });
    });
    const capture: ConversationCapture = {
      capturedAt: 200,
      conversation: { id: "chatgpt:math", platform: "chatgpt", title: "复变", url: "https://chatgpt.com/c/math", updatedAt: 200, messageCount: 1 },
      messages: [{
        id: "m1", conversationId: "chatgpt:math", messageIndex: 0, role: "user",
        content: "给我做一下这些题\n\n![图片](<atlas-image:sediment%3A%2F%2Ffile_sediment1>)\n![图片](<atlas-image:file-service%3A%2F%2Ffile-legacy2>)",
        preview: "给我做一下这些题", contentHash: "h1", createdAt: 200, updatedAt: 200,
      }],
    };
    const hydrated = await hydrateCaptureImages(capture, { fetcher });
    expect(hydrated.imageAssets).toHaveLength(1); // identical PNG bytes deduplicated by sha256!
    expect(hydrated.messages[0].content).not.toContain("sediment");
    expect(hydrated.messages[0].content).not.toContain("file-service");
    expect(hydrated.messages[0].content).toContain(`atlas-image:${hydrated.imageAssets![0].id}`);
    expect(hydrated.messages[0].imageSources).toEqual([
      { reference: "file-service://file-legacy2", assetId: hydrated.imageAssets![0].id },
      { reference: "sediment://file_sediment1", assetId: hydrated.imageAssets![0].id },
    ]);
    // Session token fetched only once for the entire batch
    expect(fetcher.mock.calls.filter(([u]) => u === "https://chatgpt.com/api/auth/session")).toHaveLength(1);
  });

  it("uses page-resolved signed URLs for sediment:// pointers and strips transient resolvedImageUrls", async () => {
    const fetcher = vi.fn(async (url: string) => {
      expect(url).toBe("https://sdmntprwestus.oaiusercontent.com/signed-problem.png?sig=ok");
      return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
    });
    const capture: ConversationCapture = {
      capturedAt: 300,
      resolvedImageUrls: {
        "sediment://file_page_signed": "https://sdmntprwestus.oaiusercontent.com/signed-problem.png?sig=ok",
      },
      conversation: { id: "chatgpt:math2", platform: "chatgpt", title: "复变", url: "https://chatgpt.com/c/math2", updatedAt: 300, messageCount: 1 },
      messages: [{
        id: "m1", conversationId: "chatgpt:math2", messageIndex: 0, role: "user",
        content: "![题图](<atlas-image:sediment%3A%2F%2Ffile_page_signed>)",
        preview: "", contentHash: "h1", createdAt: 300, updatedAt: 300,
      }],
    };
    const hydrated = await hydrateCaptureImages(capture, { fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(hydrated.resolvedImageUrls).toBeUndefined();
    expect(hydrated.imageAssets).toHaveLength(1);
    expect(hydrated.messages[0].imageSources).toEqual([
      { reference: "sediment://file_page_signed", assetId: hydrated.imageAssets![0].id },
    ]);
  });
});
