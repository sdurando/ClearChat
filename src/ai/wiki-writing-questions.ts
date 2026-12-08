import { sourceMessageSignature } from "../shared/source-signature";
import { confirmedRoadmapChoice } from "../shared/wiki-confirmed-roadmap";
import { UNDECIDED } from "../shared/open-words";
import { RULES_OUT_ZH } from "../shared/negation";
import { knowledgeScopesAgree,knowledgeTerms } from "../shared/knowledge-subject";
import { answerLeavesDetailsOpen,answerLeavesRejectionOpen,effectiveWikiAnswers,wikiChoiceCoversUnit,wikiQuestionAlreadyAnswered,wikiQuestionUsesExternalAlternative,withSoundAnswers } from "./wiki-question-parse";
import { withDecision } from "./wiki-key-decisions";
import { aboutNameKey,wikiLedgerUnits,type WikiKnowledgeLedger,type WikiUnitStatus,type WikiUserAnswer,type WikiWritingQuestion } from "../shared/wiki-knowledge";

/** Unanswered questions of the current organization. */
export function settledReviewUnits(ledger: WikiKnowledgeLedger) {
  return new Set(wikiLedgerUnits(ledger).filter(unit => unit.adoption.status === "rejected" && unit.adoption.approval
    || ledger.decisions?.[unit.id]?.verdict === "rejected").map(unit => unit.id));
}

export const WIKI_PROMPT_LIMIT = 3;

export const wikiWritingQuestionPriority = (question: WikiWritingQuestion) => {
  const text = question.about + " " + question.ask;
  if (question.options.some(option => option.actions.some(action => action.do === "owner"))) return 4;
  if (/安全|隐私|权限|密钥|密码|凭证|鉴权|\b(?:safety|privacy|security|permission|api\s*key|credentials?|authentication)\b/iu.test(text)) return 3;
  if (/首版|第一版|首发|版本边界|版本范围|版本规划|交付范围|功能范围|路线图|交付顺序|实施顺序|里程碑|核心流程|验收|\b(?:release|scope|roadmap|milestone|workflow|acceptance)\b/iu.test(text)) return 2;
  return question.options.filter(option => option.actions.some(action => action.do === "confirm")).length > 1 ? 1 : 0;
};

const questionWords = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s？?。！!，,：:]+/gu, "");

export function sameWikiDecision(a: { text: string; options: string[][] }, b: { text: string; options: string[][] }) {
  if (!knowledgeScopesAgree(a.text, b.text)) return false;
  const distinct = (sets: string[][]) => [...new Set(sets.filter(ids => ids.length).map(ids => [...new Set(ids)].sort().join("|")))].sort();
  const left = distinct(a.options), right = distinct(b.options);
  const sameOptions = left.length >= 2 && left.length === right.length && left.every((ids, index) => ids === right[index]);
  return sameOptions || (questionWords(a.text) === questionWords(b.text) && left.some(ids => right.includes(ids)));
}

export const wikiWritingDecisionIdentity = (question: WikiWritingQuestion) => ({ text: question.ask, options: question.options.map(option =>
  option.actions.filter(action => action.do === "confirm" || action.do === "both").flatMap(action => action.units)) });

export function prioritizedWikiQuestions(questions: WikiWritingQuestion[], limit = WIKI_PROMPT_LIMIT) {
  const selected: WikiWritingQuestion[] = [];
  for (const question of [...questions].sort((a, b) => wikiWritingQuestionPriority(b) - wikiWritingQuestionPriority(a))) {
    if (selected.length >= limit) break;
    if (!selected.some(prior => prior.id === question.id || sameWikiDecision(wikiWritingDecisionIdentity(prior), wikiWritingDecisionIdentity(question)))) selected.push(question);
  }
  return selected;
}

export function pendingWritingQuestions(ledger: WikiKnowledgeLedger | undefined, statuses?: ReadonlyMap<string, WikiUnitStatus>) {
  if (!ledger) return [];
  const sound = withSoundAnswers(ledger), answered = new Set(sound.userAnswers?.map(answer => answer.questionId));
  const effective = effectiveWikiAnswers(sound, statuses);
  const settled = settledReviewUnits(sound);
  return sound.writingQuestions?.filter(question => question.organization === sound.organization?.generatedAt
    && !answered.has(question.id) && !wikiQuestionAlreadyAnswered(question.ask, effective)
    && !question.unitIds.every(id => settled.has(id))) ?? [];
}

/** An answer applied: what any of the question's options did is undone, then the chosen option's actions are taken and
 * the answer is kept in the user's words. written: what the user typed instead of an option. undefined clears it. */
export function withWritingAnswer(ledger: WikiKnowledgeLedger, question: WikiWritingQuestion, optionId: string | undefined, written?: string, at = Date.now()): WikiKnowledgeLedger {
  const units = new Map(wikiLedgerUnits(ledger).map(unit => [unit.id, unit]));
  if ((optionId || written?.trim()) && wikiQuestionUsesExternalAlternative(question, id => units.get(id))) return ledger;
  const chosen = question.options.find(option => option.id === optionId), words = written?.trim();
  if (optionId && !chosen) return ledger;
  const targets = question.scoped ? question.unitIds.flatMap(id => {
    const unit = units.get(id);
    return unit ? [{ unitId: id, conversationId: unit.evidence.conversationId, messageId: unit.evidence.messageId,
      claim: unit.statement, quote: sourceMessageSignature(unit.evidence.quote) }] : [];
  }) : undefined;
  if ((chosen || words) && targets && targets.length !== question.unitIds.length) return ledger;
  const all = question.options.flatMap(option => option.actions);
  const priorAt = ledger.userAnswers?.find(answer => answer.questionId === question.id)?.at;
  let next = withDecision(ledger, [...new Set(all.flatMap(action => action.do === "owner" ? [] : action.units))]
    .filter(id => ledger.decisions?.[id]?.at === priorAt && !ledger.decisions?.[id]?.wholeUnit), undefined, at);
  const pairs = new Set(all.flatMap(action => action.do === "both" ? [`${action.units[0]}>${action.units[1]}`] : []));
  const owners = { ...next.userOwners }, scope = { ...next.scopeAnswers };
  const own = ledger.organization?.projectName ? aboutNameKey(ledger.organization.projectName) : "";
  const explicit = new Set(ledger.explicitProjectExclusions);
  for (const action of all) if (action.do === "owner" && !explicit.has(aboutNameKey(action.name))) { for (const id of action.units) delete owners[id]; delete scope[aboutNameKey(action.name)]; }
  next = { ...next, coexisting: (next.coexisting ?? []).filter(pair => !pairs.has(pair)), userOwners: owners, scopeAnswers: scope, userAnswers: (next.userAnswers ?? []).filter(answer => answer.questionId !== question.id) };
  // A rejection the answer does not support is left out; the answer still reaches the writer in the user's words.
  const kept = chosen ? keptFromRejection(ledger, question, chosen) : new Set<string>();
  if (chosen) for (const raw of chosen.actions) {
    let action = raw.do === "reject" ? { ...raw, units: raw.units.filter(id => !kept.has(id)) }
      : raw.do === "confirm" ? { ...raw, units: raw.units.filter(id => {
        const unit = units.get(id);
        return unit && !answerLeavesDetailsOpen(unit, question, chosen.label);
      }) } : raw;
    if (question.scoped && action.do !== "owner") {
      const verdict = action.do;
      const scopedIds = action.units.filter(id => {
        const unit = units.get(id);
        return unit && question.unitIds.includes(id) && wikiChoiceCoversUnit(unit, question, chosen.label, verdict);
      });
      if (!scopedIds.length || action.do === "both" && scopedIds.length !== 2) continue;
      action = action.do === "both" ? { ...action, units: [scopedIds[0], scopedIds[1]] } : { ...action, units: scopedIds };
    }
    if (!action.units.length) continue;
    if (action.do === "both") next = { ...withDecision(next, action.units, "confirmed", at), coexisting: [...next.coexisting ?? [], `${action.units[0]}>${action.units[1]}`] };
    else if (action.do === "owner") {
      const key = aboutNameKey(action.name);
      if (key === own || explicit.has(key)) continue;
      for (const id of action.units) next.userOwners![id] = action.name;
      next.scopeAnswers![key] = action.answer;
    }
    else next = withDecision(next, action.units, action.do === "confirm" ? "confirmed" : action.do === "reject" ? "rejected" : "open", at);
  }
  // Choosing an option settles what another option kept open ("两案并存，未最终指定前……", "宽度未定前 CSS 变量默认值暂用
  // 360px" under 暂不决定): those points said the choice was not made, and it now is. Left current, the chapter still read
  // "存储方案和弹窗宽度的最终选择暂不决定" after both were answered.
  if (!question.scoped && chosen?.actions.some(action => action.do === "confirm" || action.do === "both")) {
    const statements = new Map(wikiLedgerUnits(ledger).map(unit => [unit.id, unit.statement] as const)), mine = new Set(chosen.actions.flatMap(action => action.do === "owner" ? [] : action.units));
    const waiting = [...new Set(question.options.filter(option => option !== chosen).flatMap(option => option.actions.flatMap(action => action.do === "open" ? action.units : [])))].filter(id => !mine.has(id) && UNDECIDED.test(statements.get(id) ?? ""));
    if (waiting.length) next = withDecision(next, waiting, "rejected", at);
  }
  const answer = chosen?.label ?? words;
  if (answer) {
    next.writingQuestions = [...(next.writingQuestions ?? []).filter(item => item.id !== question.id), question];
    const record: WikiUserAnswer = { questionId: question.id, unitIds: question.unitIds, question: question.ask, answer, ...(chosen ? { optionId: chosen.id } : {}), at,
      ...(targets?.length ? { scope: { subject: question.about, targets } } : {}) };
    const roadmap = confirmedRoadmapChoice(next, record);
    const previous = ledger.userAnswers?.find(item => item.questionId === question.id);
    const previousChoices = [...previous?.previousChoices ?? []];
    if (previous && (previous.optionId !== record.optionId || previous.answer !== record.answer)) previousChoices.push({answer:previous.answer, at:previous.at});
    next.userAnswers = [...next.userAnswers ?? [], { ...record, ...(roadmap ? { roadmap } : {}), ...(previousChoices.length ? { previousChoices } : {}) }];
  }
  for (const key of ["coexisting", "userAnswers"] as const) if (!next[key]?.length) delete next[key];
  if (!Object.keys(next.userOwners ?? {}).length) delete next.userOwners;
  if (!Object.keys(next.scopeAnswers ?? {}).length) delete next.scopeAnswers;
  return { ...next, decisionsAt: at };
}

/** Units an answer's rejection would wrongly retire. The model writes each option's actions, and one run's answers
 * rejected far more than they settled:
 * - a unit stating other rules beside the one asked about ("BOM 必须从 Hardware IR 派生……；V0.1 不需要实时价格" for a
 *   question on 比价): less than three fifths of its clauses touch the question, the answer or what it confirms;
 * - the other of two modes the answer keeps ("浅色为主，支持切换深色" rejecting the dark palette): the answer names its mode;
 * - a unit saying what a unit the answer confirms says, in other words (another wording of the chosen positioning). */
const REJECT_TOUCH = .6, REJECT_SHARED = 2, RESTATES = .35, RESTATES_SHARED = 4, MODE_REACH = 8, LIMIT_CLAUSE = /^(?:本阶段|当前|第一版|V0\.1|前期)?[^，,。]{0,6}(?:不包含|不做|暂不|不需要|不开发|不提供|不实现)/u;

const MODES = ["深色", "浅色", "暗色", "亮色", "dark", "light", "移动端", "桌面", "mobile", "desktop"];

function keptFromRejection(ledger: WikiKnowledgeLedger, question: WikiWritingQuestion, chosen: WikiWritingQuestion["options"][number]): Set<string> {
  const units = new Map(wikiLedgerUnits(ledger).map(unit => [unit.id, unit]));
  const confirmed = chosen.actions.flatMap(action => action.do === "confirm" || action.do === "both" ? action.units : []).flatMap(id => units.get(id) ?? []);
  const asked = knowledgeTerms(`${question.about} ${question.ask} ${chosen.label} ${confirmed.map(unit => unit.statement).join(" ")}`);
  const shares = (text: string) => [...knowledgeTerms(text)].filter(term => asked.has(term)).length >= REJECT_SHARED;
  const label = chosen.label.toLowerCase(), kept = new Set<string>();
  for (const id of chosen.actions.flatMap(action => action.do === "reject" ? action.units : [])) {
    const unit = units.get(id);
    if (!unit) continue;
    if (answerLeavesRejectionOpen(unit, chosen.label)) { kept.add(id); continue; }
    // Rules are parted by semicolons and full stops; commas part one rule's qualifiers ("……工具，解决……问题，而非……").
    const clauses = unit.statement.split(/[；;。]/u).map(clause => clause.trim()).filter(clause => clause.length >= 4);
    const others = clauses.length >= 2 && clauses.filter(shares).length / clauses.length < REJECT_TOUCH;
    const statement = unit.statement.toLowerCase();
    // Its mode, said in it or by the question beside a value it gives ("深色（#0D0D0D）").
    const ask = question.ask.toLowerCase(), named = (word: string) => statement.includes(word) || (unit.statement.match(/#[0-9A-Fa-f]{6}|[A-Za-z][\w-]{2,}/gu) ?? []).some(token => { const at = ask.indexOf(token.toLowerCase()); return at >= 0 && ask.slice(Math.max(0, at - MODE_REACH), at).includes(word); });
    const mode = MODES.some(word => named(word) && label.includes(word) && !new RegExp(`(?:不|禁止|去掉|取消|无)[^，,。]{0,4}${word}`, "u").test(label) && !confirmed.some(other => other.statement.toLowerCase().includes(word)));
    const own = knowledgeTerms(unit.statement);
    // Another wording, not the opposite rule: short statements ("可选存 localStorage" / "禁止写入 localStorage") share most of
    // their few terms and say opposite things.
    const forbids = (text: string) => RULES_OUT_ZH.test(text);
    // Nor one giving other values for the same setting: "默认专注时长改为 50 分钟，休息 10 分钟" against the chosen "默认专注
    // 25 分钟、休息 5 分钟" shares nearly every word and is the option set aside. Kept as another wording, 50/10 stayed
    // current beside the answer 25/5, and 360px beside 380px.
    const numbers = (text: string) => new Set(text.match(/\d+(?:\.\d+)?/gu) ?? []);
    const otherValues = (text: string) => { const mine = numbers(unit.statement), theirs = numbers(text); return [...mine].some(value => !theirs.has(value)) && [...theirs].some(value => !mine.has(value)); };
    const restates = confirmed.some(other => { const theirs = knowledgeTerms(other.statement); const shared = [...own].filter(term => theirs.has(term)).length; return shared >= RESTATES_SHARED && shared / Math.max(1, Math.min(own.size, theirs.size)) >= RESTATES && forbids(other.statement) === forbids(unit.statement) && !otherValues(other.statement); });
    // A rule closing on a limit ("……提供复制采购清单功能，本阶段不包含商城、比价或价格信息"): the answer lifts the limit, which
    // the baseline already reads from the confirmed unit; the rule before it holds.
    const parts = unit.statement.split(/[，,]/u).map(part => part.trim()).filter(Boolean);
    const closingLimit = parts.length >= 3 && LIMIT_CLAUSE.test(parts[parts.length - 1]) && !parts.slice(0, -1).some(part => LIMIT_CLAUSE.test(part));
    if (others || mode || restates || closingLimit) kept.add(id);
  }
  return kept;
}
