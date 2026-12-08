import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectPage } from "../../shared/project-pages";
import { getDatabase } from "../../storage/db";
import { PreferencesProvider } from "../preferences";
import { ProjectPageViewer } from "./ProjectPageViewer";

beforeEach(async () => {
  localStorage.setItem("atlas-locale", "zh-CN");
  const db = await getDatabase();
  for (const store of ["projectPages", "focusSessions", "conversations", "messages", "sourceVersions"] as const) {
    await db.clear(store);
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("opens the matched source, navigates its conversation, and keeps other citations in the directory", async () => {
  const db = await getDatabase();
  const chatId = "gemini:arch";
  await db.put("conversations", {
    id: chatId,
    platform: "gemini",
    title: "架构演进讨论",
    url: "https://gemini.google.com/app/arch",
    updatedAt: 10,
    messageCount: 5,
    importState: "complete",
    hydrationState: "hydrated",
  });
  const turns = [
    { id: "msg-0", role: "user" as const, content: "最早的需求背景说明。" },
    { id: "msg-1", role: "assistant" as const, content: "上一条：先解释为什么旧方案会卡死。" },
    { id: "msg-2", role: "user" as const, content: "命中依据：我们决定切到路线 A 本地工作区。\n\n\\( z = -1 + \\sqrt{3}i \\)\n\n1. 先同步对话\n2. 再回读网页\n\n![改版截图](<atlas-image:sediment%3A%2F%2Ffile_demo>)" },
    { id: "msg-3", role: "assistant" as const, content: "下一条：本地目录通过 File System Access API 双向同步。" },
    { id: "msg-4", role: "user" as const, content: "更靠后的验收计划。" },
  ];
  for (const [messageIndex, turn] of turns.entries()) {
    await db.put("messages", {
      ...turn,
      conversationId: chatId,
      messageIndex,
      preview: turn.content,
      contentHash: turn.id,
      createdAt: messageIndex + 1,
      updatedAt: messageIndex + 1,
    });
  }
  const page: ProjectPage = {
    id: "workspace:review-v1",
    projectId: "proj-1",
    title: "ClearChat 架构演进回顾",
    filename: "ClearChat-架构演进回顾.html",
    origin: "workspace",
    kind: "custom",
    version: 1,
    html: '<script id="product-data" type="application/json">' + JSON.stringify({
      images: { "images/screenshot.png": "data:image/png;base64,iVBORw0KGgo=" },
      sourceImages: { m0003: ["images/screenshot.png"] },
    }) + "</script>",
    sourceMode: "conversations",
    sourceIds: [chatId],
    covered: [],
    evidence: [
      { id: "m0003", conversationId: chatId, messageId: "msg-2", title: "架构演进讨论", excerpt: "切到路线 A" },
      { id: "m0005", conversationId: chatId, messageId: "msg-4", title: "架构演进讨论", excerpt: "更靠后的验收计划" },
    ],
    createdAt: 100,
    updatedAt: 100,
  };
  await db.put("projectPages", page);

  const onOpenConversation = vi.fn();
  render(
    <PreferencesProvider>
      <ProjectPageViewer
        pageId={page.id}
        onSelectPage={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenConversation={onOpenConversation}
      />
    </PreferencesProvider>,
  );

  const toggle = await screen.findByRole("button", { name: "原文依据" });
  const frame = screen.getByTitle(page.title) as HTMLIFrameElement;
  const openResource = vi.spyOn(window, "open").mockReturnValue(null);
  const url = "https://example.com/guide";
  const dispatchLink = (source: MessageEventSource, destination: string) => {
    window.dispatchEvent(new MessageEvent("message", {
      source, data: { type: "specleaf-external-link", url: destination },
    }));
  };
  dispatchLink(window, url);
  dispatchLink(frame.contentWindow!, "javascript:invalid");
  expect(openResource).not.toHaveBeenCalled();
  dispatchLink(frame.contentWindow!, url);
  expect(openResource).toHaveBeenCalledExactlyOnceWith(url, "_blank", "noopener,noreferrer");
  fireEvent.click(toggle);

  const drawer = await screen.findByRole("complementary", { name: "原对话依据" });
  expect(await within(drawer).findByText("上一条：先解释为什么旧方案会卡死。")).toBeVisible();
  expect(within(drawer).getByText("命中依据：我们决定切到路线 A 本地工作区。")).toBeVisible();
  expect(within(drawer).getByText("先同步对话")).toBeVisible();
  await waitFor(() => expect(drawer.querySelector(".katex")).not.toBeNull());
  expect(within(drawer).getByText("下一条：本地目录通过 File System Access API 双向同步。")).toBeVisible();
  expect(await within(drawer).findByRole("img", { name: "改版截图" })).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgo=");

  fireEvent.click(within(drawer).getByRole("button", { name: /展开前文/ }));
  expect(within(drawer).getByText("最早的需求背景说明。")).toBeVisible();

  fireEvent.click(within(drawer).getByRole("button", { name: /展开后文/ }));
  expect(within(drawer).getByText("更靠后的验收计划。")).toBeVisible();

  fireEvent.click(within(drawer).getByRole("button", { name: "下一条消息" }));
  expect(drawer.querySelector('[aria-current="location"]')).toHaveTextContent("本地目录通过");
  expect(within(drawer).getByText("命中依据 · m0003")).toBeVisible();
  fireEvent.click(within(drawer).getByText("来源目录"));
  fireEvent.change(within(drawer).getByLabelText("选择依据"), { target: { value: "m0005" } });
  await waitFor(() => expect(within(drawer).getByText("命中依据 · m0005")).toBeVisible());
  expect(within(drawer).getByText("命中依据 · m0005")).toBeVisible();

  fireEvent.click(within(drawer).getByRole("button", { name: "在原文阅读器中打开完整对话" }));
  expect(onOpenConversation).toHaveBeenCalledWith(chatId, "msg-4");
});
