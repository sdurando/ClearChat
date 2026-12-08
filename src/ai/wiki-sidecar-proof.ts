import { knowledgeTerms } from "../shared/knowledge-subject";
import type { WikiKnowledgeUnit, WikiUserDecision } from "../shared/wiki-knowledge";

/** Older sidebar previews could bind an entire implementation note to the
 * user's short feature request. Keep the literal requirement available to
 * the writer and scope a local choice to the setting the user reviewed. */
export function wikiSidecarProofText(unit: WikiKnowledgeUnit, decision?: WikiUserDecision, text = unit.statement): string {
  if (!unit.id.startsWith("sidecar:")) return text;
  if (decision?.verdict === "confirmed" && decision.locallyApplied && unit.kind === "decision") {
    const label = unit.subject.match(/^(.{2,36}?)\s*默认(?:配置|策略|设置)?(?:待定|待确认)?$/u)?.[1];
    if (label && /^(?:默认开启|默认关闭)[。.]?$/u.test(text) && unit.evidence.quote.includes(text.replace(/[。.]$/u, ""))) {
      return label + text.replace(/[。.]$/u, "") + "。";
    }
  }
  if (decision || unit.evidence.role !== "user" || unit.evidence.pasted) return text;
  const split = /[。.!?]\s*(?:实现要点|实现细节|Implementation details)\s*[:：]\s*(?=1[.)、])/iu.exec(text);
  if (!split) return text;
  const requirement = unit.evidence.quote.trim().replace(/^(?:新增(?:一个)?(?:小)?需求|补充(?:一个)?(?:小)?需求)\s*[:：]\s*/u, "");
  if (!/^支持|^Support\b/iu.test(requirement) || /[？！!?\n]|[。.]\s*\S/u.test(requirement)) return text;
  const terms = [...knowledgeTerms(requirement)], opening = knowledgeTerms(text.slice(0, split.index));
  const details = [...knowledgeTerms(text.slice(split.index + split[0].length))], source = knowledgeTerms(unit.evidence.quote);
  return terms.length >= 4 && terms.filter(term => opening.has(term)).length / terms.length >= .55
    && details.some(term => !source.has(term)) ? requirement : text;
}
