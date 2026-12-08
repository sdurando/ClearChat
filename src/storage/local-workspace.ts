import summarizeSkill from "../../skills/clearchat-summarize/SKILL.md?raw";
import summarizeSkillEn from "../../skills/clearchat-summarize/SKILL.en.md?raw";
import progressGuide from "../../skills/clearchat-summarize/references/project-update.md?raw";
import docProfiles from "../../skills/clearchat-summarize/references/doc-profiles.md?raw";
import docProfilesEn from "../../skills/clearchat-summarize/references/doc-profiles.en.md?raw";
import mdAuditScript from "../../skills/clearchat-summarize/scripts/md-audit.mjs?raw";
import interactiveSkill from "../../skills/clearchat-interactive-page/SKILL.md?raw";
import interactiveSkillEn from "../../skills/clearchat-interactive-page/SKILL.en.md?raw";
import visualPatterns from "../../skills/clearchat-interactive-page/references/visual-patterns.md?raw";
import interactiveBlocks from "../../skills/clearchat-interactive-page/references/interactive-blocks.md?raw";
import reviewTemplates from "../../skills/clearchat-interactive-page/references/review-templates.md?raw";
import reviewTemplatesEn from "../../skills/clearchat-interactive-page/references/review-templates.en.md?raw";
import reviewShell from "../../skills/clearchat-interactive-page/assets/review.html?raw";
import productShell from "../../skills/clearchat-interactive-page/assets/product.html?raw";
import componentStyles from "../../skills/clearchat-interactive-page/assets/components.css?raw";
import componentScript from "../../skills/clearchat-interactive-page/assets/components.js?raw";
import componentPreview from "../../skills/clearchat-interactive-page/assets/component-preview.html?raw";
import readingFonts from "../../skills/clearchat-interactive-page/assets/reading-fonts.css?raw";
import reviewBuilder from "../../skills/clearchat-interactive-page/scripts/build-review.mjs?raw";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { agentHandoffMarker, agentMessageAlias } from "../shared/agent-markdown";
import { imageLinks, originalImageReference, rasterDataUrl } from "../shared/conversation-images";
import type { AgentSourceSnapshot } from "../shared/agent-update";
import type { FocusSession } from "../shared/focus-session";
import {
  LOCAL_WORKSPACE_SIGNAL, WORKSPACE_HTML_LIMIT, WORKSPACE_PROGRESS_FILENAME, type WorkspaceConversationState,
  type WorkspaceIncomingDocument, type WorkspaceProjectRecord, type WorkspaceRootRecord, type WorkspaceRootStatus,
  type WorkspaceSyncOptions, type WorkspaceSyncResult,
} from "../shared/local-workspace";
import { projectIdentity } from "../shared/project-continuation";
import { platformName } from "../shared/platforms";
import { PROJECT_PAGE_SIGNAL, type ProjectPage } from "../shared/project-pages";
import { agentMessageDelta, agentProjectSourceIds, agentSourceSnapshot, currentAgentMarkdown,
  previewAgentMarkdown, readAgentHandoffEvidence, readAgentSources, scopedAgentMessages, type AgentMarkdownHandoff } from "./agent-markdown";
import { getDatabase } from "./db";
import { getSidecarProjectHead } from "./sidecar-projects";
import { sourceVersion, type SourceVersion } from "./source-versions";

type DirectoryPickerOptions = {
  id?: string;
  mode: "readwrite";
  startIn?: "desktop" | "documents" | "downloads" | "music" | "pictures" | "videos";
};
type DirectoryPicker = (options: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>;
type DirectoryAccess = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};
type RootStore = {
  read(projectId?: string): Promise<WorkspaceRootRecord | undefined>;
  write(value?: WorkspaceRootRecord, projectId?: string): Promise<unknown>;
};
const writable = { mode: "readwrite" } as const;
const pickerOptions: DirectoryPickerOptions = { id: "specleaf-workspace", mode: "readwrite", startIn: "documents" };
const globalPicker = () => (globalThis as typeof globalThis & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
const getPicker = () => globalPicker()?.bind(globalThis);
const rootKey = (projectId?: string) => (projectId ? "root:" + projectId : "root");
type WorkspaceKV = {
  get(key: string): Promise<WorkspaceRootRecord | WorkspaceProjectRecord | { id: string; unlinked: true; updatedAt: number } | undefined>;
  put(value: WorkspaceRootRecord | WorkspaceProjectRecord | { id: string; unlinked: true; updatedAt: number }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
};
export function createWorkspaceRootStore(kv?: WorkspaceKV): RootStore {
  const store = async (): Promise<WorkspaceKV> => kv ?? {
    get: async (key) => (await getDatabase()).get("localWorkspaces", key),
    put: async (value) => (await getDatabase()).put("localWorkspaces", value),
    delete: async (key) => (await getDatabase()).delete("localWorkspaces", key),
  };
  return {
    async read(projectId?: string) {
      const db = await store();
      if (projectId) {
        const own = await db.get(rootKey(projectId));
        if (own && "handle" in own) return own;
        const globalRoot = await db.get("root");
        if (own && "unlinked" in own && own.unlinked) {
          if (globalRoot && "handle" in globalRoot && globalRoot.updatedAt > own.updatedAt) {
            return globalRoot;
          }
          return undefined;
        }
        if (globalRoot && "handle" in globalRoot) return globalRoot;
        return undefined;
      }
      const root = await db.get("root");
      return root && "handle" in root ? root : undefined;
    },
    async write(root, projectId?: string) {
      const db = await store();
      const key = rootKey(projectId);
      if (root) {
        if (projectId) {
          const globalRoot = await db.get("root");
          const hasGlobal = Boolean(globalRoot && "handle" in globalRoot);
          if (!hasGlobal) {
            await db.put({ ...root, id: "root" });
            await db.delete(key);
          } else {
            await db.put({ ...root, id: key });
          }
        } else {
          await db.put({ ...root, id: "root" });
        }
      } else {
        if (projectId) {
          const globalRoot = await db.get("root");
          const hasGlobal = Boolean(globalRoot && "handle" in globalRoot);
          if (hasGlobal) {
            await db.put({ id: key, unlinked: true, updatedAt: Date.now() });
          } else {
            await db.delete(key);
          }
          const prev = await db.get(projectId);
          if (prev && !("handle" in prev) && !("unlinked" in prev) && prev.workspaceKey) {
            await db.put({ ...prev, workspaceKey: "" });
          }
        } else {
          await db.delete(key);
        }
      }
    },
  };
}
const rootStore: RootStore = createWorkspaceRootStore();

const ROOT_GUIDE = "## ClearChat workspace\n\nEach project is under `projects/`. Start with its `AGENTS.md` and `state.json`.\n\n" +
  "- Use `clearchat-summarize` to update `项目进展.md` from the discussion.\n" +
  "- Use `clearchat-interactive-page` to create or revise an offline `.html` file in the project directory (alongside `项目进展.md`).\n" +
  "- ClearChat exports the conversation snapshots. Agents edit the project document and pages.";
const SKILLS = [
  ["clearchat-summarize/SKILL.md", summarizeSkill],
  ["clearchat-summarize/SKILL.en.md", summarizeSkillEn],
  ["clearchat-summarize/references/project-update.md", progressGuide],
  ["clearchat-summarize/references/doc-profiles.md", docProfiles],
  ["clearchat-summarize/references/doc-profiles.en.md", docProfilesEn],
  ["clearchat-summarize/scripts/md-audit.mjs", mdAuditScript],
  ["clearchat-interactive-page/SKILL.md", interactiveSkill],
  ["clearchat-interactive-page/SKILL.en.md", interactiveSkillEn],
  ["clearchat-interactive-page/references/visual-patterns.md", visualPatterns],
  ["clearchat-interactive-page/references/interactive-blocks.md", interactiveBlocks],
  ["clearchat-interactive-page/references/review-templates.md", reviewTemplates],
  ["clearchat-interactive-page/references/review-templates.en.md", reviewTemplatesEn],
  ["clearchat-interactive-page/assets/review.html", reviewShell],
  ["clearchat-interactive-page/assets/product.html", productShell],
  ["clearchat-interactive-page/assets/components.css", componentStyles],
  ["clearchat-interactive-page/assets/components.js", componentScript],
  ["clearchat-interactive-page/assets/component-preview.html", componentPreview],
  ["clearchat-interactive-page/assets/reading-fonts.css", readingFonts],
  ["clearchat-interactive-page/scripts/build-review.mjs", reviewBuilder],
] as const;
const DOCUMENT_LIMIT = 8 * 1024 * 1024;
const managedStart = "<!-- specleaf-workspace:start -->", managedEnd = "<!-- specleaf-workspace:end -->";
const fileMissing = (error: unknown) => error instanceof DOMException && error.name === "NotFoundError";
const RESERVED_FOLDER = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;
const slug = (value: string, fallback: string, max = 45) => Array.from(value.normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/gu, "")).slice(0, max).join("") || fallback;
const folderSlug = (value: string, fallback: string, max = 45) => {
  const base = Array.from(value.normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/gu, "")).slice(0, max).join("");
  return !base || RESERVED_FOLDER.test(base) ? fallback : base;
};
const linkName = (name: string) => encodeURIComponent(name);
const headingText = (value: string) => value.replace(/[\r\n]/gu, " ").replace(/[<>]/gu, " ").trim();

async function findDir(dir: FileSystemDirectoryHandle, name: string) {
  try { return await dir.getDirectoryHandle(name); }
  catch (error) { if (!fileMissing(error)) throw error; }
}

async function readFolderOwner(dir: FileSystemDirectoryHandle): Promise<{ hasState: boolean; projectId?: string }> {
  const diskState = await findFile(dir, "state.json");
  if (!diskState) return { hasState: false };
  try {
    if (diskState.size <= DOCUMENT_LIMIT) {
      const owner = JSON.parse(await diskState.text())?.projectId;
      return { hasState: true, projectId: typeof owner === "string" ? owner : undefined };
    }
  } catch { /* An unknown project state is left untouched. */ }
  return { hasState: true };
}

async function isDirectoryEmpty(dir: FileSystemDirectoryHandle): Promise<boolean> {
  for await (const _ of (dir as DirectoryAccess).entries()) return false;
  return true;
}

async function findExistingProjectFolder(projects: FileSystemDirectoryHandle, id: string): Promise<{ folderName: string; dir: FileSystemDirectoryHandle } | undefined> {
  for await (const [name, handle] of (projects as DirectoryAccess).entries()) {
    if (handle.kind !== "directory") continue;
    const owner = await readFolderOwner(handle as FileSystemDirectoryHandle);
    if (owner.projectId === id) return { folderName: name, dir: handle as FileSystemDirectoryHandle };
  }
}

async function resolveProjectFolder(
  projects: FileSystemDirectoryHandle,
  projectTitle: string,
  id: string,
  previousFolderName?: string,
): Promise<{ folderName: string; dir: FileSystemDirectoryHandle }> {
  if (previousFolderName) {
    const existing = await findDir(projects, previousFolderName);
    if (existing) return { folderName: previousFolderName, dir: existing };
  }
  const relocated = await findExistingProjectFolder(projects, id);
  if (relocated) return relocated;
  const base = folderSlug(projectTitle, "project");
  for (let suffix = 1; suffix <= 50; suffix++) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    const existing = await findDir(projects, candidate);
    if (!existing) return { folderName: candidate, dir: await projects.getDirectoryHandle(candidate, { create: true }) };
    const owner = await readFolderOwner(existing);
    if (owner.projectId === id || (!owner.hasState && await isDirectoryEmpty(existing))) {
      return { folderName: candidate, dir: existing };
    }
  }
  const fallback = `${base}-${(await hashContent(id)).slice(0, 8)}`;
  return { folderName: fallback, dir: await projects.getDirectoryHandle(fallback, { create: true }) };
}

async function hashContent(value: string | ArrayBuffer) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function findFile(dir: FileSystemDirectoryHandle, filename: string) {
  try { return await (await dir.getFileHandle(filename)).getFile(); }
  catch (error) { if (!fileMissing(error)) throw error; }
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, value: string | Blob, verify?: () => Promise<void>) {
  const handle = await dir.getFileHandle(name, { create: true });
  const stream = await handle.createWritable();
  try {
    await stream.write(value);
    await verify?.();
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => undefined);
    throw error;
  }
}

async function writeText(dir: FileSystemDirectoryHandle, name: string, text: string, previous?: File | null) {
  const file = previous === undefined ? await findFile(dir, name) : previous;
  if (file && await file.text() === text) return false;
  await writeFile(dir, name, text);
  return true;
}

async function updateGuide(dir: FileSystemDirectoryHandle, guide: string) {
  const previous = await findFile(dir, "AGENTS.md");
  const current = await previous?.text() ?? "";
  const block = [managedStart, guide, managedEnd, ""].join("\n");
  const start = current.indexOf(managedStart), end = current.indexOf(managedEnd, start + managedStart.length);
  const text = start >= 0 && end >= 0
    ? current.slice(0, start) + block.trimEnd() + current.slice(end + managedEnd.length)
    : (current ? current.trimEnd() + "\n\n" : "") + block;
  await writeText(dir, "AGENTS.md", text, previous ?? null);
}

async function updateRoot(root: FileSystemDirectoryHandle) {
  await updateGuide(root, ROOT_GUIDE);
  for (const namespace of [".agents", ".claude"]) {
    const agents = await root.getDirectoryHandle(namespace, { create: true });
    const skills = await agents.getDirectoryHandle("skills", { create: true });
    for (const [path, content] of SKILLS) {
      const parts = path.split("/");
      let dir = skills;
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      // Compare the bundled version with disk before opening a writer.
      const filename = parts.at(-1)!;
      const previous = await findFile(dir, filename);
      if (!previous || await hashContent(await previous.text()) !== await hashContent(content)) {
        await writeFile(dir, filename, content);
      }
    }
  }
}

function notify(projectId?: string, pages = false) {
  const signal = { ...(projectId && { projectId }), updatedAt: Date.now(), nonce: crypto.randomUUID() };
  try {
    void globalThis.chrome?.storage?.local.set({ [LOCAL_WORKSPACE_SIGNAL]: signal,
      ...(projectId && pages && { [PROJECT_PAGE_SIGNAL]: signal }) }).catch(() => undefined);
  } catch { /* IndexedDB and disk remain readable if Chrome is closing. */ }
}

async function storedProject(id: string) {
  const state = await (await getDatabase()).get("localWorkspaces", id);
  return state && "folderName" in state ? state : undefined;
}

async function verifyProject(project: FocusSession) {
  const head = await getSidecarProjectHead(projectIdentity(project));
  if (!head || head.id !== project.id || head.updatedAt !== project.updatedAt) throw new Error("project_changed");
}

async function prepareSources(project: FocusSession, state: WorkspaceProjectRecord, now: number) {
  const inputs = (await readAgentSources(agentProjectSourceIds(project))).flatMap(({ conversation, messages }) => {
    if (!conversation) return [];
    const version = sourceVersion(conversation.id, scopedAgentMessages(project, conversation.id, messages), now);
    const firstTime = version.messages.reduce((first, { sourceCreatedAt }) =>
      typeof sourceCreatedAt === "number" && Number.isFinite(sourceCreatedAt) ? Math.min(first, sourceCreatedAt) : first, Infinity);
    return [{ conversation, messages, version, time: Number.isFinite(firstTime) ? firstTime : conversation.updatedAt }];
  }).sort((a, b) => a.time - b.time || a.conversation.id.localeCompare(b.conversation.id, "en"));
  const files = [];
  const emptyConversations: NonNullable<WorkspaceSyncResult["emptyConversations"]> = [];
  const versions: SourceVersion[] = [];
  const sources: AgentMarkdownHandoff["sources"] = [];
  const covered: AgentSourceSnapshot[] = [];
  const registry = new Map(Object.entries(state.conversations));
  let nextAliasIndex = state.nextAliasIndex;
  for (const { conversation, messages, version } of inputs) {
    const { id, title, platform } = conversation;
    const snapshot = agentSourceSnapshot(project, id, messages);
    covered.push(snapshot);
    if (!version.messages.length) {
      emptyConversations.push({ id, title, platform });
      continue;
    }
    const known = registry.get(id);
    const filename = known?.filename ?? `${String(registry.size + 1).padStart(2, "0")}-${slug(conversation.platform, "chat")}-${slug(conversation.title, "untitled")}.md`;
    const aliases = new Map(Object.entries(known?.aliases ?? {}));
    const assigned = version.messages.map(message => {
      let alias = aliases.get(message.id);
      if (!alias) { alias = agentMessageAlias(nextAliasIndex++); aliases.set(message.id, alias); }
      return alias;
    });
    registry.set(id, { filename, title, platform, aliases: Object.fromEntries(aliases) } satisfies WorkspaceConversationState);
    versions.push(version);
    sources.push({ conversationId: id, title: conversation.title, versionId: version.id, filename,
      messageIds: version.messages.map(message => message.id), aliases: assigned });
    files.push({ filename, conversation, messages: version.messages, aliases: assigned });
  }
  const handoffId = "workspace-" + await hashContent(JSON.stringify([state.id, sources]));
  const handoff: AgentMarkdownHandoff = { id: handoffId, projectId: state.id, createdAt: now, sources, includesCurrentDocument: true };
  return { handoff, covered, files, versions, registry: Object.fromEntries(registry), nextAliasIndex, emptyConversations };
}

type Sources = Awaited<ReturnType<typeof prepareSources>>;

function describeChanges(plan: Sources, covered: AgentSourceSnapshot[], zh: boolean) {
  const baseline = new Map(covered.map(snapshot => [snapshot.id, snapshot]));
  const current = new Map(plan.covered.map(snapshot => [snapshot.id, snapshot]));
  function change(conversationId: string) {
    const entry = plan.registry[conversationId];
    const previous = baseline.get(conversationId);
    const snapshot = current.get(conversationId);
    const delta = agentMessageDelta(snapshot ?? { id: conversationId, fingerprint: "", messages: {} }, previous);
    const anchors = (ids: string[]) => ids.flatMap(id => Object.hasOwn(entry.aliases, id) ? [entry.aliases[id]] : []);
    return { filename: entry.filename, conversationId, title: entry.title ?? entry.filename,
      platform: entry.platform ?? entry.filename.split("-")[1] ?? "",
      messageCount: Object.keys(snapshot?.messages ?? {}).length,
      isNewConversation: !previous || !Object.keys(previous.messages).length,
      added: anchors(delta.added), edited: anchors(delta.edited), removed: anchors(delta.removed) };
  }
  const conversations = plan.files.map(file => change(file.conversation.id));
  const active = new Set(conversations.map(entry => entry.conversationId));
  const removedConversations = covered.filter(({ id }) => !active.has(id) && Object.hasOwn(plan.registry, id))
    .map(({ id }) => change(id)).filter(entry => entry.removed.length > 0);
  const all = [...conversations, ...removedConversations];
  const addedConversations = conversations.filter(entry => entry.isNewConversation)
    .map(({ filename, title, platform, messageCount }) => ({ filename, title, platform, messageCount }));
  const updatedConversations = all.filter(entry => !entry.isNewConversation && (entry.added.length || entry.edited.length || entry.removed.length))
    .map(({ filename, title, platform, added, edited, removed }) =>
      ({ filename, title, platform, addedCount: added.length, editedCount: edited.length, removedCount: removed.length }));
  const counts = {
    newMessagesCount: all.reduce((count, entry) => count + entry.added.length, 0),
    editedMessagesCount: all.reduce((count, entry) => count + entry.edited.length, 0),
    removedMessagesCount: all.reduce((count, entry) => count + entry.removed.length, 0),
    totalMessagesCount: conversations.reduce((count, entry) => count + entry.messageCount, 0),
  };
  const withPlatformName = <T extends { platform: string }>(entry: T) =>
    ({ ...entry, platformName: platformName(entry.platform, zh ? "zh-CN" : "en") });
  return { ...counts, conversations: conversations.map(withPlatformName), removedConversations: removedConversations.map(withPlatformName),
    addedConversations, updatedConversations, emptyConversations: plan.emptyConversations };
}

async function retainSources(metadata: WorkspaceProjectRecord, { handoff, versions }: Sources) {
  const tx = (await getDatabase()).transaction(["localWorkspaces", "agentMarkdownHandoffs", "sourceVersions"], "readwrite");
  const originals = tx.objectStore("sourceVersions");
  for (const version of versions) if (!await originals.getKey(version.id)) await originals.add(version);
  const handoffs = tx.objectStore("agentMarkdownHandoffs");
  if (!await handoffs.getKey(handoff.id)) await handoffs.add(handoff);
  await tx.objectStore("localWorkspaces").put(metadata);
  await tx.done;
}

async function writeConversations(dir: FileSystemDirectoryHandle, plan: Sources, { zh, onProgress }: WorkspaceSyncOptions) {
  let imagesDir: FileSystemDirectoryHandle | undefined;
  async function ensureImagesDir() {
    if (!imagesDir) imagesDir = await dir.getDirectoryHandle("images", { create: true });
    return imagesDir;
  }
  const db = await getDatabase();
  const savedImages = new Map<string, string | undefined>();
  const missingImageRefs = new Set<string>();
  let imagesExported = 0, conversationsWritten = 0;
  const total = plan.files.reduce((sum, file) => sum + file.messages.length, 0);
  let processed = 0;
  onProgress?.({ phase: "messages", processed, total });
  async function exportImage(dataUrl: string) {
    if (savedImages.has(dataUrl)) return savedImages.get(dataUrl);
    if (!rasterDataUrl(dataUrl)) { savedImages.set(dataUrl, undefined); return; }
    const [, format, encoded] = /^data:image\/([^;]+);base64,([\s\S]+)$/iu.exec(dataUrl)!;
    const extension = /^jpe?g$/iu.test(format) ? "jpg" : format.toLowerCase();
    const filename = (await hashContent(dataUrl)) + "." + extension;
    let binary: Uint8Array<ArrayBuffer>;
    try { binary = Uint8Array.from(atob(encoded), char => char.charCodeAt(0)); }
    catch { savedImages.set(dataUrl, undefined); return; }
    const images = await ensureImagesDir();
    const previous = await findFile(images, filename);
    const disk = previous?.size === binary.length ? new Uint8Array(await previous.arrayBuffer()) : undefined;
    if (!disk || binary.some((byte, index) => byte !== disk[index])) {
      await writeFile(images, filename, new Blob([binary]));
      imagesExported++;
    }
    const relative = "images/" + filename;
    savedImages.set(dataUrl, relative);
    return relative;
  }

  const assets = new Map<string, string | undefined>();
  for (const { filename, conversation, messages, aliases } of plan.files) {
    const savedReferences = new Map<string, string | null>();
    for (const message of messages) for (const source of message.imageSources ?? []) {
      const reference = originalImageReference(source.reference);
      const previous = savedReferences.get(reference);
      savedReferences.set(reference, previous === undefined || previous === source.assetId ? source.assetId : null);
    }
    const platform = headingText(platformName(conversation.platform, zh ? "zh-CN" : "en"));
    const date = new Date(conversation.sourceUpdatedAt ?? conversation.updatedAt);
    const updated = Number.isNaN(date.getTime()) ? (zh ? "未知" : "Unknown") : date.toISOString();
    const metadata = zh ? `平台: ${platform} · 更新时间: ${updated} · 消息数: ${messages.length}`
      : `Platform: ${platform} · Updated: ${updated} · Messages: ${messages.length}`;
    const lines = [`# ${headingText(conversation.title)}`, metadata,
      zh ? "本文件仅包含 ClearChat 中已保存且在项目范围内的消息。" : "This file contains saved messages within the project's source scope."];
    for (const [index, message] of messages.entries()) {
      let body = message.content;
      const byReference = new Map(message.imageSources?.map(source => [originalImageReference(source.reference), source.assetId]));
      for (const image of imageLinks(body).reverse()) {
        const reference = originalImageReference(image.source);
        const id = byReference.get(reference) ?? savedReferences.get(reference) ??
          (/^atlas-image:[a-z\d_-]+$/iu.test(image.source) ? reference : undefined);
        if (id && !assets.has(id)) assets.set(id, (await db.get("imageAssets", id))?.dataUrl);
        const data = id ? assets.get(id) : image.source;
        const relative = data ? await exportImage(data) : undefined;
        if (relative) body = body.slice(0, image.start) + relative + body.slice(image.end);
        else if (!/^images\//iu.test(image.source)) missingImageRefs.add(reference || image.source);
      }
      lines.push("### " + aliases[index], message.role, body.split(/\r?\n/u).map(line => "> " + line).join("\n"));
      processed++;
      if (processed % 20 === 0 && processed < total && index < messages.length - 1) {
        onProgress?.({ phase: "messages", processed, total });
      }
    }
    const body = lines.join("\n\n") + "\n\n";
    const existing = await findFile(dir, filename);
    const previous = existing ? await existing.text() : "";
    // An untouched conversation keeps its pinned handoff tag when another file changes.
    if (previous.replace(/<!-- chatatlas-handoff:v1 [\w-]+ -->\s*$/u, "") !== body &&
      await writeText(dir, filename, body + agentHandoffMarker(plan.handoff.id) + "\n", existing ?? null)) conversationsWritten++;
    onProgress?.({ phase: "messages", processed, total });
  }

  const keep = new Set(plan.files.map(file => file.filename));
  for await (const [name, entry] of (dir as DirectoryAccess).entries()) {
    if (entry.kind !== "file" || !/\.md$/iu.test(name) || /^index\.md$/iu.test(name) || keep.has(name)) continue;
    try { await dir.removeEntry(name); }
    catch (error) { if (!fileMissing(error)) throw error; }
  }
  return { imagesExported, imagesMissing: missingImageRefs.size, conversationsWritten };
}

async function writeConversationIndex(dir: FileSystemDirectoryHandle, plan: ReturnType<typeof describeChanges>, zh: boolean) {
  const escape = (value: string) => headingText(value).replace(/[[\]\\]/gu, "\\$&");
  const index = [
    zh ? "# 对话目录" : "# Conversation index",
    zh ? "当前项目来源按时间排列。移除的锚点供复核旧结论。" : "Current project sources are listed chronologically. Use removed anchors to review older conclusions.",
    ...plan.conversations.map(({ filename, title, platformName, messageCount, isNewConversation, added, edited, removed }) => {
      const path = linkName(filename);
      const links = (aliases: string[]) => aliases.map(alias => `[${alias}](${path}#${alias})`).join(", ");
      const status = isNewConversation ? (zh ? "新增对话" : "New conversation") : (zh ? "已有对话" : "Existing conversation");
      return `- [${escape(title)}](${path}) · ${escape(platformName)} · ${messageCount} ${zh ? "条消息" : "messages"} · ${status} · ${zh ? "新增" : "Added"} ${links(added) || "—"} · ${zh ? "变更" : "Edited"} ${links(edited) || "—"} · ${zh ? "移除" : "Removed"} ${removed.join(", ") || "—"}`;
    }),
    ...plan.removedConversations.map(({ filename, title, platformName, removed }) =>
      `- ${escape(title)} (${escape(filename)}) · ${escape(platformName)} · ${zh ? "已无导出消息 · 移除" : "No longer exported · Removed"} ${removed.join(", ")}`),
    ...plan.emptyConversations.map(({ title, platform }) =>
      `- ${escape(title)} · ${escape(platformName(platform, zh ? "zh-CN" : "en"))} · ${zh ? "空对话" : "Empty conversation"}`),
  ].join("\n\n") + "\n";
  await writeText(dir, "index.md", index);
}

const comparableDocument = (text: string) => text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n")
  .replace(/(?:^|\n)<!-- chatatlas-handoff:v1 [\w-]+ -->\s*$/u, "").replace(/^\n+|\n+$/gu, "");
const readHandoffId = (text: string) => /<!-- chatatlas-handoff:v1 ([\w-]{1,80}) -->/u.exec(text)?.[1];
type OutputRevision = { mtime: number; handoffId?: string };

async function consumedSources(state: WorkspaceProjectRecord, plan: Sources, revisions: OutputRevision[]) {
  let covered = state.consumedCovered ?? state.covered;
  let consumedAt = state.lastConsumedAt ?? 0;
  const db = await getDatabase();
  for (const revision of revisions.sort((a, b) => a.mtime - b.mtime)) {
    // An unmarked output can acknowledge the previous disk export, but not messages just fetched for this sync.
    if (!revision.handoffId && revision.mtime < state.lastSyncedAt) continue;
    let candidate = state.covered, capturedAt = state.lastSyncedAt;
    if (revision.handoffId === plan.handoff.id) {
      candidate = plan.covered;
      capturedAt = plan.handoff.createdAt ?? capturedAt;
    } else if (revision.handoffId) {
      const handoff = await db.get("agentMarkdownHandoffs", revision.handoffId);
      if (!handoff || handoff.projectId !== state.id || !handoff.id.startsWith("workspace-")) continue;
      const snapshots = await Promise.all(handoff.sources.map(async source => {
        const version = await db.get("sourceVersions", source.versionId);
        return version?.conversationId === source.conversationId
          ? agentSourceSnapshot(undefined, version.conversationId, version.messages) : undefined;
      }));
      if (snapshots.some(snapshot => !snapshot)) continue;
      candidate = snapshots.filter(snapshot => snapshot !== undefined);
      capturedAt = handoff.createdAt ?? capturedAt;
    }
    if (capturedAt >= consumedAt) {
      covered = candidate;
      consumedAt = capturedAt;
    }
  }
  return { consumedCovered: covered, lastConsumedAt: consumedAt };
}

async function readDiskDocument(dir: FileSystemDirectoryHandle) {
  const file = await findFile(dir, WORKSPACE_PROGRESS_FILENAME);
  if (!file) return;
  if (file.size > DOCUMENT_LIMIT) throw new Error("document_too_large");
  const bytes = await file.arrayBuffer();
  return { file, text: new TextDecoder().decode(bytes), hash: await hashContent(bytes) };
}

async function syncDocument(dir: FileSystemDirectoryHandle, project: FocusSession, state: WorkspaceProjectRecord, handoffMarker: string, options: WorkspaceSyncOptions):
  Promise<{ incomingDocument?: WorkspaceIncomingDocument; revision?: OutputRevision }> {
  const current = comparableDocument(currentAgentMarkdown(project));
  const title = project.sections.find(section => section.origin === "markdown")?.title ?? "";
  const currentHash = await hashContent(JSON.stringify([title, current]));
  const disk = await readDiskDocument(dir);
  const record = (hash: string, mtime: number) => {
    state.lastDocHash = hash;
    state.lastObservedDocHash = hash;
    state.lastDocMtime = mtime;
    state.lastProjectDocHash = currentHash;
  };
  if (options.pushDocument && options.expectedDocumentHash !== undefined && options.expectedDocumentHash !== (disk?.hash ?? null)) {
    throw new Error("disk_document_changed");
  }
  if (options.pushDocument && !current.trim()) throw new Error("project_document_empty");
  if ((options.pushDocument || !disk) && current.trim()) {
    const body = title && !/^#\s/u.test(current) ? "# " + headingText(title) + "\n\n" + current : current;
    const payload = body + "\n\n" + handoffMarker + "\n";
    if (new TextEncoder().encode(payload).length > DOCUMENT_LIMIT) throw new Error("document_too_large");
    if (!disk || disk.text !== payload) {
      await writeFile(dir, WORKSPACE_PROGRESS_FILENAME, payload, async () => {
        const latest = await readDiskDocument(dir);
        if (!latest || (disk ? latest.hash !== disk.hash : latest.file.size !== 0)) throw new Error("disk_document_changed");
      });
    }
    const written = await readDiskDocument(dir);
    if (!written || written.text !== payload) throw new Error("disk_document_changed");
    record(written.hash, written.file.lastModified);
    return options.pushDocument && (!disk || comparableDocument(disk.text) !== comparableDocument(payload))
      ? { revision: { mtime: written.file.lastModified } } : {};
  }
  if (!disk || disk.hash === state.lastDocHash) return {};
  const draft = await previewAgentMarkdown(project, disk.text, WORKSPACE_PROGRESS_FILENAME, true);
  const same = comparableDocument(disk.text) === current ||
    draft.sections.length === 1 && comparableDocument(draft.sections[0].body) === current &&
    (!/^#\s/u.test(disk.text) || draft.sections[0].title === title);
  const revision = disk.hash === state.lastObservedDocHash ? undefined
    : { mtime: disk.file.lastModified, handoffId: readHandoffId(disk.text) };
  state.lastObservedDocHash = disk.hash;
  if (same) { record(disk.hash, disk.file.lastModified); return { revision }; }
  return { revision, incomingDocument: { draft, hash: disk.hash, mtime: disk.file.lastModified,
    conflict: state.lastProjectDocHash === undefined ? !!current.trim() : currentHash !== state.lastProjectDocHash } };
}

async function scanPages(dir: FileSystemDirectoryHandle, projectId: string, plan: Sources, now: number) {
  const db = await getDatabase();
  const prior = (await db.getAllFromIndex("projectPages", "by-project", projectId)).filter(page => page.origin === "workspace");
  const byName = new Map(prior.map(page => [page.filename, page]));
  const seen = new Set<string>(), skipped: string[] = [], pages: ProjectPage[] = [], writes: ProjectPage[] = [];
  const revisions: OutputRevision[] = [];
  const sourceIds = plan.covered.map(source => source.id);
  const refsByHandoff = new Map<string, Awaited<ReturnType<typeof readAgentHandoffEvidence>>>();
  const scanDirs: FileSystemDirectoryHandle[] = [dir];
  const legacyPagesDir = await findDir(dir, "pages");
  if (legacyPagesDir) scanDirs.push(legacyPagesDir);
  for (const currentDir of scanDirs) {
    for await (const [filename, handle] of (currentDir as DirectoryAccess).entries()) {
      if (handle.kind !== "file" || !/\.html$/iu.test(filename) || seen.has(filename)) continue;
      seen.add(filename);
      let disk: File;
      try { disk = await (handle as FileSystemFileHandle).getFile(); }
      catch (error) { if (fileMissing(error)) { skipped.push(filename); continue; } throw error; }
      if (disk.size > WORKSPACE_HTML_LIMIT) { skipped.push(filename); continue; }
      const bytes = await disk.arrayBuffer();
      const html = new TextDecoder().decode(bytes);
      const contentHash = await hashContent(bytes);
      const before = byName.get(filename);
      if (before?.contentHash === contentHash) {
        const page = before.sourceMtime === disk.lastModified ? before : { ...before, sourceMtime: disk.lastModified };
        pages.push(page);
        if (page !== before) writes.push(page);
        continue;
      }
      const root = parse(html);
      const tag = (node: DefaultTreeAdapterMap["parentNode"] | undefined, name: string) =>
        node?.childNodes.find((child): child is DefaultTreeAdapterMap["element"] => "tagName" in child && child.tagName === name);
      const title = tag(tag(tag(root, "html"), "head"), "title")?.childNodes.map(child => "value" in child ? child.value : "").join("").trim();
      const markerId = readHandoffId(html);
      const handoffId = markerId ?? plan.handoff.id;
      if (!refsByHandoff.has(handoffId)) refsByHandoff.set(handoffId, await readAgentHandoffEvidence(projectId, handoffId));
      const { handoff, refs } = refsByHandoff.get(handoffId)!;
      const aliases = new Set(html.match(/\bm\d{4,}\b/gu));
      const evidence = Array.from(refs.entries()).flatMap(([key, ref]) => {
        const alias = key.split("#").at(-1)!;
        return aliases.has(alias) ? [{ ...ref, id: alias }] : [];
      });
      const page: ProjectPage = { id: before?.id ?? "workspace:" + await hashContent(JSON.stringify([projectId, filename])),
        projectId, kind: "custom", origin: "workspace", filename, sourceMtime: disk.lastModified, contentHash,
        title: title || filename.replace(/\.html$/iu, ""), version: (before?.version ?? 0) + 1, html, sourceMode: "conversations",
        sourceIds, covered: plan.covered, handoffId: handoff?.id, evidence, createdAt: before?.createdAt ?? now, updatedAt: now };
      pages.push(page);
      writes.push(page);
      revisions.push({ mtime: disk.lastModified, handoffId: markerId });
    }
  }
  const deleted = prior.filter(page => page.filename && !seen.has(page.filename));
  return { pages: pages.sort((a, b) => b.updatedAt - a.updatedAt || a.filename!.localeCompare(b.filename!)),
    skipped: skipped.sort(), writes, deleted, revisions };
}

export function createLocalWorkspace(options: { pickDirectory?: DirectoryPicker; rootStore?: RootStore } = {}) {
  const store = options.rootStore ?? rootStore;
  const picker = () => options.pickDirectory ?? getPicker();
  // Keep loaded handles in memory so requestPermission() runs synchronously under transient user activation.
  const liveRoots = new Map<string, WorkspaceRootRecord>();
  let queued: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    if (globalThis.navigator?.locks) return navigator.locks.request("specleaf-local-workspace", operation);
    const next = queued.then(operation);
    queued = next.catch(() => undefined);
    return next;
  }

  async function getWorkspaceRootStatus(projectId?: string): Promise<WorkspaceRootStatus> {
    if (!picker()) return { state: "unsupported" };
    const root = await store.read(projectId);
    const key = rootKey(projectId);
    if (!root) {
      liveRoots.delete(key);
      return { state: "unconfigured" };
    }
    liveRoots.set(key, root);
    const permission = await (root.handle as DirectoryAccess).queryPermission(writable);
    return { name: root.name, state: permission === "granted" ? "ready" : "needs_permission" };
  }

  async function pickWorkspaceRoot(projectId?: string): Promise<WorkspaceRootStatus> {
    const pick = picker();
    if (!pick) return { state: "unsupported" };
    let handle: FileSystemDirectoryHandle;
    try { handle = await pick(pickerOptions); }
    catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return getWorkspaceRootStatus(projectId);
      throw error;
    }
    return serialize(async () => {
      const existing = await store.read(projectId);
      const workspaceKey = existing && await handle.isSameEntry(existing.handle) ? existing.workspaceKey : crypto.randomUUID();
      const granted = await (handle as DirectoryAccess).queryPermission(writable) === "granted";
      if (granted) await updateRoot(handle);
      const record: WorkspaceRootRecord = { id: rootKey(projectId), handle, name: handle.name, updatedAt: Date.now(), workspaceKey };
      liveRoots.set(record.id, record);
      if (!liveRoots.has("root")) liveRoots.set("root", record);
      await store.write(record, projectId);
      notify(projectId);
      return { state: granted ? "ready" : "needs_permission", name: handle.name };
    });
  }

  async function ensureWorkspacePermission(projectId?: string): Promise<WorkspaceRootStatus> {
    if (!picker()) return { state: "unsupported" };
    const key = rootKey(projectId);
    const cached = liveRoots.get(key);
    if (cached) {
      try {
        const permission = await (cached.handle as DirectoryAccess).requestPermission(writable);
        notify(projectId);
        return { name: cached.name, state: permission === "granted" ? "ready" : "needs_permission" };
      } catch {
        // Fall through to re-read from IndexedDB in case the cached handle is stale.
      }
    }
    const root = await store.read(projectId);
    if (!root) {
      liveRoots.delete(key);
      return { state: "unconfigured" };
    }
    liveRoots.set(key, root);
    const handle = root.handle as DirectoryAccess;
    try {
      const current = await handle.queryPermission(writable);
      const permission = current === "granted" ? current : await handle.requestPermission(writable);
      notify(projectId);
      return { name: root.name, state: permission === "granted" ? "ready" : "needs_permission" };
    } catch {
      return { name: root.name, state: "needs_permission" };
    }
  }

  async function clearWorkspaceRoot(projectId?: string): Promise<void> {
    await serialize(async () => {
      liveRoots.delete(rootKey(projectId));
      await store.write(undefined, projectId);
      notify(projectId);
    });
  }

  async function refreshWorkspaceSkills(projectId?: string): Promise<WorkspaceRootStatus> {
    if (!picker()) return { state: "unsupported" };
    return serialize(async () => {
      const root = await store.read(projectId);
      if (!root) return { state: "unconfigured" };
      const permission = await (root.handle as DirectoryAccess).queryPermission(writable);
      if (permission !== "granted") return { name: root.name, state: "needs_permission" };
      await updateRoot(root.handle);
      notify(projectId);
      return { name: root.name, state: "ready" };
    });
  }

  function syncProjectWorkspace(project: FocusSession, syncOptions: WorkspaceSyncOptions): Promise<WorkspaceSyncResult> {
    return serialize(async () => {
      syncOptions.onProgress?.({ phase: "prepare" });
      const id = projectIdentity(project);
      const root = await store.read(id);
      if (!root) throw new Error("workspace_unconfigured");
      if (await (root.handle as DirectoryAccess).queryPermission(writable) !== "granted") throw new Error("workspace_needs_permission");
      await verifyProject(project);
      const { zh } = syncOptions;
      const old = await storedProject(id);
      const last = old?.workspaceKey === root.workspaceKey ? old : undefined;
      await updateRoot(root.handle);
      const projects = await root.handle.getDirectoryHandle("projects", { create: true });
      const { folderName, dir } = await resolveProjectFolder(projects, project.title, id, old?.folderName);
      const now = Date.now();
      const state: WorkspaceProjectRecord = { ...last, id, folderName, lastSyncedAt: last?.lastSyncedAt ?? 0,
        covered: last?.covered ?? [], workspaceKey: root.workspaceKey, conversations: old?.conversations ?? {},
        nextAliasIndex: old?.nextAliasIndex ?? 0 };

      const diskState = await findFile(dir, "state.json");
      if (diskState) {
        let owner: unknown;
        try { if (diskState.size <= DOCUMENT_LIMIT) owner = JSON.parse(await diskState.text())?.projectId; }
        catch { /* An unknown project state is left untouched. */ }
        if (owner !== id) throw new Error("workspace_folder_in_use");
      }
      const conversations = await dir.getDirectoryHandle("conversations", { create: true });
      const plan = await prepareSources(project, state, now);
      await verifyProject(project);
      state.conversations = plan.registry;
      state.nextAliasIndex = plan.nextAliasIndex;
      await retainSources(state, plan);
      const written = await writeConversations(conversations, plan, syncOptions);
      await verifyProject(project);
      const handoffMarker = agentHandoffMarker(plan.handoff.id);
      const { incomingDocument, revision } = await syncDocument(dir, project, state, handoffMarker, syncOptions);
      await updateGuide(dir, [
        "## " + headingText(project.title),
        zh ? "从 state.json 与 conversations/index.md 确认来源。用 clearchat-summarize 更新 项目进展.md，用 clearchat-interactive-page 在项目目录下创建或修订离线网页 .html（与 项目进展.md 同级）。" :
          "Read state.json and conversations/index.md to confirm the sources. Use clearchat-summarize to update 项目进展.md and clearchat-interactive-page to create or revise an offline `.html` file in the project directory (alongside 项目进展.md).",
        ...(project.goal.trim() ? [`${zh ? "项目目标" : "Project goal"} — ${headingText(project.goal)}`] : []),
        ...plan.files.map(file => `- [${headingText(file.conversation.title).replace(/[[\]\\]/gu, "\\$&")}](conversations/${linkName(file.filename)})`),
      ].join("\n\n"));
      if (syncOptions.readPages !== false) syncOptions.onProgress?.({ phase: "outputs" });
      const scanned = syncOptions.readPages === false ? { pages: [], skipped: [], writes: [], deleted: [], revisions: [] }
        : await scanPages(dir, id, plan, now);
      const consumed = await consumedSources(state, plan, revision ? [...scanned.revisions, revision] : scanned.revisions);
      const changes = describeChanges(plan, consumed.consumedCovered, zh);
      await verifyProject(project);
      await writeConversationIndex(conversations, changes, zh);
      const { conversations: active, removedConversations, ...summary } = changes;
      const json = { projectId: id, title: project.title, folderName, handoffId: plan.handoff.id, handoffMarker, syncedAt: now,
        covered: plan.covered, ...summary, conversations: active, removedConversations };
      await writeText(dir, "state.json", JSON.stringify(json, undefined, 2) + "\n", diskState ?? null);
      const tx = (await getDatabase()).transaction(["localWorkspaces", "projectPages"], "readwrite");
      for (const page of scanned.writes) await tx.objectStore("projectPages").put(page);
      for (const page of scanned.deleted) await tx.objectStore("projectPages").delete(page.id);
      await tx.objectStore("localWorkspaces").put({ ...state, ...consumed, covered: plan.covered, lastSyncedAt: now, lastHandoffId: plan.handoff.id });
      await tx.done;
      notify(id, !!(scanned.writes.length || scanned.deleted.length));
      return { folderRelativePath: "projects/" + folderName, ...written, ...summary, documentUpdated: !!incomingDocument,
        ...(incomingDocument && { incomingDocument }), pages: scanned.pages, skippedPages: scanned.skipped };
    });
  }

  async function countWorkspaceUnsyncedMessages(project: FocusSession) {
    const id = projectIdentity(project);
    const [root, last, inputs] = await Promise.all([store.read(id), storedProject(id), readAgentSources(agentProjectSourceIds(project))]);
    const baseline = new Map(root && last?.workspaceKey === root.workspaceKey ? last.covered.map(source => [source.id, source]) : []);
    const inScopeChanges = inputs.reduce((count, { conversation, messages }) => {
      if (!conversation) return count;
      const delta = agentMessageDelta(agentSourceSnapshot(project, conversation.id, messages), baseline.get(conversation.id));
      baseline.delete(conversation.id);
      return count + delta.added.length + delta.edited.length + delta.removed.length;
    }, 0);
    return inScopeChanges + [...baseline.values()].reduce((count, source) => count + Object.keys(source.messages).length, 0);
  }

  return { getWorkspaceRootStatus, pickWorkspaceRoot, ensureWorkspacePermission, clearWorkspaceRoot, refreshWorkspaceSkills, syncProjectWorkspace, countWorkspaceUnsyncedMessages };
}

export const { getWorkspaceRootStatus, pickWorkspaceRoot, ensureWorkspacePermission, clearWorkspaceRoot, refreshWorkspaceSkills, syncProjectWorkspace,
  countWorkspaceUnsyncedMessages } = createLocalWorkspace();
