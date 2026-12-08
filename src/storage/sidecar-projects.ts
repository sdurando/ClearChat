import type { FocusSection, FocusSession } from "../shared/focus-session";
import { agentDocumentId, type AgentMarkdownDraft } from "../shared/agent-markdown";
import type { WikiWritingMode } from "../shared/wiki-knowledge";
import { projectIdentity, sameProject } from "../shared/project-continuation";
import { notifyProjectChange } from "../shared/project-change-notification";
import { getDatabase } from "./db";
import { deleteProject, isDeletedProject } from "./project-deletion";
import { agentDraftSourcesMatch } from "./agent-markdown";
import { notifyAgentUpdates } from "./agent-updates";

export function sidecarProjectHead(sessions: FocusSession[], project: FocusSession) {
  return sessions.filter(item => item.mode === "work" && sameProject(item, project) && !item.deletedAt && !item.ledgerTest && item.status !== "preview")
    .sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt)[0];
}

export async function getSidecarProjectHead(projectId: string) {
  const db = await getDatabase();
  const sessions = await db.getAll("focusSessions");
  const project = sessions.find(item => projectIdentity(item) === projectId && item.mode === "work");
  if (!project) return;
  const head = sidecarProjectHead(sessions, project);
  if (head?.canvasId) {
    const canvas = await db.get("canvases", head.canvasId);
    if (!canvas || isDeletedProject(canvas)) return;
  }
  return head;
}

export async function trashSidecarProject(project: FocusSession) {
  if (project.canvasId) return deleteProject(project.canvasId);
  const tx = (await getDatabase()).transaction("focusSessions", "readwrite");
  const versions = await tx.store.getAll();
  const deletedAt = Date.now();
  await Promise.all(versions.filter(version => !version.canvasId && sameProject(version, project)
    && version.mode === "work" && !version.deletedAt && !version.ledgerTest)
    .map(version => tx.store.put({ ...version, deletedAt })));
  await tx.done;
  notifyProjectChange({type:"ATLAS_PROJECT_TRASHED", projectId:project.rootSessionId ?? project.id});
}

async function changeSidecarProject(project: FocusSession, zh: boolean, change: (current: FocusSession) => FocusSession, agentToken?: string) {
  const db = await getDatabase();
  const stores: ("focusSessions" | "canvases" | "agentUpdates" | "messages")[] = ["focusSessions", "canvases"];
  if (agentToken) stores.push("agentUpdates", "messages");
  const tx = db.transaction(stores, "readwrite");
  const sessions = tx.objectStore("focusSessions");
  try {
    const [all, canvas] = await Promise.all([sessions.getAll(), project.canvasId ? tx.objectStore("canvases").get(project.canvasId) : undefined]);
    const current = sidecarProjectHead(all, project);
    if (!current || current.id !== project.id || project.canvasId && (!canvas || isDeletedProject(canvas))) {
      throw new Error(zh ? "项目版本已变化。请复制草稿并打开最新版。" : "The project version changed. Copy your draft and reopen the latest version.");
    }
    const settings = agentToken ? await tx.objectStore("agentUpdates").get(projectIdentity(current)) : undefined;
    const draft = settings?.draft;
    if (agentToken) {
      const stale = zh ? "正文或来源已更新。请生成一份新草稿。" : "The document or its sources changed. Generate a fresh draft.";
      if (!draft || draft.token !== agentToken || draft.baseId !== current.id || draft.baseUpdatedAt !== current.updatedAt) throw new Error(stale);
      const messages = tx.objectStore("messages").index("by-conversation");
      if (!await agentDraftSourcesMatch(current, draft.sources, id => messages.getAll(id))) throw new Error(stale);
    }
    const saved = draft ? applyMarkdownDraft(current, draft.update) : change(current);
    if (saved !== current) await sessions.put(saved);
    if (settings && draft) await tx.objectStore("agentUpdates").put({ ...settings, status: settings.dueAt ? "queued" : "current",
      covered: draft.sources, draft: undefined });
    await tx.done;
    if (settings) await notifyAgentUpdates();
    if (saved !== current) notifyProjectChange({type:"ATLAS_PROJECT_VERSION_SAVED"});
    return saved;
  } catch (error) {
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export function setSidecarWritingMode(project: FocusSession, mode: WikiWritingMode, zh: boolean) {
  return changeSidecarProject(project, zh, current => current.sidecarWritingMode === mode ? current : { ...current, sidecarWritingMode: mode });
}

export function saveManualWikiChapter(project: FocusSession, chapter: FocusSection | undefined, title: string, body: string, zh: boolean) {
  return changeSidecarProject(project, zh, current => {
    const existing = chapter && current.sections.find(section => section.id === chapter.id);
    if (chapter && (!existing || existing.title !== chapter.title || existing.body !== chapter.body || existing.wikiDisplayTitle !== chapter.wikiDisplayTitle)) {
      throw new Error(zh ? "本章已被修改。请复制草稿并打开最新版。" : "The chapter changed. Copy your draft and reopen the latest version.");
    }
    const now = Math.max(Date.now(), current.updatedAt + 1, current.createdAt + 1);
    const name = title.trim();
    if (!name) throw new Error(zh ? "请输入章节标题。" : "Enter a section title.");
    const updated: FocusSection = existing
      ? { ...existing, title: name, wikiDisplayTitle: existing.wikiDisplayTitle && name !== existing.title ? name : existing.wikiDisplayTitle, body, userEdited: true }
      : { id: crypto.randomUUID(), title: name, body, transition: "", evidenceIds: [], kind: "finding", origin: "user", userEdited: true };
    const sections = existing ? current.sections.map(section => section.id === existing.id ? updated : section) : [...current.sections, updated];
    return { ...current, id: crypto.randomUUID(), rootSessionId: current.rootSessionId ?? current.id, previousSessionId: current.id,
      createdAt: now, updatedAt: now, sections, activeSectionId: updated.id, wikiOverview: undefined, continuationUpdate: undefined };
  });
}

function documentVersion(current: FocusSession, sections: FocusSection[], document: FocusSection, evidence = current.evidence): FocusSession {
  const now = Math.max(Date.now(), current.updatedAt + 1, current.createdAt + 1);
  const ids = new Set(sections.map(section => section.id));
  return { ...current, id: crypto.randomUUID(), rootSessionId: current.rootSessionId ?? current.id, previousSessionId: current.id,
    createdAt: now, updatedAt: now, sections, activeSectionId: document.id,
    wikiOrder: current.wikiOrder?.filter(id => ids.has(id)), evidence, wikiOverview: undefined, continuationUpdate: undefined };
}

export function saveAgentMarkdown(project: FocusSession, draft: AgentMarkdownDraft, zh: boolean) {
  return changeSidecarProject(project, zh, current => applyMarkdownDraft(current, draft));
}

export function applyLocalAgentDraft(project: FocusSession, token: string, zh: boolean) {
  return changeSidecarProject(project, zh, current => current, token);
}

function applyMarkdownDraft(current: FocusSession, draft: AgentMarkdownDraft) {
  const document = draft.sections[0];
  const imported = current.sections.filter(section => section.origin === "markdown");
  if (!document || imported.length === 1 && imported[0].id === document.id && imported[0].body === document.body) return current;
  const evidence = new Map(current.evidence.map(ref => [ref.id, ref]));
  for (const ref of draft.evidence) evidence.set(ref.id, ref);
  const sections = current.sections.filter(section => section.origin !== "markdown");
  return documentVersion(current, [...sections, document], document, [...evidence.values()]);
}

export function saveProjectMarkdownText(project: FocusSession, title: string, body: string, zh: boolean) {
  return changeSidecarProject(project, zh, current => {
    if (!body.trim()) throw Error(zh ? "请输入文档正文。" : "Enter some Markdown for the document.");
    const document: FocusSection = { id: agentDocumentId(body), title, body, transition: "", kind: "finding", origin: "markdown", userEdited: true,
      evidenceIds: [...new Set(current.sections.flatMap(section => section.evidenceIds))] };
    return documentVersion(current, [document], document);
  });
}

export function clearProjectMarkdownDocument(project: FocusSession, zh: boolean) {
  return changeSidecarProject(project, zh, current => {
    if (!current.sections.length) return current;
    const now = Math.max(Date.now(), current.updatedAt + 1, current.createdAt + 1);
    return {
      ...current,
      id: crypto.randomUUID(),
      rootSessionId: current.rootSessionId ?? current.id,
      previousSessionId: current.id,
      createdAt: now,
      updatedAt: now,
      sections: [],
      activeSectionId: "",
      wikiOrder: [],
      wikiOverview: undefined,
      continuationUpdate: undefined,
    };
  });
}

export function appendProjectConclusion(project: FocusSession, conclusion: string, zh: boolean) {
  return changeSidecarProject(project, zh, current => {
    const text = conclusion.trim();
    if (!text) return current;
    const ranks = new Map((current.wikiOrder ?? []).map((id, index) => [id, index]));
    const documents = current.sections.filter(section => section.origin === "markdown")
      .sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
    const addition = `## ${zh ? "采纳结论" : "Adopted conclusion"}\n\n${text}`;
    const original = documents.map(document => document.body).join("\n\n").trimEnd();
    if (original.endsWith(addition)) return current;
    const body = [original, addition].filter(Boolean).join("\n\n");
    const document: FocusSection = { id: agentDocumentId(body), title: documents[0]?.title ?? current.title, body, transition: "", kind: "finding",
      origin: "markdown", userEdited: true, evidenceIds: [...new Set(documents.flatMap(item => item.evidenceIds))] };
    const sections = current.sections.filter(section => section.origin !== "markdown");
    return documentVersion(current, [...sections, document], document);
  });
}
