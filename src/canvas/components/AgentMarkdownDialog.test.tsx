import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Conversation, ConversationMessage } from "../../shared/types";
import { exportAgentMarkdown, previewAgentMarkdown } from "../../storage/agent-markdown";
import { getDatabase } from "../../storage/db";
import { createLivingProject } from "../../storage/focus-sessions";
import { saveAgentMarkdown, saveManualWikiChapter } from "../../storage/sidecar-projects";
import { PreferencesProvider } from "../preferences";
import { AgentMarkdownDialog } from "./AgentMarkdownDialog";
import { FocusWorkspace } from "./FocusWorkspace";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("imports a continuous Markdown document, preserves its sources and replaces it as a new version", async () => {
  localStorage.setItem("atlas-locale", "en");
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
  const conversation: Conversation = { id: "markdown-source", title: "Release discussion", platform: "claude", url: "", updatedAt: 1,
    messageCount: 1, importState: "complete", hydrationState: "hydrated" };
  const message: ConversationMessage = { id: "markdown-message", conversationId: conversation.id, role: "user", messageIndex: 0,
    content: "We agreed to release on Friday.", preview: "Friday", contentHash: "before", createdAt: 1, updatedAt: 1 };
  const db = await getDatabase();
  await db.put("conversations", conversation);
  await db.put("messages", message);
  const empty = await createLivingProject("Import project", "", "en", [conversation.id]);
  const project = await saveManualWikiChapter(empty, undefined, "My existing chapter", "Keep this edit.", false);
  const original = await exportAgentMarkdown(project, [conversation.id], false);
  expect(original).toMatch(/^# ClearChat\n/u);
  const marker = original.trimEnd().split("\n").at(-1)!;
  expect(marker).toMatch(/^<!-- chatatlas-handoff:v1 [\w-]+ -->$/u);
  await db.put("messages", { ...message, content: "Later changed to Monday.", contentHash: "after", updatedAt: 2 });
  const body = ["# Project summary", "## Release decision", "### Details", "**Earlier discussion** [Background](atlas-sources.md#m0001) We agreed to release on Friday. [Question](atlas-sources.md#m0001) · [Answer](atlas-sources.md#m0001) ·", "", "| Decision | Citation |", "| --- | --- |",
    "| Friday | [Original decision](atlas-sources.md#m0001) |", "", "## Open questions", "```text", "# Inside a code block", "```",
    "", "[Unknown](atlas-sources.md#m9999)"].join("\n");
  const summary = `${body}\n\n${marker}\n`;
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const saved = vi.fn();
  render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onSaved={saved} onClose={vi.fn()} /></PreferencesProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Import Markdown" }));
  const dialog = await screen.findByRole("dialog", { name: "Import Markdown" });
  const file = Object.assign(new File([summary], "summary.md", { type: "text/markdown" }), { text: async () => summary });
  fireEvent.change(within(dialog).getByLabelText("Choose the Markdown written by your agent"), { target: { files: [file] } });
  expect(await within(dialog).findByText(/1 source citation/)).toBeVisible();
  expect(within(dialog).getByText("Unresolved citations · m9999")).toBeVisible();
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Add to workspace" }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  await screen.findByRole("heading", { name: "Release decision", level: 2 });
  expect(screen.getByRole("heading", { name: "Details", level: 3 })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Open questions" })).toBeVisible();
  const navigation = screen.getByRole("navigation", { name: "Project navigation" });
  const article = screen.getByRole("article", { name: "Project document" });
  expect(document.querySelector(".focus-reader-crumb")).not.toBeInTheDocument();
  expect(within(article).getByRole("button", { name: "Review evidence" }).closest(".wiki-chapter-toolbar")).toBeInTheDocument();
  expect(within(article).queryByRole("heading", { name: "Document body" })).not.toBeInTheDocument();
  expect(within(navigation).getByRole("button", { name: conversation.title })).toBeVisible();
  expect(within(navigation).queryByRole("tab")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Question" }).closest("p")).not.toHaveTextContent("·");
  expect(within(await screen.findByRole("navigation", { name: "Document navigation" })).getByRole("button", { name: "Open questions" })).toBeInTheDocument();
  expect(screen.getByRole("table")).toBeVisible();
  const question = screen.getByRole("link", { name: "Question" });
  const answer = screen.getByRole("link", { name: "Answer" });
  const tableLink = screen.getByRole("link", { name: "Original decision" });
  fireEvent.click(tableLink);
  const source = await screen.findByLabelText("Original evidence");
  expect(await within(source).findByText("We agreed to release on Friday.")).toBeVisible();
  expect(tableLink).toHaveAttribute("data-active-citation", "true");
  expect([...highlights.get("atlas-document-citation") ?? []].map(range => range.toString())).toEqual(["Friday"]);
  fireEvent.click(within(source).getByRole("button", { name: "Previous claim" }));
  expect(answer).toHaveAttribute("data-active-citation", "true");
  expect(question).not.toHaveAttribute("data-active-citation");
  expect(tableLink).not.toHaveAttribute("data-active-citation");
  expect([...highlights.get("atlas-document-citation") ?? []].map(range => range.toString())).toEqual(["We agreed to release on Friday."]);
  expect(within(source).getByRole("banner").querySelector(".workspace-source-position")).toHaveTextContent("3 of 4");
  expect(source.querySelector(".md-ev-msg.is-hit")).toHaveTextContent("We agreed to release on Friday.");
  expect(source.querySelector(".workspace-source-claim-anchor")).toHaveTextContent("We agreed to release on Friday.");
  expect(source.querySelector(".workspace-source-claim-anchor")).not.toHaveTextContent("Earlier discussion");
  expect(screen.queryByText("Later changed to Monday.")).not.toBeInTheDocument();
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const version = saved.mock.calls.at(-1)?.[0];
  expect((await db.get("focusSessions", version.id))?.sections.map(chapter => chapter.title)).toEqual(["My existing chapter", "Project summary"]);
  const draft = await previewAgentMarkdown(version, summary, "summary.md");
  expect((await saveAgentMarkdown(version, draft, false)).id).toBe(version.id);
  expect(await previewAgentMarkdown(version, `\uFEFF${marker}\r\n\r\n${body.replaceAll("\n", "\r\n")}`, "legacy.md"))
    .toMatchObject({ handoffFound: true, evidence: [{ messageId: message.id }] });
  expect(await previewAgentMarkdown(version, `${body}\n\n\`\`\`text\n${marker}\n`, "fenced.md"))
    .toMatchObject({ handoffFound: false, evidence: [], unresolved: ["m0001", "m9999"] });
  expect(await previewAgentMarkdown(version, `<!-- chatatlas-handoff:v1 another-export -->\n\n${summary}`, "ambiguous.md"))
    .toMatchObject({ handoffFound: false, evidence: [] });
  const another = await createLivingProject("Unrelated", "", "en");
  expect(await previewAgentMarkdown(another, summary, "summary.md")).toMatchObject({ evidence: [], unresolved: ["m0001", "m9999"] });
  const moreActions = screen.queryByRole("button", { name: /More/i });
  if (moreActions) fireEvent.click(moreActions);
  expect(screen.queryByRole("button", { name: "Update MD" })).not.toBeInTheDocument();
  const originalHref = tableLink.getAttribute("href");
  const revised = `# Revised summary\n\nWe agreed to release on Friday. [Original decision](${originalHref})`;
  const replacement = Object.assign(new File([revised], "revised.md"), { text: async () => revised });
  const updatedResult = vi.fn();
  render(<PreferencesProvider><AgentMarkdownDialog project={version} updating zh={false} onClose={vi.fn()} onImport={async nextDraft => {
    updatedResult(await saveAgentMarkdown(version, nextDraft, false));
  }} /></PreferencesProvider>);
  const updateDialog = await screen.findByRole("dialog", { name: "Update MD" });
  expect(within(updateDialog).getByRole("button", { name: "Copy current document" })).toBeVisible();
  fireEvent.change(within(updateDialog).getByLabelText("Choose the Markdown written by your agent"), { target: { files: [replacement] } });
  expect(await within(updateDialog).findByText(/Confirm to update the current project document/)).toBeVisible();
  fireEvent.click(within(updateDialog).getByRole("button", { name: "Update document" }));
  await waitFor(() => expect(updatedResult).toHaveBeenCalledOnce());
  const updated = updatedResult.mock.calls[0][0];
  expect(updated.previousSessionId).toBe(version.id);
  expect(updated.sections.find((item: { title: string; body: string }) => item.title === "Revised summary")?.body).toContain(originalHref!);
  expect(updated.sections.find((item: { title: string; body: string }) => item.title === "My existing chapter")?.body).toContain("Keep this edit.");
  expect((await db.get("focusSessions", version.id))?.sections[1].body).toContain("Release decision");
  expect(fetch).not.toHaveBeenCalled();
});
