import { ArrowLeft } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { ReaderGuide } from "../canvas/components/ReaderGuide";
import { projectDocumentBlocks } from "../canvas/project-document-markdown";
import type { FocusEvidence, FocusSession } from "../shared/focus-session";
import { WIKI_EVIDENCE_LINK, wikiEvidenceTarget } from "../shared/wiki-evidence-link";

export function ProjectDocumentReader({ project, zh, scrollTop, onBack, onSource }: {
  project: FocusSession; zh: boolean; scrollTop: number; onBack: () => void; onSource: (ref: FocusEvidence, scrollTop: number) => void;
}) {
  const body = useRef<HTMLElement>(null);
  const blocks = useMemo(() => projectDocumentBlocks(project), [project]);
  const references = useMemo(() => new Map(project.evidence.map(ref => [ref.id, ref])), [project.evidence]);
  const title = zh ? "项目正文" : "Project document";
  useLayoutEffect(() => {
    if (!body.current) return;
    body.current.focus({ preventScroll: true });
    body.current.scrollTop = scrollTop;
  }, [project.id, scrollTop]);

  return <section className="native-document-reader" aria-label={title} onKeyDown={event => {
    if (event.key === "Escape") { event.stopPropagation(); onBack(); }
  }}>
    <header>
      <button type="button" className="native-tool" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{zh ? "交接" : "Handoff"}</button>
      <span>{title}</span>
    </header>
    <article className="native-document-scroll sidecar-reading-content" ref={body} tabIndex={0} aria-label={zh ? "Markdown 正文" : "Markdown content"}
      onClick={event => {
        const link = event.target instanceof Element ? event.target.closest(`a[href^="${WIKI_EVIDENCE_LINK}"]`) : null;
        if (!link) return;
        event.preventDefault();
        const target = wikiEvidenceTarget(link.getAttribute("href") ?? "");
        const reference = target && references.get(target.id);
        if (reference) onSource(reference, event.currentTarget.scrollTop);
      }}>
      {blocks.length ? blocks.map(({ section, body }) => <ReaderGuide key={section.id} content={body} zh={zh} complete document />)
        : <p>{zh ? "此项目暂无正文。" : "This project has no document yet."}</p>}
    </article>
  </section>;
}
