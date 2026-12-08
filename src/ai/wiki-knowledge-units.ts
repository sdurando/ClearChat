import { wikiSeparateScopeName,wikiTechnicalScopeName } from "./wiki-scope-names";
import { knowledgeTerms } from "../shared/knowledge-subject";
import { aboutNameKey,type WikiKnowledgeLedger,type WikiKnowledgeUnit } from "../shared/wiki-knowledge";
import { wikiProposalTargetsProject } from "../shared/wiki-scope-identity";

const normalized = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "").toLocaleLowerCase();

/** A product the discussion talks about as a product ("ChatAtlas 当前能收集……", "针对 ChatAtlas 生成的综述", "升级
 * ChatAtlas 的……"), named in few messages and none of the project's own names: another project. A message is about
 * it when its original text names it three times and talks about it at least once, or two of its units do: extraction
 * words the same message differently each run (one run named ChatAtlas in one point of a message reviewing it). Its
 * units are tagged, with the units of a message about it that name nothing this project often names, and the same
 * points said again elsewhere. bodies: each message's original text, by message id. Returns unit id → product name. */
const PRODUCT_NAME = /\b[A-Z][A-Za-z0-9]{3,}\b/gu, RARE_SHARE = .05, RARE_MESSAGES = 3, BODY_MENTIONS = 3, FREQUENT_UNITS = 20, RESTATED_SHARE = .6, RESTATED_REACH = 2, HALF_MIN_UNITS = 4, LATIN_WORD = /[A-Za-z][A-Za-z0-9.]+/gu;

/** Words every project uses: they tell no project's units from another's. */
const GENERIC_WORDS = new Set(["AI", "UI", "UX", "API", "LLM", "ID", "Token", "Key", "px", "MVP"]);

/** options.projects: name keys (aboutNameKey) the user said are another project, left out or given their own chapter:
 * always looked for, even when extraction tagged the name a reference or tagged none of its points. One run tagged
 * ChatAtlas a reference once and none of the 35 points of the two messages reviewing it, and all came back. */
export function discussedProjects(units: WikiKnowledgeUnit[], project?: string, bodies: Map<string, string> = new Map(), options: { seededOnly?: boolean; projects?: Set<string> } = {}): Map<string, string> {
  const own = new Set((project ?? "").toLowerCase().match(/[a-z][a-z0-9]{2,}/gu) ?? []);
  const free = units.filter(unit => !unit.about);
  const messages = [...new Set(free.map(unit => unit.evidence.messageId))];
  // Names extraction already tagged a competitor or a reference are not this question's.
  const known = new Set(units.flatMap(unit => unit.about && unit.about.role !== "other_project" ? unit.about.name.toLowerCase().match(/[a-z][a-z0-9]{2,}/gu) ?? [] : []));
  // A project extraction already tagged as another project still leaves untagged points of the messages about it: one
  // run tagged ten points of a message reviewing ChatAtlas and left its 「核心价值在于……一键追溯依据」 (subject
  // ChatAtlas) as this project's value. Its tagged points say which messages are about it.
  const seeded = new Map<string, WikiKnowledgeUnit[]>();
  for (const unit of units) if (unit.about?.role === "other_project" && !own.has(unit.about.name.toLowerCase())) seeded.set(unit.about.name, [...seeded.get(unit.about.name) ?? [], unit]);
  const textOf = (message: string) => bodies.get(message) ?? free.filter(unit => unit.evidence.messageId === message).map(unit => `${unit.statement} ${unit.evidence.quote}`).join("\n");
  const count = (text: string, name: string) => text.split(name).length - 1;
  const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const discussedAs = (name: string) => new RegExp(`${escaped(name)}\\s*(?:当前|目前|生成的|输出的|的(?:综述|输出|能力|问题|结果|文档))|(?:针对|升级|优化|改进)\\s*${escaped(name)}`, "gu");
  const namedInSources = free.flatMap(unit => (unit.evidence.quote.match(PRODUCT_NAME) ?? []).filter(name => options.projects?.has(aboutNameKey(name))));
  const candidates = new Set([...free.flatMap(unit => unit.statement.match(PRODUCT_NAME) ?? []), ...[...bodies.values()].flatMap(text => text.match(PRODUCT_NAME) ?? []), ...seeded.keys(), ...namedInSources]);
  // A point naming it, in its statement or as its subject ("ChatAtlas · 核心定位").
  const names = (unit: WikiKnowledgeUnit, name: string) => unit.statement.includes(name) || unit.subject.includes(name);
  const tagged = new Map<string, string>();
  for (const name of candidates) {
    const bound = units.filter(unit => unit.about && aboutNameKey(unit.about.name) === aboutNameKey(name));
    const mentions = bound.length ? bound : free.filter(unit => names(unit, name));
    if (!options.projects?.has(aboutNameKey(name)) && !wikiSeparateScopeName(name, mentions)) continue;
    if (own.has(name.toLowerCase()) || [...own].some(word => name.toLowerCase().includes(word)) || known.has(name.toLowerCase()) && !options.projects?.has(aboutNameKey(name))) continue;
    const given = seeded.get(name) ?? [];
    if (options.seededOnly && !given.length && !options.projects?.has(aboutNameKey(name))) continue;
    const project = escaped(name);
    const subjectOfPlan = new RegExp(String.raw`(?<![A-Za-z0-9_-])${project}(?![A-Za-z0-9_-])(?:\*{1,2})?\s*(?:就不只是|未来(?:可以|将|会)|下一(?:步|阶段)|将(?:会|支持|实现)|(?:就)?能(?:够|做|实现|[:：])|(?:will|would|should|is going to)\b)`, "iu");
    const outside = options.projects?.has(aboutNameKey(name));
    const focus = new Map<string, string>();
    if (outside) for (const unit of free) {
      if (!unit.evidence.quote.toLowerCase().includes(name.toLowerCase())) continue;
      const blocks = unit.evidence.quote.split(/\n\s*\n/u).filter(block => block.trim());
      if (blocks.length < 2) continue;
      const terms = knowledgeTerms(unit.statement);
      const ranked = blocks.map(text => ({ text, score: [...knowledgeTerms(text)].filter(word => terms.has(word)).length }))
        .sort((a, b) => b.score - a.score);
      if (ranked[0].score >= 2 && ranked[0].score > ranked[1].score) focus.set(unit.id, ranked[0].text);
    }
    const separateProof = new Set(free.filter(unit => {
      const text = focus.get(unit.id);
      return text !== undefined && !text.toLowerCase().includes(name.toLowerCase())
        && normalized(text).includes(normalized(unit.statement));
    }).map(unit => unit.id));
    const explicit = free.filter(unit => unit.evidence.role === "assistant" && !unit.evidence.pasted
      && (wikiProposalTargetsProject(focus.get(unit.id) ?? unit.evidence.quote, name)
        || outside && !separateProof.has(unit.id) && subjectOfPlan.test(unit.evidence.quote)));
    explicit.forEach(unit => tagged.set(unit.id, name));
    if (outside && explicit.length) {
      const anchors = new Map<string, WikiKnowledgeUnit[]>();
      for (const unit of explicit) anchors.set(unit.evidence.evidenceId, [...anchors.get(unit.evidence.evidenceId) ?? [], unit]);
      for (const unit of free) {
        if (tagged.has(unit.id) || separateProof.has(unit.id)) continue;
        const belonged = anchors.get(unit.evidence.evidenceId)?.some(anchor => {
          const first = normalized(anchor.evidence.quote), second = normalized(unit.evidence.quote);
          return second.length >= 20 && (first.includes(second) || second.includes(first));
        });
        if (belonged) tagged.set(unit.id, name);
      }
    }
    const naming = messages.filter(message => textOf(message).includes(name));
    // A project the user named is looked for however often its name comes up: the rest are rare names only.
    const named = options.projects?.has(aboutNameKey(name)) ?? false;
    if (!given.length && (!naming.length || !named && naming.length > Math.max(RARE_MESSAGES, Math.ceil(messages.length * RARE_SHARE)))) continue;
    // Talked about as a product twice in one message; a name in passing ("Content Script 负责……") is not. Two points
    // extraction tagged make a message about it too.
    const about = [...new Set([...naming.filter(message => { const text = textOf(message); return count(text, name) >= BODY_MENTIONS && (text.match(discussedAs(name)) ?? []).length >= 2 || free.filter(unit => unit.evidence.messageId === message && new RegExp(discussedAs(name).source, "u").test(unit.statement)).length >= 2; }),
      ...messages.filter(message => given.filter(unit => unit.evidence.messageId === message).length >= 2)])];
    if (!about.length && !given.length) continue;
    free.filter(unit => names(unit, name)).forEach(unit => tagged.set(unit.id, name));
    for (const message of about) {
      // A message about it takes its other units, unless they name what this project often names and its lines
      // about the product do not ("V0.1 暂不做实时比价" in a message about ChatAtlas).
      const theirs = new Set([...free.filter(unit => unit.evidence.messageId === message && names(unit, name)), ...given.filter(unit => unit.evidence.messageId === message)].flatMap(unit => unit.statement.match(LATIN_WORD) ?? []));
      const counts = new Map<string, number>();
      for (const unit of free) if (unit.evidence.messageId !== message) for (const word of new Set(unit.statement.match(LATIN_WORD) ?? [])) counts.set(word, (counts.get(word) ?? 0) + 1);
      for (const unit of free) {
        if (unit.evidence.messageId !== message || tagged.has(unit.id) || separateProof.has(unit.id)) continue;
        // Only a name the project uses all the time keeps a unit here (Canvas, IR, Validator): "Project", "Wiki" or
        // "Codex" turn up in both projects, and kept ChatAtlas's "Project Brief / Wiki / Evolution" in this one.
        if ((unit.statement.match(LATIN_WORD) ?? []).some(word => !GENERIC_WORDS.has(word) && (counts.get(word) ?? 0) >= FREQUENT_UNITS && !theirs.has(word))) continue;
        tagged.set(unit.id, name);
      }
    }
    // The same points said again in a nearby message that does not name it ("需识别新决定替代旧决定的关系……").
    // Points tagged here, anywhere; points extraction tagged, only in the next messages or the ones before: one extraction
    // tagged ChatAtlas's recap of this project's 「V0.1 暂不做实时比价」 (message 111), which would take the project's own
    // decision (message 106) with it, while message 112 told message 111's points again untagged.
    const theirs = [...tagged].filter(([, product]) => product === name).map(([id]) => free.find(unit => unit.id === id)!);
    const near = (unit: WikiKnowledgeUnit, other: WikiKnowledgeUnit) => unit.evidence.conversationId === other.evidence.conversationId && Math.abs(unit.evidence.messageIndex - other.evidence.messageIndex) <= RESTATED_REACH;
    for (const unit of free) {
      if (tagged.has(unit.id) || separateProof.has(unit.id)) continue;
      const terms = knowledgeTerms(unit.statement);
      const restates = (other: WikiKnowledgeUnit) => { const words = knowledgeTerms(other.statement); let shared = 0; for (const term of terms) if (words.has(term)) shared++; return shared >= 3 && shared / Math.min(terms.size, words.size) >= RESTATED_SHARE; };
      if (theirs.some(restates) || given.some(other => near(unit, other) && restates(other))) tagged.set(unit.id, name);
    }
    // A message half of whose points are now its points is about it too: its other points go with them, unless they
    // name what this project often names and its points do not. Message 112 told nine of message 111's sixteen points
    // again, and its other seven ("Task Context Pack……", "当前决定识别准确率≥90%") stayed as this project's.
    const ownPoints = [...given, ...[...tagged].filter(([, product]) => product === name).map(([id]) => free.find(unit => unit.id === id)!)];
    const words = new Set(ownPoints.flatMap(unit => unit.statement.match(LATIN_WORD) ?? []));
    const counts = new Map<string, number>();
    for (const unit of free) for (const word of new Set(unit.statement.match(LATIN_WORD) ?? [])) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const message of messages) {
      const own = free.filter(unit => unit.evidence.messageId === message);
      if (own.length < HALF_MIN_UNITS || own.filter(unit => tagged.get(unit.id) === name).length * 2 < own.length) continue;
      for (const unit of own) {
        if (tagged.has(unit.id) || separateProof.has(unit.id) || (unit.statement.match(LATIN_WORD) ?? []).some(word => !GENERIC_WORDS.has(word) && (counts.get(word) ?? 0) >= FREQUENT_UNITS && !words.has(word))) continue;
        tagged.set(unit.id, name);
      }
    }
  }
  return tagged;
}

/** The ledger with the rest of each project extraction already tagged as another tagged too (discussedProjects, seeded
 * names only). Applied wherever the ledger is read, not only at extraction: the user's answer that ChatAtlas stays out
 * rewrote the Wiki from the saved units, and three of its points, never tagged, came back under 「相关项目：ChatAtlas」.
 * The saved units stay as extracted. */
export function withDiscussedProjects(source: WikiKnowledgeLedger): WikiKnowledgeLedger {
  // The points the user said are another project's are that project's first, and lead the rest of their messages.
  const owners = source.userOwners ?? {};
  const ledger = Object.keys(owners).length ? { ...source, batches: source.batches.map(batch => batch.units.some(unit => owners[unit.id]) ? { ...batch, units: batch.units.map(unit => owners[unit.id] ? { ...unit, about: { name: owners[unit.id], role: "other_project" as const } } : unit) } : batch) } : source;
  const repair = (unit: WikiKnowledgeUnit) => unit.about?.role === "other_project" && !owners[unit.id]
    && wikiTechnicalScopeName(unit.about.name) && !ledger.explicitProjectExclusions?.includes(aboutNameKey(unit.about.name))
    ? { ...unit, about: undefined } : unit;
  const batches = ledger.batches.map(batch => {
    const units = batch.units.map(repair);
    return units.some((unit, index) => unit !== batch.units[index]) ? { ...batch, units } : batch;
  });
  const cleaned = batches.some((batch, index) => batch !== ledger.batches[index]) ? { ...ledger, batches } : ledger;
  const units = cleaned.batches.flatMap(batch => batch.units);
  const projects = new Set([...ledger.explicitProjectExclusions ?? [],
    ...Object.entries(ledger.scopeAnswers ?? {}).filter(([, answer]) => answer === "exclude" || answer === "related").map(([key]) => key)].map(aboutNameKey));
  if (!units.some(unit => unit.about?.role === "other_project") && !projects.size) return cleaned;
  const tagged = discussedProjects(units, ledger.organization?.projectName, new Map(), { seededOnly: true, projects });
  if (!tagged.size) return cleaned;
  return { ...cleaned, batches: cleaned.batches.map(batch => batch.units.some(unit => tagged.has(unit.id)) ? { ...batch, units: batch.units.map(unit => tagged.has(unit.id) ? { ...unit, about: { name: tagged.get(unit.id)!, role: "other_project" as const } } : unit) } : batch) };
}
