import { FileText, PencilLine, Quote, Upload } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { FocusEvidence, FocusSession } from "../../shared/focus-session";
import { WIKI_EVIDENCE_LINK, wikiEvidenceTarget } from "../../shared/wiki-evidence-link";
import { projectDocumentBlocks } from "../project-document-markdown";
import { meaningTerms } from "../claim-highlight";
import { evidenceTextLocator } from "../evidence-highlight";
import { WorkspaceEvidenceContext, type EvidencePoint, type WorkspaceEvidenceOptions } from "../workspace-evidence-context";
import { wikiDocument } from "../wiki-document";
import { ReaderGuide } from "./ReaderGuide";
import { WikiSectionLocator } from "./WikiSectionLocator";

const sourceSelector = `a[href^="${WIKI_EVIDENCE_LINK}"]`;
const headingSelector = ".reader-guide-prose > :is(h1,h2,h3,h4,h5,h6)";
const claimSelector = "p, li, td, th, h1, h2, h3, h4, h5, h6";

function claimBefore(link: HTMLAnchorElement, excerpt = "") {
  const cell = link.closest("td,th");
  const block = cell?.closest("tr") ?? link.closest(claimSelector);
  if (!block) return "";
  const range = link.ownerDocument.createRange();
  range.selectNodeContents(block);
  range.setEndBefore(link);
  const fragment = range.cloneContents();
  const precedingLinks = Array.from(fragment.querySelectorAll(sourceSelector));
  for (let index = precedingLinks.length - 1; !cell && index >= 0; index--) {
    const previous = precedingLinks[index];
    range.selectNodeContents(fragment);
    range.setStartAfter(previous);
    const next = precedingLinks[index + 1];
    if (next) range.setEndBefore(next);
    if (/[\p{L}\p{N}]/u.test(range.toString())) {
      range.selectNodeContents(fragment);
      range.setEndAfter(previous);
      range.deleteContents();
      break;
    }
  }
  precedingLinks.forEach(node => node.remove());
  const text = (cell ? Array.from(fragment.querySelectorAll("td,th"), node => node.textContent?.trim()).filter(Boolean).at(-1) ?? "" : fragment.textContent ?? "")
    .replace(/^[\s·•・，,、；;。]+|[\s·•・]+$/gu, "");
  const sentences = text.split(/(?<=[。！？；!?;])|(?<=\.)\s+(?=\p{Lu})/u).map(part => part.trim()).filter(Boolean);
  const label = meaningTerms(link.textContent ?? "");
  const source = meaningTerms(excerpt);
  let claim = sentences.at(-1) ?? "", best = 0;
  for (const sentence of [...sentences].reverse()) {
    const words = meaningTerms(sentence);
    const labelMatches = [...label].filter(word => words.has(word)).length;
    const quoteMatches = [...source].filter(word => words.has(word)).length;
    const score = (labelMatches ? 2 * labelMatches / label.size : 0) + (quoteMatches >= 3 ? quoteMatches / words.size : 0);
    if (score > best) { best = score; claim = sentence; }
  }
  return claim;
}

const highlightName = "atlas-document-citation";

export function ProjectMarkdownDocument({ session, projectName, zh, scrollRef, editor, agentAction, disabled, onEdit, onImport, onLocate }: {
  session: FocusSession; projectName: string; zh: boolean; scrollRef: RefObject<HTMLElement | null>;
  editor?: ReactNode; agentAction?: ReactNode; disabled?: boolean; onEdit: () => void; onImport?: () => void; onLocate: (ref: FocusEvidence, options?: WorkspaceEvidenceOptions) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const evidence = useContext(WorkspaceEvidenceContext);
  const blocks = useMemo(() => projectDocumentBlocks(session), [session]);
  const leadingH1Match = useMemo(() => {
    const first = blocks[0]?.body;
    if (!first) return undefined;
    const match = /^\s*#\s+([^\r\n]+)(?:\r?\n+|$)/u.exec(first);
    return match ? { title: match[1].trim(), rest: first.slice(match[0].length) } : undefined;
  }, [blocks]);
  const displayTitle = leadingH1Match?.title || projectName;
  const renderedBlocks = useMemo(
    () => (leadingH1Match
      ? blocks.map((block, index) => (index === 0 ? { ...block, body: leadingH1Match.rest } : block))
      : blocks),
    [blocks, leadingH1Match],
  );
  const headings = useMemo(() => {
    let offset = 0;
    const all = renderedBlocks.flatMap(({ body }) => {
      const local = wikiDocument(body).headings;
      const result = local.map(heading => ({ ...heading, headingIndex: heading.headingIndex + offset }));
      offset += local.length;
      return result;
    });
    const main = all.filter(heading => heading.depth <= 2);
    return main.length >= 2 ? main : all;
  }, [renderedBlocks]);
  const references = useMemo(() => {
    const ids = new Set(blocks.flatMap(({ section }) => section.evidenceIds));
    return session.evidence.filter(ref => ref.conversationId && ref.messageId && ids.has(ref.id));
  }, [blocks, session.evidence]);
  const byId = useMemo(() => new Map(references.map(ref => [ref.id, ref])), [references]);
  const activePoint = evidence?.active?.points?.[evidence.active.pointIndex ?? -1];
  useLayoutEffect(() => {
    if (!activePoint?.key.startsWith("document-citation:")) return;
    const link = contentRef.current?.querySelectorAll<HTMLAnchorElement>(sourceSelector)[Number(activePoint.key.split(":").at(-1))];
    const block = link?.closest<HTMLElement>("tr") ?? link?.closest<HTMLElement>(claimSelector);
    const before = block?.ownerDocument.createRange();
    if (before && block && link) { before.selectNodeContents(block); before.setEndBefore(link); }
    let range: Range | undefined;
    if (block && activePoint.claim && before) {
      const locate = evidenceTextLocator(block);
      for (let occurrence = 0; occurrence <= locate.text.length; occurrence++) {
        const candidate = locate(activePoint.claim, occurrence);
        if (!candidate || candidate.compareBoundaryPoints(Range.END_TO_END, before) > 0) break;
        if (!candidate.startContainer.parentElement?.closest(sourceSelector)) range = candidate;
      }
    }
    const paint = range && typeof Highlight !== "undefined" && globalThis.CSS?.highlights ? new Highlight(range) : undefined;
    if (paint) CSS.highlights.set(highlightName, paint);
    link?.setAttribute("data-active-citation", "true");
    block?.setAttribute("data-active-citation-block", "true");
    const frame = requestAnimationFrame(() => {
      if (!block || !scrollRef.current) return;
      const rect = range?.getBoundingClientRect?.() ?? block.getBoundingClientRect();
      const viewport = scrollRef.current.getBoundingClientRect();
      if (rect.bottom <= viewport.top + 32 || rect.top >= viewport.bottom - 32) {
        block.scrollIntoView?.({ behavior: "smooth", block: "center" });
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      link?.removeAttribute("data-active-citation");
      block?.removeAttribute("data-active-citation-block");
      if (paint && CSS.highlights.get(highlightName) === paint) CSS.highlights.delete(highlightName);
    };
  }, [activePoint, scrollRef]);
  const locateCitation = (selected?: HTMLAnchorElement) => {
    const anchors = Array.from(contentRef.current?.querySelectorAll<HTMLAnchorElement>(sourceSelector) ?? []);
    const blockIds = new Map<HTMLElement, string>();
    const citations = anchors.flatMap((link, index) => {
      const target = wikiEvidenceTarget(link.getAttribute("href") ?? "");
      const reference = target && byId.get(target.id);
      if (!target || !reference) return [];
      const hostBlock = link.closest<HTMLElement>("tr") ?? link.closest<HTMLElement>(claimSelector);
      let blockGroup: string | undefined;
      if (hostBlock) {
        blockGroup = blockIds.get(hostBlock);
        if (!blockGroup) {
          blockGroup = `block-${blockIds.size}`;
          blockIds.set(hostBlock, blockGroup);
        }
      }
      const claim = claimBefore(link, reference.excerpt);
      const point: EvidencePoint = { key: `document-citation:${index}`, reference, references: [reference], claim, quote: claim ? undefined : reference.excerpt,
        tableTarget: target.table, citationLabel: link.textContent?.trim(), blockGroup, source: "other", placed: true };
      return [{ link, point }];
    });
    const viewport = scrollRef.current?.getBoundingClientRect();
    const current = selected ? citations.find(item => item.link === selected) : citations.find(({ link }) => {
      const rect = link.getBoundingClientRect();
      return !viewport || rect.bottom > viewport.top && rect.top < viewport.bottom;
    }) ?? citations.find(({ link }) => viewport && link.getBoundingClientRect().top >= viewport.top) ?? citations.at(-1);
    if (!current) { if (!selected && references[0]) onLocate(references[0], { references, mode: "view" }); return; }
    const points = citations.map(item => item.point);
    const { reference, claim, quote, tableTarget } = current.point;
    onLocate(reference, { mode: "view", claim, quote, references: [reference],
      points, pointIndex: citations.indexOf(current), tableTarget, locationRevision: performance.now() });
  };
  return <article className="document-overview wiki-document project-markdown-document" aria-label={zh ? "项目正文" : "Project document"}>
    <header className="document-overview-heading wiki-document-heading project-markdown-header">
      <div className="project-markdown-title-row">
        <h1>{displayTitle}</h1>
        {!editor ? <nav className="wiki-chapter-toolbar" aria-label={zh ? "文档工具" : "Document tools"}>
          {agentAction}
          {references.length ? <button type="button" className="wiki-chapter-tool evidence-review-button" aria-label={zh ? "核对依据" : "Review evidence"} onClick={() => locateCitation()}>
            <Quote size={14} aria-hidden="true"/><span>{zh ? `${references.length} 处依据` : `${references.length} sources`}</span>
          </button> : null}
          <button type="button" className="wiki-chapter-tool" disabled={disabled} onClick={onEdit}><PencilLine size={14} aria-hidden="true"/>{zh ? "编辑" : "Edit"}</button>
        </nav> : null}
      </div>
    </header>
    <section aria-label={zh ? "文档正文" : "Document body"} className="project-markdown-body">
      {editor ?? <>
        <div ref={contentRef} className="chapter-guide project-markdown-prose" onClick={event => {
          const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(sourceSelector) : null;
          if (link) { event.preventDefault(); locateCitation(link); }
        }}>
          {renderedBlocks.length ? renderedBlocks.map(({ section, body }) => <div key={section.id} data-project-document-block={section.id}>
            <ReaderGuide content={body} zh={zh} complete document/>
          </div>) : (
            <div className="project-markdown-empty">
              <span className="project-markdown-empty-icon" aria-hidden="true"><FileText size={18} /></span>
              <strong>{zh ? "暂无项目进展正文" : "No project document yet"}</strong>
              <p>{zh ? "可在 AI 侧栏交给 Agent 生成，或直接在此编写与导入 Markdown。" : "Generate from the AI sidebar with your Agent, or write and import Markdown here."}</p>
              <div className="project-markdown-empty-actions">
                <button type="button" className="ui-btn-primary" disabled={disabled} onClick={onEdit}>
                  <PencilLine size={13} aria-hidden="true" />
                  <span>{zh ? "开始编写" : "Start writing"}</span>
                </button>
                {onImport ? (
                  <button type="button" className="ui-btn-secondary" disabled={disabled} onClick={onImport}>
                    <Upload size={13} aria-hidden="true" />
                    <span>{zh ? "导入 Markdown" : "Import Markdown"}</span>
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </div>
        <WikiSectionLocator headings={headings} contentRef={contentRef} scrollRef={scrollRef} selector={headingSelector} zh={zh} flat label={zh ? "文档定位" : "Document navigation"}/>
      </>}
    </section>
  </article>;
}
