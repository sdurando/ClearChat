import { aboutNameKey, wikiBlockedUnitIds, wikiLedgerUnits, wikiResearchRole, type WikiDraftCoverageGap, type WikiKnowledgeLedger, type WikiKnowledgeUnit } from "./wiki-knowledge";
import { wikiUnitChapterHomes } from "./wiki-chapter-links";
import { wikiIsProjectAside } from "./wiki-editorial-cleanup";
import { sourceMessageSignature } from "./source-signature";

type Reason = "evidence" | WikiDraftCoverageGap["reason"];
export interface WikiCoverageItem {
  unit: WikiKnowledgeUnit;
  label: string;
  reason: Reason;
  evidenceReasons?: string[];
  omitted: boolean;
}

const evidenceReceipt = ({ statement, evidence }: WikiKnowledgeUnit) => sourceMessageSignature(JSON.stringify(
  [statement, evidence.conversationId, evidence.messageId, evidence.sourceVersionId, evidence.sourceSignature, evidence.quote]));

export function withWikiEvidenceOmitted(ledger: WikiKnowledgeLedger, unit: WikiKnowledgeUnit, omitted: boolean): WikiKnowledgeLedger {
  const current = wikiCoverageItems(ledger).find(item => item.reason === "evidence" && item.unit.id === unit.id);
  if (!current || evidenceReceipt(current.unit) !== evidenceReceipt(unit)) throw new Error("Evidence review changed");
  if (current.omitted === omitted) return ledger;
  const omittedEvidence = { ...ledger.omittedEvidence };
  if (omitted) omittedEvidence[unit.id] = evidenceReceipt(unit);
  else delete omittedEvidence[unit.id];
  return { ...ledger, omittedEvidence };
}

/** Compute review entries from the ledger, including sources absent from the prose. */
export function wikiCoverageItems(ledger: WikiKnowledgeLedger | undefined, chapters?: ReadonlySet<string>): WikiCoverageItem[] {
  if (!ledger?.draft || ledger.documentType === "learning") return [];
  const blocked = wikiBlockedUnitIds(ledger);
  const homes = wikiUnitChapterHomes(ledger.organization);
  const recorded = new Map(ledger.draft.coverageGaps?.map(gap => [gap.unitId, gap]));
  const excluded = new Set(ledger.explicitProjectExclusions?.map(aboutNameKey));
  const reasons = new Map(ledger.batches.flatMap(batch => Object.entries(batch.fidelityResults ?? {})
    .flatMap(([id, result]) => result.blocked && result.reasons?.length ? [[id, result.reasons] as const] : [])));
  return wikiLedgerUnits(ledger).flatMap(unit => {
    const key = aboutNameKey(unit.about?.name ?? unit.subject), verdict = ledger.decisions?.[unit.id]?.verdict;
    if (verdict === "rejected" || unit.adoption.status === "rejected" || unit.about?.role === "other_project" || ledger.userOwners?.[unit.id]
      || excluded.has(key) || ledger.scopeAnswers?.[key] === "exclude" || verdict !== "confirmed" && wikiIsProjectAside(unit)) return [];
    const gap = recorded.get(unit.id);
    const chapter = gap?.chapterId ?? homes.get(unit.id);
    if (chapters && (!chapter || !chapters.has(chapter))) return [];
    const priority = wikiResearchRole(unit) || verdict === "confirmed" || ["user_decision", "user_adopted"].includes(unit.adoption.status);
    const wasBlocked = blocked.has(unit.id);
    if (wasBlocked && !priority) return [];
    const reason = wasBlocked ? "evidence" : gap?.reason;
    const label = (unit.about?.name ?? unit.subject).replace(/\s+/gu, " ").trim().slice(0, 90);
    if (!reason || !label) return [];
    return [{ unit, reason, label, evidenceReasons: reasons.get(unit.id),
      omitted: wasBlocked && ledger.omittedEvidence?.[unit.id] === evidenceReceipt(unit) }];
  });
}

export function wikiCoverageNotices(ledger: WikiKnowledgeLedger | undefined, zh: boolean, chapters?: ReadonlySet<string>, includeEvidence = true) {
  const titles = zh
    ? { evidence: "证据待核对", not_selected: "本版未选入", unwritten: "已选入，正文待补" }
    : { evidence: "Evidence needs review", not_selected: "Skipped in this edition", unwritten: "Selected, still missing from the draft" };
  const items = wikiCoverageItems(ledger, chapters);
  const reasons: Reason[] = includeEvidence ? ["evidence", "not_selected", "unwritten"] : ["not_selected", "unwritten"];
  return reasons.flatMap(reason => {
    const names = [...new Set(items.filter(item => item.reason === reason && !item.omitted).map(item => item.label))];
    if (!names.length) return [];
    const more = names.length > 5 ? zh ? `等 ${names.length} 项` : ` and ${names.length - 5} more` : "";
    return [`${titles[reason]} · ${names.slice(0, 5).join(zh ? "、" : ", ")}${more}`];
  });
}

export function wikiEvidenceReviewReason(reasons: readonly string[], zh: boolean) {
  if (!zh) return reasons.length ? reasons.join(" · ") : "The saved excerpt did not pass the source check.";
  const labels = reasons.map(reason => {
    const [kind] = reason.split(":", 1);
    if (kind === "assertion topic") return "摘录包含其他小节，知识点的归属需要核对。";
    if (kind === "strength" || kind === "decided") return "概括的语气或确认状态超出了原话。";
    if (kind === "figures" || kind === "role") return "摘录无法支持知识点中的数字或数字用途。";
    if (kind === "assertion polarity") return "知识点的肯定或否定和原话不符。";
    return "摘录无法完整支持这条知识点。";
  });
  return labels.length ? [...new Set(labels)].join(" ") : "保存的摘录未通过来源核对。";
}
