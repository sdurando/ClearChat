import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import docProfiles from "../../skills/clearchat-summarize/references/doc-profiles.md?raw";
import docProfilesEn from "../../skills/clearchat-summarize/references/doc-profiles.en.md?raw";
import mdAuditScript from "../../skills/clearchat-summarize/scripts/md-audit.mjs?raw";
import visualPatterns from "../../skills/clearchat-interactive-page/references/visual-patterns.md?raw";
import interactiveBlocks from "../../skills/clearchat-interactive-page/references/interactive-blocks.md?raw";
import reviewTemplates from "../../skills/clearchat-interactive-page/references/review-templates.md?raw";
import reviewTemplatesEn from "../../skills/clearchat-interactive-page/references/review-templates.en.md?raw";
import interactiveSkillEn from "../../skills/clearchat-interactive-page/SKILL.en.md?raw";
import reviewShell from "../../skills/clearchat-interactive-page/assets/review.html?raw";
import productShell from "../../skills/clearchat-interactive-page/assets/product.html?raw";
import componentStyles from "../../skills/clearchat-interactive-page/assets/components.css?raw";
import componentScript from "../../skills/clearchat-interactive-page/assets/components.js?raw";
import componentPreview from "../../skills/clearchat-interactive-page/assets/component-preview.html?raw";
import readingFonts from "../../skills/clearchat-interactive-page/assets/reading-fonts.css?raw";
import reviewBuilder from "../../skills/clearchat-interactive-page/scripts/build-review.mjs?raw";
import { WORKSPACE_HTML_LIMIT, WORKSPACE_PROGRESS_FILENAME, LOCAL_WORKSPACE_SIGNAL,
  buildWorkspaceCombinedPrompt, buildWorkspacePagePrompt, buildWorkspaceProgressPrompt, type WorkspaceRootRecord } from "../shared/local-workspace";
import { projectIdentity } from "../shared/project-continuation";
import type { ProjectPage } from "../shared/project-pages";
import { getDatabase } from "./db";
import { createLivingProject } from "./focus-sessions";
import { createLocalWorkspace, createWorkspaceRootStore } from "./local-workspace";
import { listProjectPages } from "./project-pages";
import { saveAgentMarkdown, saveProjectMarkdownText } from "./sidecar-projects";

let time = 1_800_000_000_000;
const summarizeAssets = {
  "references/doc-profiles.md": docProfiles,
  "references/doc-profiles.en.md": docProfilesEn,
  "scripts/md-audit.mjs": mdAuditScript,
};
const pageAssets = {
  "SKILL.en.md": interactiveSkillEn,
  "references/visual-patterns.md": visualPatterns,
  "references/interactive-blocks.md": interactiveBlocks,
  "references/review-templates.md": reviewTemplates,
  "references/review-templates.en.md": reviewTemplatesEn,
  "assets/review.html": reviewShell,
  "assets/product.html": productShell,
  "assets/components.css": componentStyles,
  "assets/components.js": componentScript,
  "assets/component-preview.html": componentPreview,
  "assets/reading-fonts.css": readingFonts,
  "scripts/build-review.mjs": reviewBuilder,
};
const missing = (): never => { throw new DOMException("Missing entry", "NotFoundError"); };
class MemoryFile {
  readonly kind = "file";
  modified = ++time;
  writes = 0;
  content: BlobPart = "";
  constructor(readonly name: string) {}
  async getFile() { return new File([this.content], this.name, { lastModified: this.modified }); }
  async createWritable() {
    let value: BlobPart = "";
    return {
      write: async (next: BlobPart) => { value = next; },
      close: async () => { this.put(value); },
      abort: async () => {},
    };
  }
  put(content: BlobPart) { this.content = content; this.modified = ++time; this.writes++; }
}
class MemoryDirectory {
  readonly kind = "directory";
  readonly children = new Map<string, MemoryDirectory | MemoryFile>();
  permission: PermissionState = "granted";
  asked = 0;
  constructor(readonly name: string) {}
  async queryPermission() { return this.permission; }
  async requestPermission(options: { mode: string }) {
    expect(options).toEqual({ mode: "readwrite" });
    this.asked++;
    this.permission = "granted";
    return this.permission;
  }
  async isSameEntry(other: unknown) { return other === this; }
  async *entries() { yield* this.children.entries(); }
  async removeEntry(name: string) {
    if (!this.children.delete(name)) missing();
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const existing = this.children.get(name);
    if (existing instanceof MemoryDirectory) return existing;
    if (existing) throw new DOMException("Wrong entry kind", "TypeMismatchError");
    if (!options?.create) return missing();
    const dir = new MemoryDirectory(name);
    this.children.set(name, dir);
    return dir;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const existing = this.children.get(name);
    if (existing instanceof MemoryFile) return existing;
    if (existing) throw new DOMException("Wrong entry kind", "TypeMismatchError");
    if (!options?.create) return missing();
    const file = new MemoryFile(name);
    this.children.set(name, file);
    return file;
  }
  async dir(path: string) {
    return path.split("/").reduce(async (directory, name) => (await directory).getDirectoryHandle(name), Promise.resolve(this as MemoryDirectory));
  }
  async file(path: string, create = false) {
    const parts = path.split("/");
    const filename = parts.pop()!;
    return (parts.length ? await this.dir(parts.join("/")) : this).getFileHandle(filename, { create });
  }
  async read(path: string) { return (await (await this.file(path)).getFile()).text(); }
}

function setup() {
  const root = new MemoryDirectory("ClearChat");
  let stored: WorkspaceRootRecord | undefined;
  const pickDirectory = vi.fn(async () => root as unknown as FileSystemDirectoryHandle);
  const rootStore = { read: async () => stored, write: async (value?: WorkspaceRootRecord) => { stored = value; } };
  const signal = vi.fn(async () => {});
  vi.stubGlobal("chrome", { storage: { local: { set: signal } } });
  const workspace = createLocalWorkspace({ pickDirectory, rootStore });
  return { workspace, root, signal, pickDirectory, rootStore };
}

async function seed(withDocument = false) {
  const db = await getDatabase();
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const [index, id] of ids.entries()) await db.put("conversations", {
    id, title: ["研究与图示", "Unchanged chat", "Private chat"][index], platform: index === 0 ? "claude" : "chatgpt",
    url: "", messageCount: 1, updatedAt: time + index, importState: "complete", hydrationState: "hydrated",
  });
  async function save(conversationId: string, messageIndex: number, content: string) {
    const now = Date.now();
    await db.put("messages", { id: conversationId + "-" + messageIndex, conversationId, messageIndex, role: "assistant",
      content, preview: content, contentHash: content, createdAt: now, updatedAt: now });
  }
  await save(ids[0], 0, "An original claim.");
  await save(ids[1], 0, "A second conversation.");
  await save(ids[2], 0, "Outside the project.");
  const empty = await createLivingProject("Research project", "Preserve the reasoning", "en", ids.slice(0, 2));
  const project = withDocument ? await saveProjectMarkdownText(empty, "Progress", "Browser baseline.", false) : empty;
  return { db, ids, save, project, projectId: projectIdentity(project) };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("selects a user-authorized directory, mirrors skills, preserves other guide text and unbinds without deleting files", async () => {
  const { workspace, root, signal, pickDirectory, rootStore } = setup();
  (await root.file("AGENTS.md", true)).put("# User guide\n\nPersonal instructions.\n");
  expect(await workspace.getWorkspaceRootStatus()).toEqual({ state: "unconfigured" });
  expect(await workspace.pickWorkspaceRoot()).toEqual({ state: "ready", name: "ClearChat" });
  expect(pickDirectory).toHaveBeenCalledWith({ id: "specleaf-workspace", mode: "readwrite", startIn: "documents" });
  expect(await rootStore.read()).toMatchObject({ id: "root", name: "ClearChat", handle: root });
  expect(await root.read("AGENTS.md")).toContain("Personal instructions.");
  expect(await root.read("AGENTS.md")).toContain("clearchat-interactive-page");
  for (const path of ["clearchat-summarize/SKILL.md", "clearchat-summarize/SKILL.en.md", "clearchat-summarize/references/project-update.md", "clearchat-interactive-page/SKILL.md"]) {
    expect(await root.read(".agents/skills/" + path)).toBe(await root.read(".claude/skills/" + path));
  }
  const skill = await root.file(".agents/skills/clearchat-summarize/SKILL.md");
  await workspace.pickWorkspaceRoot();
  expect(skill.writes).toBe(1);
  for (const mirror of [".agents", ".claude"]) {
    for (const [name, contents] of Object.entries(summarizeAssets)) {
      const path = mirror + "/skills/clearchat-summarize/" + name;
      expect(await root.read(path)).toBe(contents);
      expect((await root.file(path)).writes).toBe(1);
    }
    for (const [name, contents] of Object.entries(pageAssets)) {
      const path = mirror + "/skills/clearchat-interactive-page/" + name;
      expect(await root.read(path)).toBe(contents);
      expect((await root.file(path)).writes).toBe(1);
    }
  }
  root.permission = "prompt";
  expect(await workspace.getWorkspaceRootStatus()).toEqual({ state: "needs_permission", name: "ClearChat" });
  expect(await workspace.ensureWorkspacePermission()).toEqual({ state: "ready", name: "ClearChat" });
  expect(root.asked).toBe(1);
  await workspace.clearWorkspaceRoot();
  expect(await workspace.getWorkspaceRootStatus()).toEqual({ state: "unconfigured" });
  expect(await root.read("AGENTS.md")).toContain("Personal instructions.");
  expect(signal).toHaveBeenCalledWith({ [LOCAL_WORKSPACE_SIGNAL]: expect.objectContaining({ updatedAt: expect.any(Number) }) });
});

it("restores missing and updates stale template assets in existing workspace mirrors on project sync", async () => {
  const { workspace, root } = setup();
  const { project } = await seed();
  await workspace.pickWorkspaceRoot();
  const referenceDir = "skills/clearchat-interactive-page";
  const agentsRef = await root.dir(".agents/" + referenceDir);
  const claudeRef = await root.dir(".claude/" + referenceDir);
  for (const name of Object.keys(pageAssets)) {
    const parts = name.split("/");
    const file = parts.pop()!;
    const directory = parts.length ? await agentsRef.dir(parts.join("/")) : agentsRef;
    directory.children.delete(file);
    (await claudeRef.file(name)).put("Old guide");
  }

  await workspace.syncProjectWorkspace(project, { zh: false });
  for (const [name, contents] of Object.entries(pageAssets)) {
    expect(await agentsRef.read(name)).toBe(contents);
    expect(await claudeRef.read(name)).toBe(contents);
  }
});

it("writes scoped incremental conversation Markdown and real images with stable filenames, aliases and snapshots", async () => {
  const { workspace, root } = setup();
  const { db, ids, save, project, projectId } = await seed();
  await db.put("imageAssets", { id: "local-png", dataUrl: "data:image/png;base64,AQID" });
  await save(ids[0], 0, "An original claim.\n\n![Figure](<atlas-image:sediment%3A%2F%2Ffile_demo>)");
  const original = (await db.get("messages", ids[0] + "-0"))!;
  await db.put("messages", { ...original, imageSources: [{ reference: "sediment://file_demo", assetId: "local-png" }] });
  expect(await workspace.countWorkspaceUnsyncedMessages(project)).toBe(2);
  await workspace.pickWorkspaceRoot();
  const sync = await workspace.syncProjectWorkspace(project, { zh: false });
  expect(sync.folderRelativePath).toBe("projects/Research-project");
  expect(sync).toMatchObject({ conversationsWritten: 2, newMessagesCount: 2, imagesExported: 1, documentUpdated: false });
  const projectDir = await root.dir(sync.folderRelativePath);
  const state = JSON.parse(await projectDir.read("state.json"));
  expect(state).toMatchObject({ projectId, handoffMarker: expect.stringMatching(/^<!-- chatatlas-handoff:v1 workspace-/u),
    conversations: [{ added: ["m0001"] }, { added: ["m0002"] }] });
  const chats = await projectDir.dir("conversations"), first = state.conversations[0].filename, second = state.conversations[1].filename;
  const fileText = await chats.read(first);
  expect(fileText).toContain("### m0001");
  expect(fileText).toContain("An original claim.");
  expect(fileText).toContain(state.handoffMarker);
  const image = /images\/([\w.-]+\.png)/u.exec(fileText)![1];
  expect(Array.from(new Uint8Array(await (await (await chats.file("images/" + image)).getFile()).arrayBuffer()))).toEqual([1, 2, 3]);
  expect(await chats.read("index.md")).not.toContain("Private chat");
  expect((await db.get("agentMarkdownHandoffs", state.handoffId))?.sources[0]).toMatchObject({ filename: first, aliases: ["m0001"] });
  expect(await workspace.countWorkspaceUnsyncedMessages(project)).toBe(0);
  (await projectDir.file("Notes.html", true)).put("<title>Initial notes</title>\n" + state.handoffMarker);
  await workspace.syncProjectWorkspace(project, { zh: false });

  await save(ids[0], 0, "Edited claim.");
  await save(ids[0], 1, "A new point.");
  expect(await workspace.countWorkspaceUnsyncedMessages(project)).toBe(2);
  const changed = await workspace.syncProjectWorkspace(project, { zh: false });
  expect(changed).toMatchObject({ conversationsWritten: 1, newMessagesCount: 1, imagesExported: 0, folderRelativePath: sync.folderRelativePath });
  expect((await chats.file(second)).writes).toBe(1);
  const current = JSON.parse(await projectDir.read("state.json"));
  expect(current.conversations[0]).toMatchObject({ filename: first, edited: ["m0001"], added: ["m0003"] });
  expect(await chats.read("index.md")).toMatch(/Added.*#m0003.*Edited.*#m0001/u);
  expect(await workspace.syncProjectWorkspace(project, { zh: false })).toMatchObject({
    conversationsWritten: 0, newMessagesCount: 1, editedMessagesCount: 1, imagesExported: 0,
  });
  const renamed = await saveProjectMarkdownText({ ...project, title: "Renamed project" }, "Progress", "Project renamed.", false);
  await db.put("focusSessions", { ...renamed, title: "Renamed project" });
  expect((await workspace.syncProjectWorkspace({ ...renamed, title: "Renamed project" }, { zh: false })).folderRelativePath).toBe(sync.folderRelativePath);
});

it.each(["Markdown", "HTML"])("keeps all pending message deltas until a %s revision consumes the matching export", async format => {
  const { workspace, root } = setup();
  const { db, ids, save, project, projectId } = await seed();
  await save(ids[0], 1, "Original branch.");
  await workspace.pickWorkspaceRoot();
  const first = await workspace.syncProjectWorkspace(project, { zh: true });
  const dir = await root.dir(first.folderRelativePath);
  const initial = JSON.parse(await dir.read("state.json"));
  const record = await db.get("localWorkspaces", projectId);
  if (!record || !("covered" in record)) throw new Error("Missing workspace project");
  // Legacy records use their disk snapshot as the starting consumed baseline.
  delete record.consumedCovered;
  delete record.lastConsumedAt;
  await db.put("localWorkspaces", record);
  await save(ids[0], 0, "Edited branch point.");
  await db.delete("messages", ids[0] + "-1");
  await save(ids[0], 2, "Replacement branch.");
  expect(await workspace.countWorkspaceUnsyncedMessages(project)).toBe(3);
  const delta = { newMessagesCount: 1, editedMessagesCount: 1, removedMessagesCount: 1, totalMessagesCount: 3 };
  expect(await workspace.syncProjectWorkspace(project, { zh: true })).toMatchObject(delta);
  expect(await workspace.syncProjectWorkspace(project, { zh: true })).toMatchObject(delta);
  const pending = JSON.parse(await dir.read("state.json"));
  expect(pending.conversations[0]).toMatchObject({
    added: ["m0004"], edited: [initial.conversations[0].added[0]], removed: [initial.conversations[0].added[1]],
  });
  const chats = await dir.dir("conversations");
  expect(await chats.read("index.md")).toContain("移除 m0002");
  expect(await chats.read("index.md")).not.toContain("#m0002");

  const output = await dir.file(format === "Markdown" ? WORKSPACE_PROGRESS_FILENAME : "Review.html", true);
  const body = format === "Markdown" ? "# Revised\n\nUpdated from the exported branch." : "<title>Updated review</title>";
  output.put(body + "\n\n" + pending.handoffMarker);
  await save(ids[0], 3, "Arrived after the Agent read the project.");
  const remaining = { newMessagesCount: 1, editedMessagesCount: 0, removedMessagesCount: 0, totalMessagesCount: 4 };
  expect(await workspace.syncProjectWorkspace(project, { zh: true })).toMatchObject(remaining);
  output.put(body + "\n\n" + pending.handoffMarker); // Same bytes with a newer mtime.
  expect(await workspace.syncProjectWorkspace(project, { zh: true })).toMatchObject(remaining);

  const latest = JSON.parse(await dir.read("state.json"));
  output.put(body + "\n\nUpdated again.\n\n" + latest.handoffMarker);
  expect(await workspace.syncProjectWorkspace(project, { zh: true })).toMatchObject({ ...remaining, newMessagesCount: 0 });
  expect(await db.get("localWorkspaces", projectId)).toMatchObject({ consumedCovered: latest.covered });
});

it("orders sources by time, keeps stable filenames, reports empty chats, and removes orphan Markdown only", async () => {
  const { workspace, root } = setup();
  const { db, ids, project } = await seed();
  const guid = crypto.randomUUID();
  await db.put("conversations", { id: guid, platform: "gemini", title: "Empty chat", updatedAt: 500, url: "", messageCount: 0 });
  const newer = { ...project, sidecarConversationIds: [ids[0], ids[1], guid], updatedAt: project.updatedAt + 1 };
  await db.put("focusSessions", newer);
  const second = (await db.get("messages", ids[1] + "-0"))!;
  await db.put("messages", { ...second, sourceCreatedAt: 1000 });
  await workspace.pickWorkspaceRoot();
  const first = await workspace.syncProjectWorkspace(newer, { zh: false });
  expect(first).toMatchObject({
    newMessagesCount: 2, totalMessagesCount: 2,
    addedConversations: [{ platform: "chatgpt", messageCount: 1 }, { platform: "claude", messageCount: 1 }],
    emptyConversations: [{ id: guid, title: "Empty chat", platform: "gemini" }],
  });
  const dir = await root.dir(first.folderRelativePath);
  const state = JSON.parse(await dir.read("state.json"));
  const chats = await dir.dir("conversations");
  const [chatgpt, claude] = state.conversations;
  expect(chatgpt).toMatchObject({ platformName: "ChatGPT", isNewConversation: true, messageCount: 1, added: ["m0001"], edited: [], removed: [] });
  expect(await chats.read(chatgpt.filename)).toMatch(/^# Unchanged chat\n\nPlatform: ChatGPT · Updated: .+ · Messages: 1/mu);
  expect(await chats.read("index.md")).toMatch(/ChatGPT.*New conversation.*Added.*m0001/u);
  const images = await chats.getDirectoryHandle("images", { create: true });
  (await images.file("README.md", true)).put("Keep nested file");
  (await chats.file("notes.txt", true)).put("Keep non-Markdown");
  (await chats.file("old-export.MD", true)).put("Obsolete export");
  (await dir.file("Review.html", true)).put("<title>First review</title>\n" + state.handoffMarker);
  await workspace.syncProjectWorkspace(newer, { zh: false });
  const detached = { ...newer, sidecarConversationIds: [ids[0], guid], updatedAt: newer.updatedAt + 1 };
  await db.put("focusSessions", detached);
  const revised = await workspace.syncProjectWorkspace(detached, { zh: false });
  expect(revised).toMatchObject({ removedMessagesCount: 1, totalMessagesCount: 1,
    updatedConversations: [{ filename: chatgpt.filename, platform: "chatgpt", removedCount: 1 }] });
  expect(JSON.parse(await dir.read("state.json"))).toMatchObject({
    conversations: [{ filename: claude.filename }],
    removedConversations: [{ filename: chatgpt.filename, removed: ["m0001"] }],
  });
  expect([...chats.children.keys()].sort()).toEqual([claude.filename, "images", "index.md", "notes.txt"].sort());
  expect(await images.read("README.md")).toBe("Keep nested file");
});

it("reads a cited disk document as a draft, acknowledges adoption, and detects conflicting revisions without overwriting", async () => {
  const { workspace, root } = setup();
  const { project, projectId, db, ids } = await seed(true);
  await workspace.pickWorkspaceRoot();
  const first = await workspace.syncProjectWorkspace(project, { zh: false });
  const dir = await root.dir(first.folderRelativePath);
  const doc = await dir.file(WORKSPACE_PROGRESS_FILENAME);
  const written = await dir.read(WORKSPACE_PROGRESS_FILENAME);
  expect(written).toMatch(/^# Progress\n\nBrowser baseline\./u);
  const state = JSON.parse(await dir.read("state.json"));
  const sourceName = encodeURIComponent(state.conversations[0].filename);
  const marker = state.handoffMarker;
  doc.put("# Revised\n\nLocal update. [Source](conversations/" + sourceName + "#m0001)\n\n" + marker);
  const read = await workspace.syncProjectWorkspace(project, { zh: false });
  expect(read).toMatchObject({ documentUpdated: true, incomingDocument: { conflict: false, draft: { handoffFound: true,
    evidence: [{ conversationId: ids[0], messageId: ids[0] + "-0" }] } } });
  expect(read.incomingDocument?.draft.sections[0].body).toContain("#atlas-original-");
  expect((await db.get("focusSessions", project.id))?.sections[0].body).toBe("Browser baseline.");
  const adopted = await saveAgentMarkdown(project, read.incomingDocument!.draft, false);
  expect(adopted.previousSessionId).toBe(project.id);
  expect(await workspace.syncProjectWorkspace(adopted, { zh: false })).toMatchObject({ documentUpdated: false });
  const next = await saveProjectMarkdownText(adopted, "Edited in browser", "New browser version.", false);
  doc.put("# Edited on disk\n\nNew disk version.");
  const conflict = await workspace.syncProjectWorkspace(next, { zh: false });
  expect(conflict).toMatchObject({ documentUpdated: true, incomingDocument: { conflict: true } });
  expect(await dir.read(WORKSPACE_PROGRESS_FILENAME)).toContain("New disk version.");
  await expect(workspace.syncProjectWorkspace(next, { zh: false, pushDocument: true, expectedDocumentHash: read.incomingDocument!.hash }))
    .rejects.toThrow("disk_document_changed");
  expect(await dir.read(WORKSPACE_PROGRESS_FILENAME)).toContain("New disk version.");
  expect(await workspace.syncProjectWorkspace(next, { zh: false, pushDocument: true, expectedDocumentHash: conflict.incomingDocument!.hash }))
    .toMatchObject({ documentUpdated: false });
  expect(await dir.read(WORKSPACE_PROGRESS_FILENAME)).toContain("New browser version.");
  expect(await db.get("localWorkspaces", projectId)).toMatchObject({ lastDocMtime: doc.modified, lastDocHash: expect.any(String) });
});

it("upserts external HTML from the project root and legacy pages/, tracks updates and deletes, and preserves legacy records", async () => {
  const { workspace, root } = setup();
  const { project, projectId, db } = await seed();
  await workspace.pickWorkspaceRoot();
  const first = await workspace.syncProjectWorkspace(project, { zh: false });
  const dir = await root.dir(first.folderRelativePath);
  expect(dir.children.has("pages")).toBe(false);
  const external = await dir.file("复习.html", true);
  external.put("<!doctype html><title>Research &amp; Tools</title><p data-cite='m0001'>A  B</p>");
  (await dir.file("large.html", true)).put("x".repeat(WORKSPACE_HTML_LIMIT + 1));
  (await dir.file("readme.md", true)).put("Ignore this file.");
  const legacy: ProjectPage = { id: "legacy-" + projectId, projectId, title: "Legacy", kind: "study", version: 1,
    html: "<title>Legacy</title>", sourceMode: "conversations", sourceIds: [], covered: [], evidence: [], agent: "codex", createdAt: 1, updatedAt: 1 };
  await db.put("projectPages", legacy);
  const scanned = await workspace.syncProjectWorkspace(project, { zh: false });
  expect(scanned.skippedPages).toEqual(["large.html"]);
  expect(scanned.pages).toMatchObject([{ title: "Research & Tools", filename: "复习.html", kind: "custom",
    origin: "workspace", version: 1, evidence: [{ id: "m0001" }] }]);
  const [page] = scanned.pages;
  expect(page.spec).toBeUndefined();
  expect(page.agent).toBeUndefined();
  expect(await workspace.syncProjectWorkspace(project, { zh: false }).then(value => value.pages)).toEqual([page]);

  external.put(page.html.replace("A  B", "A B"));
  const onProgress = vi.fn();
  const exported = await workspace.syncProjectWorkspace(project, { zh: false, readPages: false, onProgress });
  expect(exported.pages).toEqual([]);
  expect(onProgress.mock.calls.map(([event]) => event)).toEqual([
    { phase: "prepare" }, { phase: "messages", processed: 0, total: 2 },
    { phase: "messages", processed: 1, total: 2 }, { phase: "messages", processed: 2, total: 2 },
  ]);
  expect((await listProjectPages(projectId)).find(item => item.id === page.id)?.version).toBe(1);
  const [changed] = (await workspace.syncProjectWorkspace(project, { zh: false })).pages;
  expect(changed).toMatchObject({ id: page.id, version: 2, sourceMtime: external.modified });
  expect(changed.contentHash).not.toBe(page.contentHash);
  // Still reads legacy pages/*.html when present, with root files taking precedence.
  const legacyPages = await dir.getDirectoryHandle("pages", { create: true });
  (await legacyPages.file("旧页面.html", true)).put("<!doctype html><title>Legacy Disk Page</title>");
  const withLegacy = await workspace.syncProjectWorkspace(project, { zh: false });
  expect(withLegacy.pages.map(item => item.filename).sort()).toEqual(["复习.html", "旧页面.html"]);
  dir.children.delete("复习.html");
  legacyPages.children.delete("旧页面.html");
  expect((await workspace.syncProjectWorkspace(project, { zh: false })).pages).toEqual([]);
  expect(await listProjectPages(projectId)).toEqual([legacy]);
});

it("uses clean project folder names without hash suffixes, avoids title collisions, and follows renamed folders by projectId", async () => {
  const { workspace, root } = setup();
  await workspace.pickWorkspaceRoot();
  const first = await createLivingProject("硬件AI方向推荐", "", "zh-CN");
  const second = await createLivingProject("硬件AI方向推荐", "", "zh-CN");
  const sync1 = await workspace.syncProjectWorkspace(first, { zh: true });
  const sync2 = await workspace.syncProjectWorkspace(second, { zh: true });
  expect(sync1.folderRelativePath).toBe("projects/硬件AI方向推荐");
  expect(sync2.folderRelativePath).toBe("projects/硬件AI方向推荐-2");

  // Simulate renaming the first folder on disk; the next sync follows it via state.json.projectId.
  const projectsDir = await root.dir("projects");
  const oldDir = projectsDir.children.get("硬件AI方向推荐")!;
  projectsDir.children.delete("硬件AI方向推荐");
  projectsDir.children.set("硬件AI总览", oldDir);
  const resynced = await workspace.syncProjectWorkspace(first, { zh: true });
  expect(resynced.folderRelativePath).toBe("projects/硬件AI总览");
  expect(projectsDir.children.has("硬件AI方向推荐")).toBe(false);
});

it("builds instructions for the chosen project and confines page updates to the pages directory", () => {
  const base = { projectTitle: "Research", folderRelativePath: "projects/research-ab", zh: false };
  const progress = buildWorkspaceProgressPrompt({ ...base, newMessagesCount: 3, instruction: "Summarize the diagrams." });
  expect(progress).toContain("3 new messages");
  expect(progress).toContain("Summarize the diagrams.");
  expect(progress).toContain("clearchat-summarize/SKILL.en.md");
  expect(progress).toContain("Write the document in English");
  expect(progress).toContain("md-audit.mjs --scan");
  expect(progress).toContain("md-audit.mjs --check");
  const studyProgress = buildWorkspaceProgressPrompt({ ...base, zh: true, newMessagesCount: 0, focus: "study" });
  expect(studyProgress).toContain("study（学习与刷题）");
  expect(studyProgress).toContain("禁止抽样略题");
  const enPage = buildWorkspacePagePrompt(base);
  expect(enPage).toContain("clearchat-interactive-page/SKILL.en.md");
  expect(enPage).toContain('"lang": "en"');
  expect(buildWorkspacePagePrompt({ ...base, existingFilename: "Study.html", kind: "study" })).toContain('"Study.html"');
  expect(buildWorkspacePagePrompt({ ...base, existingFilename: "../Other.html" })).not.toContain("../Other.html");

  const pageNoMd = buildWorkspacePagePrompt({ projectTitle: "新项目", folderRelativePath: "projects/new", hasProgressDoc: false, zh: true });
  expect(pageNoMd).toContain("当前没有 项目进展.md");
  expect(pageNoMd).toContain("clearchat-interactive-page/SKILL.md");
  expect(pageNoMd).toContain('"lang": "zh"');
  const pageWithMd = buildWorkspacePagePrompt({ projectTitle: "旧项目", folderRelativePath: "projects/old", hasProgressDoc: true, zh: true });
  expect(pageWithMd).toContain("必须以原始对话为全量事实依据");
  const combined = buildWorkspaceCombinedPrompt({ projectTitle: "组合项目", folderRelativePath: "projects/both", newMessagesCount: 5, focus: "study", zh: true });
  expect(combined).toContain("本次新增 5 条消息");
  expect(combined).toContain("clearchat-summarize");
  expect(combined).toContain("clearchat-interactive-page");
  expect(combined).toContain("clearchat-summarize/SKILL.md");
  expect(combined).toContain("study（学习与刷题）");
  expect(combined).toContain('"lang": "zh"');
  const enCombined = buildWorkspaceCombinedPrompt({ ...base, newMessagesCount: 2 });
  expect(enCombined).toContain("clearchat-summarize/SKILL.en.md");
  expect(enCombined).toContain("clearchat-interactive-page/SKILL.en.md");
  expect(enCombined).toContain('"lang": "en"');

  const customPage = buildWorkspacePagePrompt({ projectTitle: "旅行", folderRelativePath: "projects/trip", focus: "custom", instruction: "做成 5 天行程时间轴", zh: true });
  expect(customPage).toContain("自由定制模式");
  expect(customPage).toContain("用户定制要求：做成 5 天行程时间轴");
  expect(customPage).toContain("ClearChat 基础底座契约");
  const customBlankMd = buildWorkspaceProgressPrompt({ projectTitle: "笔记", folderRelativePath: "projects/notes", newMessagesCount: 1, focus: "custom", zh: true });
  expect(customBlankMd).toContain("自由定制模式（未填额外要求）");
  expect(customBlankMd).toContain("ClearChat 基础底座契约");
});

it("distinguishes new conversations from incremental edits and preserves existing page data in all applicable prompts", () => {
  const delta = {
    projectTitle: "Research", folderRelativePath: "projects/research", zh: true, newMessagesCount: 12,
    editedMessagesCount: 2, removedMessagesCount: 1, totalMessagesCount: 150,
    addedConversations: [{ filename: "02-gemini-design.md", title: "Design", platform: "gemini", messageCount: 8 }],
    updatedConversations: [{ filename: "01-claude-review.md", title: "Review", platform: "claude",
      addedCount: 4, editedCount: 2, removedCount: 1 }],
    existingFilename: "Review.html",
  };
  for (const builder of [buildWorkspaceProgressPrompt, buildWorkspacePagePrompt, buildWorkspaceCombinedPrompt]) {
    const prompt = builder(delta);
    expect(prompt).toContain("本次新并入 1 条新对话");
    expect(prompt).toContain('"Gemini" · "02-gemini-design.md"');
    expect(prompt).toContain("已有对话新增 4 条 / 修改 2 条 / 分支移除 1 条消息");
    expect(prompt).toContain('"Claude" · "01-claude-review.md"');
    expect(prompt).toContain("added / edited / removed");
  }
  expect(buildWorkspaceProgressPrompt(delta)).not.toContain("--extract-data");
  for (const builder of [buildWorkspacePagePrompt, buildWorkspaceCombinedPrompt]) {
    const prompt = builder(delta);
    expect(prompt).toContain('--extract-data "Review.html" "review-data.json"');
    expect(prompt).toContain("禁止从零重写");
  }
  expect(buildWorkspaceCombinedPrompt(delta)).toContain("先完整生成 项目进展.md 并通过 md-audit.mjs --check，再依据全量事实增量编译 HTML");
  expect(buildWorkspaceCombinedPrompt({ ...delta, totalMessagesCount: 149 })).not.toContain("不得压缩或省略");
  const english = buildWorkspaceCombinedPrompt({ ...delta, zh: false });
  expect(english).toContain("Existing conversations: 4 added / 2 edited / 1 removed messages.");
  expect(english).toContain("Do not compress or omit substantive material from the latter half.");
});

it.each(["study", "product"] as const)("builds, extracts and recompiles a %s page with platform context titles", async kind => {
  // The extension's TypeScript config has no Node declarations.
  const fsModule = "node:fs", pathModule = "node:path", osModule = "node:os";
  const childProcessModule = "node:child_process", processModule = "node:process";
  const [{ mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync },
    path, { tmpdir }, { execFileSync }, { execPath }] = await Promise.all([
    import(/* @vite-ignore */ fsModule), import(/* @vite-ignore */ pathModule), import(/* @vite-ignore */ osModule),
    import(/* @vite-ignore */ childProcessModule), import(/* @vite-ignore */ processModule),
  ]);
  const directory = mkdtempSync(path.join(tmpdir(), "specleaf-workspace-builder-"));
  const conversationDir = path.join(directory, "conversations");
  const files = ["state.json", "input.json", "page.html", "extracted.json", "custom.html"];
  const builder = path.resolve("skills/clearchat-interactive-page/scripts/build-review.mjs");
  const run = (...args: string[]) => execFileSync(execPath, [builder, ...args], { cwd: directory, encoding: "utf8", stdio: "pipe" });
  const write = (file: string, value: string) => writeFileSync(path.join(directory, file), value, "utf8");
  mkdirSync(conversationDir);
  try {
    write("state.json", JSON.stringify({ projectId: "test", handoffMarker: "<!-- chatatlas-handoff:v1 workspace-test -->",
      conversations: [{ filename: "first.md", title: "System design", platform: "claude" }, { filename: "second.md" }] }));
    write("conversations/first.md", "### m0001\n\nuser\n\n> What do we need?\n");
    write("conversations/second.md", "# Follow-up\n\n平台：Gemini · 更新时间：2026-01-03 · 消息数：1\n\n### m0002\n\nuser\n\n> A revision.\n");
    const cite = ["m0001", "m0002"];
    const data = { kind, title: "Research", sources: { m0001: { question: "m0001" }, m0002: { question: "m0002" } },
      ...(kind === "product" ? { anchors: [{ label: "Scope", title: "Design", cite }] }
        : { items: [{ id: "design", title: "Design", body: "Review the findings.", cite }] }) };
    write("input.json", JSON.stringify(data));
    run("input.json", "page.html", "--check");
    const html = readFileSync(path.join(directory, "page.html"), "utf8");
    expect(html).toContain('"title":"Claude · System design"');
    expect(html).toContain('"title":"Gemini · Follow-up"');
    run("--extract-data", "page.html", "extracted.json");
    const extracted = readFileSync(path.join(directory, "extracted.json"), "utf8");
    expect(extracted).toBe(JSON.stringify(data, null, 2) + "\n");
    write("extracted.json", JSON.stringify({ ...JSON.parse(extracted), title: "Updated" }));
    expect(JSON.parse(run("extracted.json", "page.html", "--check"))).toMatchObject({ ok: true, written: true, pageId: "page.html" });
    write("custom.html", "<title>Custom</title><script data-id='review-data'>{}</script>");
    expect(() => run("--extract-data", "custom.html", "extracted.json")).toThrow(/No embedded review-data or product-data/u);
    expect(JSON.parse(readFileSync(path.join(directory, "extracted.json"), "utf8")).title).toBe("Updated");
  } finally {
    for (const name of [...files, "conversations/first.md", "conversations/second.md"]) {
      rmSync(path.join(directory, name), { force: true });
    }
    rmdirSync(conversationDir);
    rmdirSync(directory);
  }
});

it("auto-inherits the shared global default workspace for new projects while allowing per-project overrides and unlink", async () => {
  const dirShared = new MemoryDirectory("ClearChat");
  const dirCustom = new MemoryDirectory("CustomRepo");
  const picks = [dirShared, dirCustom];
  const pickDirectory = vi.fn(async () => picks.shift() as unknown as FileSystemDirectoryHandle);
  const backing = new Map<string, Parameters<NonNullable<Parameters<typeof createWorkspaceRootStore>[0]>["put"]>[0]>();
  const rootStore = createWorkspaceRootStore({
    get: async (key) => backing.get(key),
    put: async (value) => { backing.set(value.id, value); },
    delete: async (key) => { backing.delete(key); },
  });
  vi.stubGlobal("chrome", { storage: { local: { set: vi.fn(async () => {}) } } });
  const workspace = createLocalWorkspace({ pickDirectory, rootStore });
  const projA = await createLivingProject("项目A", "", "zh-CN");
  const projB = await createLivingProject("项目B", "", "zh-CN");
  const projC = await createLivingProject("项目C", "", "zh-CN");
  const idA = projectIdentity(projA), idB = projectIdentity(projB), idC = projectIdentity(projC);

  // First folder pick becomes shared default root.
  expect(await workspace.pickWorkspaceRoot(idA)).toEqual({ state: "ready", name: "ClearChat" });
  // Project B & C automatically inherit the shared default without picking again!
  expect(await workspace.getWorkspaceRootStatus(idB)).toEqual({ state: "ready", name: "ClearChat" });
  expect(await workspace.getWorkspaceRootStatus(idC)).toEqual({ state: "ready", name: "ClearChat" });

  // Project B explicitly overrides with its own independent folder; A & C stay on ClearChat.
  expect(await workspace.pickWorkspaceRoot(idB)).toEqual({ state: "ready", name: "CustomRepo" });
  expect(await workspace.getWorkspaceRootStatus(idB)).toEqual({ state: "ready", name: "CustomRepo" });
  expect(await workspace.getWorkspaceRootStatus(idA)).toEqual({ state: "ready", name: "ClearChat" });

  // Unlinking Project C only unlinks C without breaking A or B.
  await workspace.clearWorkspaceRoot(idC);
  expect(await workspace.getWorkspaceRootStatus(idC)).toEqual({ state: "unconfigured" });
  expect(await workspace.getWorkspaceRootStatus(idA)).toEqual({ state: "ready", name: "ClearChat" });
  expect(await workspace.getWorkspaceRootStatus(idB)).toEqual({ state: "ready", name: "CustomRepo" });
});

it("keeps an independent local workspace folder binding per project", async () => {
  const dirA = new MemoryDirectory("ClearChat");
  const dirB = new MemoryDirectory("ComplexAnalysis");
  const picks = [dirA, dirB];
  const pickDirectory = vi.fn(async () => picks.shift() as unknown as FileSystemDirectoryHandle);
  const roots = new Map<string, WorkspaceRootRecord>();
  const rootStore = {
    read: async (projectId?: string) => roots.get(projectId ? `root:${projectId}` : "root"),
    write: async (value?: WorkspaceRootRecord, projectId?: string) => {
      const key = projectId ? `root:${projectId}` : "root";
      if (value) roots.set(key, value);
      else roots.delete(key);
    },
  };
  vi.stubGlobal("chrome", { storage: { local: { set: vi.fn(async () => {}) } } });
  const workspace = createLocalWorkspace({ pickDirectory, rootStore });
  const projA = await createLivingProject("ClearChat", "", "zh-CN");
  const projB = await createLivingProject("复变", "", "zh-CN");
  const idA = projectIdentity(projA);
  const idB = projectIdentity(projB);

  expect(await workspace.getWorkspaceRootStatus(idA)).toEqual({ state: "unconfigured" });
  expect(await workspace.pickWorkspaceRoot(idA)).toEqual({ state: "ready", name: "ClearChat" });
  // Project B remains unconfigured even though Project A is bound.
  expect(await workspace.getWorkspaceRootStatus(idB)).toEqual({ state: "unconfigured" });
  expect(await workspace.pickWorkspaceRoot(idB)).toEqual({ state: "ready", name: "ComplexAnalysis" });
  // Both projects keep their own independent workspace folders.
  expect(await workspace.getWorkspaceRootStatus(idA)).toEqual({ state: "ready", name: "ClearChat" });
  expect(await workspace.getWorkspaceRootStatus(idB)).toEqual({ state: "ready", name: "ComplexAnalysis" });

  // Unbinding Project B does not affect Project A.
  await workspace.clearWorkspaceRoot(idB);
  expect(await workspace.getWorkspaceRootStatus(idB)).toEqual({ state: "unconfigured" });
  expect(await workspace.getWorkspaceRootStatus(idA)).toEqual({ state: "ready", name: "ClearChat" });
});

it("avoids creating an empty images/ folder when no images are exported and reports missing remote images", async () => {
  const { workspace, root } = setup();
  const { ids, save, project } = await seed();
  await workspace.pickWorkspaceRoot();

  const textOnly = await workspace.syncProjectWorkspace(project, { zh: true });
  expect(textOnly).toMatchObject({ imagesExported: 0, imagesMissing: 0 });
  const projectDir = await root.dir(textOnly.folderRelativePath);
  const chats = await projectDir.dir("conversations");
  expect(chats.children.has("images")).toBe(false);

  // Add unresolved image references (including one duplicate) without local imageAssets.
  await save(ids[0], 0, [
    "Here are two uncached figures:",
    "![One](https://example.com/expired.png)",
    "![Two](<atlas-image:sediment%3A%2F%2Ffile_missing>)",
    "![One again](https://example.com/expired.png)",
  ].join("\n\n"));

  const withMissing = await workspace.syncProjectWorkspace(project, { zh: true });
  expect(withMissing).toMatchObject({ imagesExported: 0, imagesMissing: 2 });
  expect(chats.children.has("images")).toBe(false);
});
