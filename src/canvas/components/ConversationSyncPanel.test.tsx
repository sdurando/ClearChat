import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AUTO_SYNC_KEY, AUTO_SYNC_SCOPE_KEY, SYNC_ACTIVITY_KEY, type SyncActivity } from "../../shared/conversation-sync";
import type { AtlasMessage } from "../../shared/messages";
import { ConversationSyncPanel } from "./ConversationSyncPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows an update and lets the user sync it or enable automatic sync in the workbench", async () => {
  const item: SyncActivity = { id: "chat-thread", platform: "chatgpt", title: "Saved chat", url: "https://chatgpt.com/c/chat-thread", change: "updated", status: "pending", at: 1 };
  const listener = vi.fn<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
  const set = vi.fn(async (value: Record<string, unknown>) => listener({ [AUTO_SYNC_KEY]: { newValue: value[AUTO_SYNC_KEY] } }, "local"));
  const sendMessage = vi.fn(async (request: AtlasMessage) => request.type === "ATLAS_CHECK_OPEN_SYNC" ? { ok: true, open: 1, connected: 1 } : { ok: true });
  vi.stubGlobal("chrome", { runtime: { id: "sp-leaf", sendMessage }, storage: {
    onChanged: { addListener: (handler: typeof listener) => listener.mockImplementation(handler), removeListener: vi.fn() },
    local: { get: async () => ({ [SYNC_ACTIVITY_KEY]: [item], [AUTO_SYNC_KEY]: false }), set },
  } });
  const onExport = vi.fn();
  render(<ConversationSyncPanel zh={false} onExport={onExport}/>);
  const row = await screen.findByRole("listitem");
  expect(within(row).getByText("Updated")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Auto-sync" })).toHaveAttribute("aria-checked", "false");
  fireEvent.click(within(row).getByRole("button", { name: "Sync Saved chat" }));
  expect(sendMessage).toHaveBeenCalledWith({ type: "ATLAS_SYNC_DETECTED", conversationId: item.id });
  act(() => listener({ [SYNC_ACTIVITY_KEY]: { newValue: [{ ...item, status: "synced" }] } }, "local"));
  expect(within(row).getByText("Synced")).toBeVisible();
  fireEvent.click(screen.getByRole("switch", { name: "Auto-sync" }));
  await waitFor(() => expect(set).toHaveBeenCalledWith({ [AUTO_SYNC_KEY]: true }));
  await waitFor(() => expect(sendMessage.mock.calls.filter(([request]) => request.type === "ATLAS_CHECK_OPEN_SYNC")).toHaveLength(2));
  expect(screen.getByRole("switch", { name: "Auto-sync" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByRole("button", { name: "Export for an agent" }));
  expect(onExport).toHaveBeenCalledOnce();
});

it("shows exact message counts, supports batch sync all, and switches auto-sync scope", async () => {
  const items: SyncActivity[] = [
    { id: "chat-1", platform: "chatgpt", title: "New chat", url: "https://chatgpt.com/c/1", change: "imported", status: "pending", at: 2, messageCount: 6 },
    { id: "chat-2", platform: "gemini", title: "Active chat", url: "https://gemini.google.com/app/2", change: "updated", status: "pending", at: 1, addedCount: 4 },
  ];
  const set = vi.fn(async () => undefined);
  const sendMessage = vi.fn(async (request: AtlasMessage) => request.type === "ATLAS_CHECK_OPEN_SYNC" ? { ok: true, open: 2, connected: 2 } : { ok: true });
  vi.stubGlobal("chrome", { runtime: { id: "sp-leaf", sendMessage }, storage: {
    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    local: { get: async () => ({ [SYNC_ACTIVITY_KEY]: items, [AUTO_SYNC_KEY]: true, [AUTO_SYNC_SCOPE_KEY]: "linked" }), set },
  } });
  render(<ConversationSyncPanel zh={true} />);
  expect(await screen.findByText("新对话 · 6 条")).toBeVisible();
  expect(screen.getByText("+4 条消息")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "全部同步" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "ATLAS_SYNC_DETECTED", conversationId: "chat-1" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "ATLAS_SYNC_DETECTED", conversationId: "chat-2" }));
  fireEvent.click(screen.getByRole("button", { name: "全部对话" }));
  await waitFor(() => expect(set).toHaveBeenCalledWith({ [AUTO_SYNC_SCOPE_KEY]: "all" }));
});
