import { agentMessageAlias } from "../shared/agent-markdown";
import type { AgentSourceSnapshot } from "../shared/agent-update";
import type { FocusEvidence, FocusSession } from "../shared/focus-session";
import { projectIdentity } from "../shared/project-continuation";
import type { ProjectPage, ProjectPageRun } from "../shared/project-pages";
import { sourceMessageSignature } from "../shared/source-signature";
import { wikiEvidenceTarget } from "../shared/wiki-evidence-link";
import { agentProjectSourceIds, agentSourceSnapshot, agentUpdateBaseline, countUnorganizedAgentMessages,
  currentAgentMarkdown, scopedAgentMessages, type AgentMarkdownHandoff } from "./agent-markdown";
import { getDatabase } from "./db";
import { isDeletedProject } from "./project-deletion";
import { sidecarProjectHead } from "./sidecar-projects";
import { sourceVersion, type SourceVersion } from "./source-versions";

export async function listProjectPages(projectId: string) {
  const pages = await (await getDatabase()).getAllFromIndex("projectPages", "by-project", projectId);
  return pages.sort((a, b) => b.updatedAt - a.updatedAt || b.version - a.version || a.id.localeCompare(b.id));
}
export async function getProjectPage(id: string) { return (await getDatabase()).get("projectPages", id); }
export async function getProjectPageRun(projectId: string) { return (await getDatabase()).get("projectPageRuns", projectId); }

export async function deleteProjectPage(id: string, projectId?: string) {
  const tx = (await getDatabase()).transaction("projectPages", "readwrite");
  const page = await tx.store.get(id);
  const matches = !!page && (projectId === undefined || page.projectId === projectId);
  if (matches) await tx.store.delete(id);
  await tx.done;
  return matches;
}

async function readSources(project: FocusSession, ids: string[]) {
  const scope = new Set(agentProjectSourceIds(project));
  const tx = (await getDatabase()).transaction(["conversations", "messages"], "readonly");
  const entries = await Promise.all(ids.filter(id => scope.has(id)).map(async id => {
    const [chat, messages] = await Promise.all([tx.objectStore("conversations").get(id),
      tx.objectStore("messages").index("by-conversation").getAll(id)]);
    return { id, chat, messages: chat ? messages : [] };
  }));
  await tx.done;
  return entries;
}

export async function countPageUnorganizedMessages(page: ProjectPage, project: FocusSession) {
  if (page.projectId !== projectIdentity(project)) return 0;
  const sources = await readSources(project, page.sourceIds);
  return countUnorganizedAgentMessages(sources.map(({ id, messages }) => agentSourceSnapshot(project, id, messages)), page.covered);
}

export interface ProjectPageMaterial {
  sourceIds: string[];
  covered: AgentSourceSnapshot[];
  checkedSources: AgentSourceSnapshot[];
  evidence: FocusEvidence[];
  document?: string;
  excerpts: Array<{ heading: string; title: string; role: string; content: string }>;
  handoff?: AgentMarkdownHandoff;
  versions: SourceVersion[];
}

export async function prepareProjectPageMaterial(project: FocusSession, sourceMode: ProjectPage["sourceMode"],
  sourceIds: string[], base?: ProjectPage, refine = false): Promise<ProjectPageMaterial> {
  const material: ProjectPageMaterial = { sourceIds, covered: base?.covered ?? [], checkedSources: [],
    evidence: [...base?.evidence ?? []], excerpts: [], versions: [] };
  if (refine) return material;

  const projectId = projectIdentity(project);
  const now = Date.now();
  let nextAlias = 0;
  for (const ref of material.evidence) nextAlias = Math.max(nextAlias, Number(ref.id.slice(1)) || 0);
  if (!base && sourceMode === "project_doc") {
    const document = currentAgentMarkdown(project);
    const allowed = new Set(sourceIds.length ? sourceIds : agentProjectSourceIds(project));
    const refs = new Map(project.evidence.filter(ref => allowed.has(ref.conversationId) &&
      (project.scope?.kind !== "goal" || !project.sourceConversationIds.includes(ref.conversationId) ||
        project.scope.blocks?.some(block => block.conversationId === ref.conversationId && block.messageIds.includes(ref.messageId))))
      .map(ref => [ref.id, ref]));
    const aliases = new Map<string, string>();
    material.document = document.replace(/(#atlas-original-[^\s)>\]]+)/gu, href => {
      const id = wikiEvidenceTarget(href)?.id;
      const ref = id ? refs.get(id) : undefined;
      if (!ref) return "#unavailable-source";
      let alias = aliases.get(ref.id);
      if (!alias) {
        alias = agentMessageAlias(nextAlias++);
        aliases.set(ref.id, alias);
        material.evidence.push({ ...ref, id: alias });
      }
      return "#" + alias;
    });
    material.covered = (await agentUpdateBaseline(project)).filter(source => allowed.has(source.id));
    if (!sourceIds.length) material.sourceIds = [...new Set([...material.covered.map(source => source.id),
      ...material.evidence.map(ref => ref.conversationId)])];
    const sources: AgentMarkdownHandoff["sources"] = material.evidence.flatMap(ref => ref.sourceVersionId
      ? [{ conversationId: ref.conversationId, title: ref.title, versionId: ref.sourceVersionId, messageIds: [ref.messageId] }] : []);
    if (sources.length) material.handoff = { id: crypto.randomUUID(), projectId, createdAt: now, includesCurrentDocument: true, sources };
    return material;
  }

  const sources = await readSources(project, sourceIds);
  const previous = new Map(material.covered.map(source => [source.id, source]));
  const handoff: AgentMarkdownHandoff = { id: crypto.randomUUID(), projectId, createdAt: now, sources: [] };
  for (const { id, chat, messages } of sources) {
    const snapshot = agentSourceSnapshot(project, id, messages);
    material.checkedSources.push(snapshot);
    if (!chat) continue;
    const known = previous.get(id)?.messages;
    const version = sourceVersion(id, scopedAgentMessages(project, id, messages), now);
    const changed = version.messages.filter(message => !known || !Object.hasOwn(known, message.id) ||
      known[message.id] !== snapshot.messages[message.id]);
    if (!changed.length) continue;
    material.versions.push(version);
    handoff.sources.push({ conversationId: id, title: chat.title, versionId: version.id, messageIds: changed.map(message => message.id) });
    for (const message of changed) {
      const alias = agentMessageAlias(nextAlias++);
      material.excerpts.push({ heading: "### #" + alias, title: chat.title, role: message.role, content: message.content });
      material.evidence.push({ id: alias, conversationId: id, messageId: message.id, title: chat.title,
        excerpt: message.content.slice(0, 180).trim(), sourceSignature: sourceMessageSignature(message.content), sourceVersionId: version.id });
    }
  }
  material.covered = material.checkedSources;
  if (handoff.sources.length) material.handoff = handoff;
  return material;
}

/** Commit the version, its pinned evidence, and the run state together after checking the inputs. */
export async function saveProjectPage(page: ProjectPage, run: ProjectPageRun, project: FocusSession,
  material: ProjectPageMaterial, signal: AbortSignal) {
  const db = await getDatabase();
  if (signal.aborted) return false;
  const tx = db.transaction(["focusSessions", "canvases", "projectPages", "projectPageRuns",
    "agentMarkdownHandoffs", "sourceVersions", "messages", "conversations"], "readwrite");
  const abort = () => { try { tx.abort(); } catch { /* The transaction has already settled. */ } };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const head = sidecarProjectHead(await tx.objectStore("focusSessions").getAll(), project);
    const canvas = head?.canvasId ? await tx.objectStore("canvases").get(head.canvasId) : undefined;
    const base = page.previousId ? await tx.objectStore("projectPages").get(page.previousId) : undefined;
    const valid = head && (!head.canvasId || canvas && !isDeletedProject(canvas)) &&
      (!page.previousId || base?.projectId === page.projectId) &&
      (material.document === undefined || head.id === project.id && head.updatedAt === project.updatedAt);
    const allowed = new Set(head ? agentProjectSourceIds(head) : []);
    const matches = valid && (await Promise.all(material.checkedSources.map(async ({ id, fingerprint }) => {
      if (!allowed.has(id)) return false;
      const [chat, messages] = await Promise.all([tx.objectStore("conversations").getKey(id),
        tx.objectStore("messages").index("by-conversation").getAll(id)]);
      return agentSourceSnapshot(head, id, chat ? messages : []).fingerprint === fingerprint;
    }))).every(Boolean);
    if (!matches) { await tx.done; return false; }
    for (const version of material.versions) {
      if (!await tx.objectStore("sourceVersions").getKey(version.id)) await tx.objectStore("sourceVersions").add(version);
    }
    if (material.handoff) await tx.objectStore("agentMarkdownHandoffs").add(material.handoff);
    await tx.objectStore("projectPages").add(page);
    await tx.objectStore("projectPageRuns").put(run);
    await tx.done;
    return true;
  } catch (error) {
    abort();
    await tx.done.catch(() => undefined);
    if (signal.aborted) return false;
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
