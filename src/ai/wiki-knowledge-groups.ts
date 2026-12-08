import { knowledgeTerms } from "../shared/knowledge-subject";
import { type WikiExplanationGroup,type WikiKnowledgeUnit,type WikiSubject } from "../shared/wiki-knowledge";

/** Where a group is explained (design 6.2): among the subjects its members sit in, the one whose name
 * and units match the core best; a home from an earlier run stays unless another fits clearly better;
 * the anchor's subject when nothing matches. How many members a subject holds only breaks near-ties. */
const HOME_KEEP = .8;

export function chooseGroupHomes(groups: WikiExplanationGroup[], subjects: WikiSubject[], units: WikiKnowledgeUnit[], previous: WikiExplanationGroup[] = [], report: Record<string, number> = {}): WikiExplanationGroup[] {
  const earlier = new Map(previous.map(group => [group.id, group.homeSubjectId]));
  const byId = new Map(units.map(unit => [unit.id, unit])), subjectOf = new Map(subjects.flatMap(subject => subject.unitIds.map(id => [id, subject] as const)));
  const termsOf = new Map<string, Set<string>>(), terms = (text: string) => { let found = termsOf.get(text); if (!found) termsOf.set(text, found = knowledgeTerms(text)); return found; };
  const overlap = (a: Set<string>, b: Set<string>) => a.size && b.size ? [...a].filter(term => b.has(term)).length / Math.min(a.size, b.size) : 0;
  return groups.map(group => {
    const core = terms(group.core), homes = [...new Set(group.members.map(member => subjectOf.get(member.unitId)).filter((subject): subject is WikiSubject => Boolean(subject)))];
    if (!homes.length) return group;
    const anchor = subjectOf.get(group.anchorUnitId) ?? homes[0];
    const fit = (subject: WikiSubject) => {
      // The subject's own name only: aliases are the names of small subjects folded into it and match nearly anything.
      const name = overlap(core, terms(subject.name));
      // The share of the subject's other units, the group's own members left out, holding at least half of the
      // core's terms: measured against the core, so a short unit sharing a word or two does not count, a broad
      // subject is not favoured for its size, and a small subject holding one misfiled member gains nothing from it.
      const members = new Set(group.members.map(member => member.unitId));
      const others = subject.unitIds.filter(id => !members.has(id)).map(id => byId.get(id)).filter((unit): unit is WikiKnowledgeUnit => Boolean(unit));
      const holds = (unit: WikiKnowledgeUnit) => { const own = terms(unit.statement); return core.size ? [...core].filter(term => own.has(term)).length / core.size >= .5 : false; };
      const content = others.length ? others.filter(holds).length / others.length : 0;
      // Where the members themselves sit says where the knowledge lives.
      const share = group.members.filter(member => subjectOf.get(member.unitId) === subject).length / group.members.length;
      return name * 2 + content + share * .5;
    };
    const ranked = homes.map(subject => ({ subject, value: fit(subject) })).sort((a, b) => b.value - a.value || Number(b.subject === anchor) - Number(a.subject === anchor));
    const kept = ranked.find(entry => entry.subject.id === earlier.get(group.id) && entry.value >= ranked[0].value * HOME_KEEP);
    const home = (kept ?? ranked[0]).subject.id;
    if (home !== anchor.id) report.group_home_not_anchor = (report.group_home_not_anchor ?? 0) + 1;
    return home === group.homeSubjectId ? group : { ...group, homeSubjectId: home };
  });
}
