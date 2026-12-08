import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { downloadFile } from "../../export/download-file";
import type { Conversation, ConversationMessage } from "../../shared/types";
import { previewAgentMarkdown } from "../../storage/agent-markdown";
import { getDatabase } from "../../storage/db";
import { PreferencesProvider } from "../preferences";
import { ReviewHome } from "./ReviewHome";

vi.mock("../../export/download-file", () => ({ downloadFile: vi.fn() }));
afterEach(cleanup);

it("creates a local project from the selected conversations without starting a model task", async () => {
  localStorage.setItem("atlas-locale", "en");
  const conversation: Conversation = { id: "picked", platform: "claude", title: "Platform decision", url: "", updatedAt: 1,
    messageCount: 1, hydrationState: "hydrated", importState: "complete" };
  const db = await getDatabase();
  await db.put("conversations", conversation);
  const onProjectCreated = vi.fn();
  render(<PreferencesProvider><ReviewHome sessions={[]} conversations={[conversation]} importJob={null} importSource="zip"
    selectedIds={new Set([conversation.id])} onSelectedIds={vi.fn()} onReadConversation={vi.fn()} onSession={vi.fn()}
    onProjectCreated={onProjectCreated} onProjectsChanged={async () => undefined} onScan={vi.fn()} onHydrate={vi.fn()}
    onZip={vi.fn()} onPause={vi.fn()} onResumeImport={vi.fn()} onConnect={vi.fn()} onPrioritize={vi.fn()} /></PreferencesProvider>);
  expect(screen.getByRole("searchbox", { name: "Search projects, pages, or chats" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Library" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Sync check" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Create project from 1 conversations" }));
  const dialog = screen.getByRole("dialog", { name: "New project" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Project name" }), { target: { value: "Local Wiki" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
  await waitFor(() => expect(onProjectCreated).toHaveBeenCalledOnce());
  const project = onProjectCreated.mock.calls[0][0];
  expect(await db.get("focusSessions", project.id)).toMatchObject({ title: "Local Wiki", sections: [], sidecarConversationIds: [conversation.id] });
  expect(await db.get("canvases", project.canvasId)).toMatchObject({ sourceConversationIds: [conversation.id] });
});

it("exports the homepage selection into a new project and resolves the downloaded message references there", async () => {
  localStorage.setItem("atlas-locale", "en");
  const conversation: Conversation = { id: "home-agent-source", platform: "gemini", title: "Shipping discussion", url: "", updatedAt: 1,
    messageCount: 1, hydrationState: "hydrated", importState: "complete" };
  const message: ConversationMessage = { id: "home-agent-message", conversationId: conversation.id, role: "user", messageIndex: 0,
    content: "We agreed to ship on Friday.", preview: "Friday", contentHash: "home-agent-hash", createdAt: 1, updatedAt: 1 };
  const db = await getDatabase();
  await db.put("conversations", conversation);
  await db.put("messages", message);
  const onSession = vi.fn();
  const onProjectsChanged = vi.fn(async () => undefined);
  const props = { sessions: [], conversations: [conversation], importJob: null, importSource: "zip" as const,
    onSelectedIds: vi.fn(), onReadConversation: vi.fn(), onSession, onProjectCreated: vi.fn(), onProjectsChanged, onScan: vi.fn(), onHydrate: vi.fn(),
    onZip: vi.fn(), onPause: vi.fn(), onResumeImport: vi.fn(), onConnect: vi.fn(), onPrioritize: vi.fn() };
  const page = render(<PreferencesProvider><ReviewHome {...props} selectedIds={new Set()}/></PreferencesProvider>);
  expect(screen.queryByRole("button", { name: "Export for agent" })).not.toBeInTheDocument();
  page.rerender(<PreferencesProvider><ReviewHome {...props} selectedIds={new Set([conversation.id])}/></PreferencesProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Export for agent" }));
  const dialog = screen.getByRole("dialog", { name: "Export for an agent" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Project name" }), { target: { value: "Agent shipping project" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Download conversation Markdown" }));
  const openProject = await within(dialog).findByRole("button", { name: "Open project" });
  expect(within(dialog).getByRole("button", { name: "Copy prompt for agent" })).toBeVisible();
  fireEvent.click(openProject);
  const [projectId] = onSession.mock.calls[0];
  const project = (await db.get("focusSessions", projectId))!;
  expect(project).toMatchObject({ title: "Agent shipping project", sidecarConversationIds: [conversation.id] });
  expect(onProjectsChanged).toHaveBeenCalledOnce();
  expect(downloadFile).toHaveBeenCalledWith(expect.stringContaining(message.content), "Agent-shipping-project-sources.md", "text/markdown;charset=utf-8");
  const markdown = vi.mocked(downloadFile).mock.calls[0][0];
  const marker = markdown.trimEnd().split("\n").at(-1);
  const summary = `Shipping on Friday. [Decision](Agent-shipping-project-sources.md#m0001)\n\n${marker}\n`;
  expect(await previewAgentMarkdown(project, summary, "Shipping notes.md")).toMatchObject({
    handoffFound: true, evidence: [{ messageId: message.id }], sections: [{ title: "Shipping notes" }],
  });
});
