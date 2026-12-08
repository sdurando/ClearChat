import type { AtlasMessage } from "../shared/messages";
import { handoffPageMatches } from "../shared/handoff-page";
import { projectIdentity } from "../shared/project-continuation";
import { AUTO_FILE_LIMIT, decodeProjectChunk, encodeProjectChunk, PROJECT_FILE_CHUNK, PROJECT_FILE_LIMIT, PROJECT_PROGRESS_MAX_BYTES, projectProgressFilename, supportedProjectFile, type ProjectFileAttachResult, type ProjectFileInfo } from "../shared/project-files";
import { projectProgressMarkdown } from "../sidecar/project-context";
import { agentDraftSourcesMatch } from "../storage/agent-markdown";
import { getDatabase } from "../storage/db";
import { isDeletedProject } from "../storage/project-deletion";
import { saveProjectFile, uploadProjects } from "../storage/project-desk";
import { getSidecarProjectHead } from "../storage/sidecar-projects";

type FileRequest = Extract<AtlasMessage, {
  type: "ATLAS_PROJECT_FILE_CONTEXT" | "ATLAS_PROJECT_FILE_START" | "ATLAS_PROJECT_FILE_CHUNK" |
    "ATLAS_PROJECT_FILE_FINISH" | "ATLAS_PROJECT_FILE_REUSE" | "ATLAS_PROJECT_FILE_DROP" | "ATLAS_PROJECT_DOCUMENT_ATTACH";
}>;
interface Page { tabId: number; conversationId: string; pageUrl?: string }
type Expiration = ReturnType<typeof setTimeout>;
const incoming = new Map<string, Page & { projectId: string; info: ProjectFileInfo; manual: boolean; bytes: Uint8Array<ArrayBuffer>; offset: number; documentId?: string; expiration: Expiration }>();
type ArmedDrag =
  | (Page & { kind: "file"; projectId: string; fileId: string; expiration: Expiration })
  | (Page & { kind: "document"; projectId: string; versionId: string; updatedAt: number; zh: boolean; draftToken?: string; expiration: Expiration });
const drags = new Map<string, ArmedDrag>();

async function pageMatches(page: Page) {
  const tab = await chrome.tabs.get(page.tabId);
  if (!handoffPageMatches(tab.url, page.conversationId) || page.pageUrl !== undefined && tab.url !== page.pageUrl) throw new Error("Chat changed");
  return tab;
}

async function reusableFile(projectId: string, fileId: string) {
  const db = await getDatabase();
  const [file, canvas] = await Promise.all([db.get("projectFiles", fileId), db.get("canvases", projectId)]);
  if (!file?.projectIds.includes(projectId)) return undefined;
  if (canvas) return !isDeletedProject(canvas) ? file : undefined;
  const sessions = await db.getAll("focusSessions");
  const live = sessions.find(item => item.mode === "work" && item.status !== "preview" && !item.deletedAt && !item.ledgerTest && projectIdentity(item) === projectId);
  if (!live) return undefined;
  if (live.canvasId) {
    const owned = await db.get("canvases", live.canvasId);
    if (!owned || isDeletedProject(owned)) return undefined;
  }
  return file;
}

async function reuseFile(page: Page, projectId: string, fileId: string, token = crypto.randomUUID() as string): Promise<ProjectFileAttachResult> {
  if (!(await pageMatches(page).catch(() => undefined))?.active) return { ok: false, reason: "chat-changed" };
  const file = await reusableFile(projectId, fileId);
  if (!file) return { ok: false, reason: "transfer-failed" };
  return transferFile(page, file, token);
}

async function transferFile(page: Page, file: ProjectFileInfo & { blob: Blob }, token = crypto.randomUUID() as string): Promise<ProjectFileAttachResult> {
  const { name, type, size } = file;
  for (let offset = 0; offset < size; offset += PROJECT_FILE_CHUNK) {
    const chunk = new Uint8Array(await file.blob.slice(offset, offset + PROJECT_FILE_CHUNK).arrayBuffer());
    const result = await chrome.tabs.sendMessage(page.tabId, {
      type: "ATLAS_PROJECT_FILE_RECEIVE", conversationId: page.conversationId, token, offset,
      data: encodeProjectChunk(chunk), ...(offset === 0 ? { info: { name, type, size } } : {}),
      ...(page.pageUrl !== undefined && { pageUrl: page.pageUrl }),
    } satisfies AtlasMessage, { frameId: 0 }).catch(() => ({ ok: false, reason: "page-unavailable" } as const)) as ProjectFileAttachResult | undefined;
    if (!result) return { ok: false, reason: "page-unavailable" };
    if (!result.ok) return result;
  }
  return { ok: true };
}

async function buildProjectDocumentFile(request: {
  projectId: string; versionId: string; updatedAt: number; zh: boolean; draftToken?: string;
}): Promise<{ ok: true; file: ProjectFileInfo & { blob: Blob } } | Extract<ProjectFileAttachResult, { ok: false }>> {
  const project = await getSidecarProjectHead(request.projectId);
  if (!project || project.id !== request.versionId || project.updatedAt !== request.updatedAt) return { ok: false, reason: "document-changed" };
  let attachment = project;
  if (request.draftToken !== undefined) {
    const db = await getDatabase();
    const draft = (await db.get("agentUpdates", request.projectId))?.draft;
    if (!draft || draft.token !== request.draftToken || draft.baseId !== project.id || draft.baseUpdatedAt !== project.updatedAt ||
      !await agentDraftSourcesMatch(project, draft.sources, id => db.getAllFromIndex("messages", "by-conversation", id))) {
      return { ok: false, reason: "document-changed" };
    }
    attachment = { ...project, sections: draft.update.sections };
  }
  const text = projectProgressMarkdown(attachment);
  if (!text) return { ok: false, reason: "transfer-failed" };
  const blob = new Blob([text + "\n"], { type: "text/markdown" });
  if (blob.size > PROJECT_PROGRESS_MAX_BYTES) return { ok: false, reason: "transfer-failed" };
  return { ok: true, file: { name: projectProgressFilename(request.zh === true), type: blob.type, size: blob.size, blob } };
}

export async function handleProjectFile(message: FileRequest, sender: chrome.runtime.MessageSender) {
  if (message.type === "ATLAS_PROJECT_FILE_REUSE" || message.type === "ATLAS_PROJECT_DOCUMENT_ATTACH") {
    const tabId = message.tabId;
    const sidebar = sender.url && new URL(sender.url);
    if (tabId === undefined || !sidebar || `${sidebar.protocol}//${sidebar.host}${sidebar.pathname}` !== chrome.runtime.getURL("sidecar.html") ||
      sidebar.searchParams.get("native") !== "1" || sidebar.searchParams.has("tabId") && sidebar.searchParams.get("tabId") !== String(tabId)) return { ok: false, reason: "chat-changed" };
    const page = { tabId, conversationId: message.conversationId };
    if (message.type === "ATLAS_PROJECT_DOCUMENT_ATTACH") {
      const reviewed = { ...page, pageUrl: message.pageUrl };
      const tab = await pageMatches(reviewed).catch(() => undefined);
      if (!tab?.active || !tab.url) return { ok: false, reason: "chat-changed" };
      const built = await buildProjectDocumentFile(message);
      if (!built.ok) return built;
      if (message.token) {
        if (!/^[\da-f-]{36}$/iu.test(message.token)) return { ok: false, reason: "transfer-failed" };
        const token = message.token;
        const expiration = setTimeout(() => drags.delete(token), 60_000);
        drags.set(token, {
          ...page, pageUrl: tab.url, kind: "document",
          projectId: message.projectId, versionId: message.versionId, updatedAt: message.updatedAt,
          zh: message.zh === true, draftToken: message.draftToken, expiration,
        });
        const { name, type, size } = built.file;
        return chrome.tabs.sendMessage(tabId, {
          type: "ATLAS_PROJECT_FILE_DRAG_READY", conversationId: page.conversationId, token, info: { name, type, size },
        } satisfies AtlasMessage, { frameId: 0 }).catch(() => ({ ok: false, reason: "page-unavailable" }));
      }
      const target = { ...page, pageUrl: tab.url };
      if (!(await pageMatches(target).catch(() => undefined))?.active) return { ok: false, reason: "chat-changed" };
      return transferFile(target, built.file);
    }
    if (message.token) {
      if (!/^[\da-f-]{36}$/iu.test(message.token)) return { ok: false, reason: "transfer-failed" };
      const token = message.token;
      const expiration = setTimeout(() => drags.delete(token), 60_000);
      drags.set(token, { ...page, kind: "file", projectId: message.projectId, fileId: message.fileId, expiration });
      const file = await reusableFile(message.projectId, message.fileId);
      if (!file || !(await pageMatches(page).catch(() => undefined))?.active) return { ok: false, reason: "chat-changed" };
      const { name, type, size } = file;
      return chrome.tabs.sendMessage(tabId, {
        type: "ATLAS_PROJECT_FILE_DRAG_READY", conversationId: page.conversationId, token, info: { name, type, size },
      } satisfies AtlasMessage, { frameId: 0 }).catch(() => ({ ok: false, reason: "page-unavailable" }));
    }
    return reuseFile(page, message.projectId, message.fileId);
  }

  const tabId = sender.tab?.id;
  if (tabId === undefined || sender.frameId !== 0) return { ok: false };
  if (message.type === "ATLAS_PROJECT_FILE_CHUNK" || message.type === "ATLAS_PROJECT_FILE_FINISH") {
    const active = incoming.get(message.token);
    if (!active || active.tabId !== tabId || active.documentId !== sender.documentId) return { ok: false };
    if (message.type === "ATLAS_PROJECT_FILE_CHUNK") {
      const chunk = decodeProjectChunk(message.data);
      if (!chunk.length || active.offset !== message.offset || active.offset + chunk.length > active.bytes.length) return { ok: false };
      active.bytes.set(chunk, active.offset);
      active.offset += chunk.length;
      return { ok: true };
    }
    incoming.delete(message.token);
    clearTimeout(active.expiration);
    await pageMatches(active);
    const allowed = (await uploadProjects(active.conversationId)).some(item => item.id === active.projectId && (active.manual || item.auto));
    if (!allowed || active.offset !== active.info.size) return { ok: false };
    await saveProjectFile(active.projectId, active.info, active.bytes.buffer, active.manual);
    void chrome.runtime.sendMessage({ type: "ATLAS_PROJECT_FILES_CHANGED", projectId: active.projectId } satisfies AtlasMessage).catch(() => undefined);
    return { ok: true };
  }

  const page = { tabId, conversationId: message.conversationId };
  if (message.type === "ATLAS_PROJECT_FILE_DROP") {
    const drag = drags.get(message.token);
    if (!drag || drag.tabId !== tabId || drag.conversationId !== page.conversationId) return { ok: false, reason: "drag-expired" };
    drags.delete(message.token);
    clearTimeout(drag.expiration);
    if (drag.kind === "document") {
      const target = { ...page, pageUrl: drag.pageUrl };
      if (!(await pageMatches(target).catch(() => undefined))?.active) return { ok: false, reason: "chat-changed" };
      const built = await buildProjectDocumentFile(drag);
      if (!built.ok) return built;
      return transferFile(target, built.file, message.token);
    }
    return reuseFile(page, drag.projectId, drag.fileId, message.token);
  }
  await pageMatches(page);
  const projects = await uploadProjects(page.conversationId);
  if (message.type === "ATLAS_PROJECT_FILE_CONTEXT") return { ok: true, projects };
  const { info, manual, projectId } = message;
  if (!info || !supportedProjectFile(info) || info.size > (manual ? PROJECT_FILE_LIMIT : AUTO_FILE_LIMIT) ||
    !projects.some(item => item.id === projectId && (manual || item.auto)) || incoming.size >= 4) return { ok: false };
  const token = crypto.randomUUID();
  const expiration = setTimeout(() => incoming.delete(token), 120_000);
  incoming.set(token, { ...page, projectId, info, manual, bytes: new Uint8Array(info.size), offset: 0, documentId: sender.documentId, expiration });
  return { ok: true, token };
}
