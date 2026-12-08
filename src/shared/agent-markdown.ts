import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { FocusEvidence, FocusSection } from "./focus-session";
import { GFM_OPTIONS } from "./markdown-gfm";
import { sourceMessageSignature } from "./source-signature";
import { wikiEvidenceHref, wikiEvidenceTarget } from "./wiki-evidence-link";

const markdown = unified().use(remarkParse).use(remarkGfm, GFM_OPTIONS);
const handoffPattern = /^<!-- chatatlas-handoff:v1 ([\w-]{1,80}) -->$/u;
const citationFile = /^(?:\.\/)?[^/\\:?#\s\p{Cc}]+-sources\.md$/u;
const citationFragment = /#(m\d{4,})$/u;
export const workspaceCitationKey = (filename: string, alias: string) => `conversations/${filename}#${alias}`;

function citationAlias(url: string) {
  const alias = citationFragment.exec(url);
  if (!alias) return;
  try {
    const path = decodeURIComponent(url.slice(0, alias.index));
    const workspace = /^(?:\.\/)?conversations\/([^/\\:?#<>\p{Cc}]+\.md)$/iu.exec(path);
    if (workspace) return workspaceCitationKey(workspace[1], alias[1]);
    return citationFile.test(path) ? alias[1] : undefined;
  }
  catch { return undefined; }
}

export const agentHandoffMarker = (id: string) => `<!-- chatatlas-handoff:v1 ${id} -->`;
export const agentMessageAlias = (index: number) => `m${String(index + 1).padStart(4, "0")}`;
export const AGENT_DOCUMENT_ID_PREFIX = "agent-document:";
export const agentDocumentId = (body: string) => AGENT_DOCUMENT_ID_PREFIX + sourceMessageSignature(body);

export function readAgentMarkdown(source: string) {
  source = source.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  const tree = markdown.parse(source);
  const markerId = (node: Nodes | undefined) => node?.type === "html" ? handoffPattern.exec(node.value.trim())?.[1] : undefined;
  const first = markerId(tree.children[0]);
  const last = markerId(tree.children.at(-1));
  const handoffId = first && last && first !== last ? undefined : first ?? last;
  return { source, tree, handoffId };
}

function textOf(node: Nodes): string {
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if (node.type === "html") return "";
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}

function escapeLabel(text: string) {
  return text.replace(/[\\[\]|*_`<>]/gu, "\\$&").replace(/\s+/gu, " ").trim();
}

export interface AgentMarkdownDraft {
  sections: FocusSection[];
  evidence: FocusEvidence[];
  unresolved: string[];
  handoffFound: boolean;
}

export interface AgentMarkdownExportOptions {
  includeCurrentDocument?: boolean;
}

export function parseAgentMarkdown({ source, tree }: ReturnType<typeof readAgentMarkdown>, filename: string, refs: ReadonlyMap<string, FocusEvidence>, handoffFound: boolean,
  retained?: ReadonlyMap<string, FocusEvidence>): AgentMarkdownDraft {
  const definitions = new Map(tree.children.flatMap(node => node.type === "definition" ? [[node.identifier, node.url] as const] : []));
  const content = tree.children.filter(node => node.type !== "definition" && node.type !== "html");
  const documentHeading = content[0]?.type === "heading" && content[0].depth === 1 ? content[0] : undefined;
  const fallback = filename.replace(/\.(?:md|markdown)$/iu, "").trim();
  const title = (documentHeading && textOf(documentHeading).trim()) || fallback;
  const evidence = new Map<string, FocusEvidence>();
  const unresolved = new Set<string>();
  const render = (node: Nodes): string => {
    const start = node.position!.start.offset!, end = node.position!.end.offset!;
    if (node.type === "image" || node.type === "imageReference") return escapeLabel(node.alt ?? "");
    if (node.type === "html") return "";
    const url = node.type === "link" ? node.url : node.type === "linkReference" ? definitions.get(node.identifier) : undefined;
    if (url !== undefined) {
      const label = escapeLabel(textOf(node));
      const alias = citationAlias(url);
      if (alias) {
        const ref = refs.get(alias);
        if (!ref) {
          unresolved.add(alias);
          const shortAlias = alias.split("#").at(-1)!;
          return label ? `${label} (${shortAlias})` : shortAlias;
        }
        evidence.set(ref.id, ref);
        return `[${label || alias.split("#").at(-1)}](${wikiEvidenceHref(ref)})`;
      }
      const original = retained && wikiEvidenceTarget(url);
      if (original) {
        const ref = retained!.get(original.id);
        if (!ref) { unresolved.add(original.id); return label; }
        evidence.set(ref.id, ref);
        return `[${label}](${wikiEvidenceHref(ref, original.table)})`;
      }
      if (url.startsWith("#atlas-")) return label;
      if (node.type === "linkReference") return `[${label}](<${url.replace(/[<>\r\n]/gu, character => encodeURIComponent(character))}>)`;
    }
    if (!("children" in node)) return source.slice(start, end);
    let result = "", offset = start;
    for (const child of node.children) {
      result += source.slice(offset, child.position!.start.offset!) + render(child);
      offset = child.position!.end.offset!;
    }
    return result + source.slice(offset, end);
  };
  let body = "", end: number | undefined;
  for (const node of content) {
    const start = node.position!.start.offset!;
    // Keep indentation before the opening node of each chapter, including indented code.
    const indent = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
    const gap = end === undefined ? indent : source.slice(end, start);
    body += gap.trim() ? `\n\n${indent}` : gap;
    body += render(node);
    end = node.position!.end.offset!;
  }
  const sections: FocusSection[] = body.trim() ? [{ id: agentDocumentId(body), title, body, origin: "markdown", kind: "finding", transition: "", evidenceIds: [...evidence.keys()] }] : [];
  return { sections, evidence: [...evidence.values()], unresolved: [...unresolved], handoffFound };
}
