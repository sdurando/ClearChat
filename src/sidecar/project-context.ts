import type { RootContent } from "mdast";
import { projectDocumentBlocks } from "../canvas/project-document-markdown";
import { readAgentMarkdown } from "../shared/agent-markdown";
import type { FocusSession } from "../shared/focus-session";
import { wikiEvidenceTarget } from "../shared/wiki-evidence-link";

function documentProjection(project: FocusSession) {
  const blocks = projectDocumentBlocks(project);
  const imported = blocks.filter(block => block.section.origin === "markdown");
  const body = (imported.length ? imported : blocks).map(block => block.body).join("\n\n");
  const { source, tree } = readAgentMarkdown(body);
  const links: Array<{ start: number; end: number; label: string }> = [];
  const walk = (node: RootContent) => {
    if (node.type === "link" && wikiEvidenceTarget(node.url) && node.position && node.children.length) {
      const first = node.children[0].position, last = node.children.at(-1)?.position;
      links.push({ start: node.position.start.offset!, end: node.position.end.offset!,
        label: first && last ? source.slice(first.start.offset, last.end.offset) : "" });
    } else if ("children" in node) {
      node.children.forEach(walk);
    }
  };
  for (const node of tree.children) {
    if (node.type === "html" && node.position && /^<!-- chatatlas-handoff:v1 [\w-]+ -->$/u.test(node.value.trim())) {
      links.push({ start: node.position.start.offset!, end: node.position.end.offset!, label: "" });
    } else walk(node);
  }
  function slice(start: number, end: number, labels: boolean) {
    let first = 0, last = links.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (links[middle].start < start) first = middle + 1;
      else last = middle;
    }
    let cursor = start;
    const parts: string[] = [];
    for (let index = first; index < links.length && links[index].end <= end; index++) {
      const link = links[index];
      parts.push(source.slice(cursor, link.start), labels ? link.label : "");
      cursor = link.end;
    }
    return [...parts, source.slice(cursor, end)].join("");
  }
  const passages: Array<{ heading: string; content: string; key: string }> = [];
  let heading = "";
  for (const node of tree.children) {
    for (const block of node.type === "list" ? node.children : [node]) {
      if (!block.position || block.type === "html" || block.type === "definition") continue;
      const { start, end } = block.position;
      const key = slice(start.offset!, end.offset!, false).replace(/[ \t]+$/gmu, "").trim();
      if (!key) continue;
      const content = slice(start.offset!, end.offset!, true);
      if (block.type === "heading") {
        heading = key.replace(/^#{1,6}\s*/u, "").split("\n")[0];
      }
      passages.push({ heading: block.type === "heading" ? "" : heading, key: JSON.stringify([heading, key]), content });
    }
  }
  return { markdown: slice(0, source.length, true).trim(), passages };
}

type Passage = ReturnType<typeof documentProjection>["passages"][number];

function unmatched(passages: Passage[], baseline: Passage[]) {
  const counts = new Map<string, number>();
  for (const passage of baseline) counts.set(passage.key, (counts.get(passage.key) ?? 0) + 1);
  return passages.filter(({ key }) => {
    const count = counts.get(key) ?? 0;
    if (count) counts.set(key, count - 1);
    return !count;
  });
}

function excerpts(passages: Passage[], heading: string, zh: boolean) {
  if (!passages.length) return [];
  const excerpts = passages.slice(0, 6).map(passage => {
    const content = passage.content.length > 900 ? passage.content.slice(0, 900) + "…" : passage.content;
    return [passage.heading ? `**${passage.heading.slice(0, 100)}**\n` : "",
      content.split("\n").map(line => `> ${line}`).join("\n")].join("");
  });
  const omitted = passages.length - excerpts.length;
  return [`## ${heading}`, ...excerpts, ...(omitted ? [zh ? `另有 ${omitted} 处，请查看项目正文。` : `${omitted} more passages. See the full project document.`] : [])];
}

export function projectContext(project: FocusSession, previous: FocusSession | undefined, zh: boolean) {
  const current = documentProjection(project);
  const prior = previous?.sections.length ? documentProjection(previous) : undefined;
  if (!prior?.passages.length) return { document: current.markdown, update: "" };
  const added = unmatched(current.passages, prior.passages);
  const removed = unmatched(prior.passages, current.passages);
  const count = added.length + removed.length;
  const update = count ? [zh ? `# ${project.title} · 本轮更新` : `# ${project.title} · Latest update`,
    zh ? "以下为最近两份已保存正文的差异。" : "Excerpts from the two most recent saved documents.",
    ...excerpts(added, zh ? "最新版中的变化" : "Changes in the latest version", zh),
    ...excerpts(removed, zh ? "上一版中被替换或删去的内容" : "Replaced or removed from the previous version", zh)].join("\n\n") : "";
  return { document: current.markdown, update };
}

export function projectProgressMarkdown(project: FocusSession) {
  return documentProjection(project).markdown;
}
