import { type WikiKnowledgeUnit } from "../shared/wiki-knowledge";

interface Slot { title: string; units: WikiKnowledgeUnit[] }

/** How the paragraph may say it rules something out, in other words than the source ("明确排除…", "A 而非 B"). */
// "zero known critical data-loss bugs" keeps "no known critical data-loss bugs": restored, the source's whole sentence
// went into the middle of a list of targets.
// A milestone, stage or version step of a roadmap.
/** A subtopic about the roadmap itself. */
const ROADMAP_TITLE = /路线|里程碑|规划|版本|阶段|优先级|roadmap|milestone|release|phase/iu;

/** A plan that is about the whole project rather than one module. */
const PROJECT_ROADMAP = /第[一二三四五]版|首版|MVP|(?<![\d.A-Za-z])v\d+(?:\.\d+)+|alpha|beta|(?<![A-Za-z])M\d(?!\d)|里程碑|发布|上线|开发阶段|阶段规划|路线图|roadmap|release|milestone/iu;

// A roadmap names stages: M1/P0, milestones, phases, or two versions in any spelling (v0.1 … V0.2). One version alone
// ("V0.1 只支持 ESP32") is a scope, not a roadmap.
const MILESTONE = /(?<![A-Za-z])[MP]\d+(?!\d)|\b(?:[Pp]hase|[Mm]ilestone)\s+(?:[A-Z]|\d+(?:\.\d+)*)(?![\w.])|里程碑|优先级|第[一二三四五六]阶段|阶段[一二三四五六]|(?<![\d.])v0\.\d+|(?<![\d.A-Za-z])[vV]\d+(?:\.\d+)+[^。！？\n]*?(?<![\d.A-Za-z])[vV]\d+(?:\.\d+)+/u;

/** Plan labels (P1, P2…) for roadmap units, one per source message, when units of two or more messages are present. */
export function wikiPlans(units: WikiKnowledgeUnit[]): Map<string, string> {
  const messages = new Map<string, WikiKnowledgeUnit[]>();
  // A plan the assistant proposed or the user pasted; the user's own words decide rather than propose a plan.
  for (const unit of units) if ((unit.evidence.role === "assistant" || unit.evidence.pasted) && MILESTONE.test(unit.statement)) messages.set(unit.evidence.messageId, [...messages.get(unit.evidence.messageId) ?? [], unit]);
  if (messages.size < 2) return new Map();
  // Letters, never numbers: a label like P4 reads as a priority or a figure once it reaches the text.
  const label = (index: number): string => (index >= 26 ? label(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + index % 26);
  return new Map([...messages.values()].flatMap((members, index) => members.map(unit => [unit.id, label(index)] as const)));
}

/** Group roadmap proposals by their source and scope. Adoption is carried by each unit. */
export function roadmaps(slots: Slot[], scopeOf: Map<string, string>, locale: string) {
  const chapterUnits = slots.flatMap(slot => slot.units), planOf = wikiPlans(chapterUnits);
  // A plan for the whole project (first version, MVP, v0.x, M1-M4, milestones, release) competes with every other one,
  // whichever subject its units were filed under; a plan for one module keeps that module as its scope.
  // Plans under a roadmap subtopic (版本路线图, 里程碑) compete too: the reader finds them side by side under that heading.
  const slotOf = new Map(slots.flatMap(slot => slot.units.map(unit => [unit.id, slot.title] as const)));
  const planScopeOf = (label: string) => { const own = chapterUnits.filter(unit => planOf.get(unit.id) === label); return own.some(unit => PROJECT_ROADMAP.test(unit.statement)) ? locale === "en" ? "whole project roadmap" : "项目整体路线" : (() => { const slot = slotOf.get(own[0]?.id ?? ""); return slot && ROADMAP_TITLE.test(slot) ? slot : scopeOf.get(own[0]?.id ?? "") ?? ""; })(); };
  return { chapterUnits, planOf, planScopeOf };
}
