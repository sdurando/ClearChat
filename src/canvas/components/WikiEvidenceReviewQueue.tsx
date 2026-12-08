import { useMemo } from "react";
import type { FocusEvidence, FocusSession } from "../../shared/focus-session";
import type { WikiKnowledgeUnit } from "../../shared/wiki-knowledge";
import type { WikiCoverageItem } from "../../shared/wiki-coverage-notices";
import type { EvidencePoint } from "../workspace-evidence-context";
import { WorkspaceSourcePanel } from "./WorkspaceSourcePanel";

export function WikiEvidenceReviewQueue({ items, session, zh, selectedId, onStep, onOmit, onReadWritten, onClose, onReader }: {
  items: WikiCoverageItem[]; session: FocusSession; zh: boolean; selectedId?: string;
  onStep: (id: string) => void; onOmit: (unit: WikiKnowledgeUnit, omit: boolean) => Promise<void>;
  onReadWritten?: () => void; onClose: () => void; onReader: (reference: FocusEvidence) => void;
}) {
  const sources = session.wikiKnowledge?.sources;
  const points = useMemo(() => items.map(({ unit, label }): EvidencePoint => {
    const { evidence } = unit;
    const reference: FocusEvidence = {
      id: evidence.evidenceId,
      conversationId: evidence.conversationId,
      messageId: evidence.messageId,
      title: sources?.[evidence.conversationId]?.title ?? label,
      excerpt: evidence.quote,
      sourceSignature: evidence.sourceSignature,
      sourceVersionId: evidence.sourceVersionId,
    };
    return { key: unit.id, claim: unit.statement, quote: evidence.quote, source: "other",
      label: [label, unit.facet].filter(Boolean).join(" · "), reference, references: [reference], placed: false };
  }), [items, sources]);
  const selected = points.findIndex(point => point.key === selectedId);
  const index = selected >= 0 ? selected : Math.max(0, items.findIndex(item => !item.omitted));
  const point = points[index], item = items[index];
  if (!point || !item) return null;
  return <WorkspaceSourcePanel session={session} reference={point.reference} references={point.references} claim={point.claim}
    quote={point.quote} points={points} pointIndex={index} onPoint={next => onStep(points[next].key)}
    mode="view" zh={zh} onClose={onClose} onReader={() => onReader(point.reference)}
    pendingReview={{ item, onOmit: omit => onOmit(item.unit, omit), onReadWritten }}/>;
}
