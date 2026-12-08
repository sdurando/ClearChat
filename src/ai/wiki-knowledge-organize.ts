import { wikiUnitDecisionOrigin } from "./wiki-knowledge-state";
import { knowledgeScopesAgree,knowledgeTerms } from "../shared/knowledge-subject";
import { type WikiChapterPlan,type WikiKnowledgeOrganization,type WikiKnowledgeUnit,type WikiSubject } from "../shared/wiki-knowledge";
import { wikiByDiscussion,wikiSaidLater } from "../shared/wiki-sources";

/** What a decision switches to ("改为接入 LLM", "改用 IndexedDB") and a statement saying not to use it ("不重新调用
 * LLM", "无需接入 LLM"): the statement is the approach the decision left. Only Latin names are matched, so a common
 * word never ties two unrelated points. */
const SWITCH_TO = /(?:改为|改用|转为|切换到|换成|改由)[^，。；;]{0,10}?([A-Za-z][\w.+#-]*(?:\s[A-Z][\w.+#-]*)?)/gu;

const TECHNICAL_CHAPTER = /技术|架构|technical|architecture|engineering/iu;

export function opposesSwitch(decision: string, statement: string): boolean {
  const targets = [...decision.matchAll(SWITCH_TO)].map(match => match[1].trim()).filter(target => target.length >= 2);
  if (targets.some(target => new RegExp(`(?:不|无需|无须|不再|避免|不必)(?:重新|再|直接)?(?:调用|使用|接入|依赖|经过|引入)\\s*${target.replace(/[.+#]/gu, "\\$&")}`, "iu").test(statement))) return true;
  // What a decision says it is instead of ("由用户提供 API 密钥而非使用服务端环境变量"), and a statement doing just that
  // ("API Key 存储于服务器环境变量"): most of the left approach's words are in the statement, which does not refuse it.
  return [...decision.matchAll(INSTEAD_OF)].some(match => {
    const left = [...knowledgeTerms(match[1])], theirs = knowledgeTerms(statement);
    const shared = left.filter(term => theirs.has(term)).length;
    return left.length > 0 && shared >= Math.min(2, left.length) && shared / left.length >= INSTEAD_SHARE && !REFUSES.test(statement);
  });
}

/** An approach a later statement says it is chosen instead of ("确定采用 BYOK……而非仅使用服务端环境变量") is the earlier
 * one: one run told "API Key 仅存于服务器环境变量" as current beside BYOK, and the reader could not tell which to build.
 * Only an explicit 而非/而不是, said later in the discussion; "不再" and "不调用" also state plain rules. The earlier
 * statement is replaced. Returns the organization with those relations added. */
const CHOSEN_OVER = /(?:而非|而不是|\binstead of|\brather than)(?:仅|只|单纯|\sjust|\sonly)?(?:使用|采用|用|是|在|\susing)?\s*([^，。；;、（(,.]{3,24})/iu, CHOOSES = /确定|决定|改为|改用|采用|选择|实施|使用|\b(?:use|adopt|choose|switch to|go with|decided)\b/iu;

/** What a choice moves away from names a mechanism: where data lives, a server, a stored setting or a named technology.
 * "而非所有多 AI 用户" and "而非隐藏默认" are contrasts. */
const MECHANISM = /环境变量|服务端|服务器|后端|本地|云端|数据库|存储|localStorage|sessionStorage|IndexedDB|SQLite|[A-Z][A-Za-z]{2,}/u;

/** An earlier statement saying not to use something states a rule, not the approach left. */
const REFUSES_ANY = /不依赖|不使用|不直接|不显示|不得|无需|避免|禁止|严禁|而非|而不是|不再|替代|取代|\b(?:not|never|avoid|instead of|rather than|replace(?:s|d)?)\b/iu, SWITCH_TERMS = 3, SWITCH_COVER = .6;

export function explicitSwitches(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const live = organization.subjects.flatMap(subject => subject.unitIds).map(id => units.get(id)).filter((unit): unit is WikiKnowledgeUnit => Boolean(unit) && !unit!.about);
  const related = new Set(organization.relations.flatMap(relation => [`${relation.older}|${relation.newer}`, `${relation.newer}|${relation.older}`]));
  const added: WikiKnowledgeOrganization["relations"] = [];
  for (const choice of live) {
    // A choice of one approach over another ("确定采用 X，而非 Y"), not a contrast ("定位为……而非单纯的历史搜索").
    const match = choice.statement.match(CHOSEN_OVER), left = match?.[1]?.trim(), leftTerms = left ? [...knowledgeTerms(left)] : [];
    if (choice.evidence.pasted || !match || !left || leftTerms.length < SWITCH_TERMS || !MECHANISM.test(left) || !CHOOSES.test(choice.statement.slice(0, match.index))) continue;
    for (const earlier of live) {
      if (earlier === choice || !wikiSaidLater(choice, earlier) || related.has(`${earlier.id}|${choice.id}`) || REFUSES_ANY.test(earlier.statement)) continue;
      const theirs = knowledgeTerms(earlier.statement);
      if (!knowledgeScopesAgree(earlier.statement, choice.statement) || leftTerms.filter(term => theirs.has(term)).length / leftTerms.length < SWITCH_COVER) continue;
      const adopted = wikiUnitDecisionOrigin;
      added.push({ older: earlier.id, newer: choice.id, kind: "replaces", status: adopted(earlier) && !adopted(choice) ? "unresolved" : "resolved" }); related.add(`${earlier.id}|${choice.id}`);
    }
  }
  if (!added.length) return organization;
  report.switches_explicit = added.length;
  return { ...organization, relations: [...organization.relations, ...added] };
}

/** "X 而非 Y", "X 而不是 Y", "不再 Y": Y is what the decision leaves. A statement refusing something says no approach. */
const INSTEAD_OF = /(?:而非|而不是|不再)(?:使用|采用|用|是)?\s*([^，。；;、（(]{2,16})/gu, INSTEAD_SHARE = .5, REFUSES = /而非|而不是|不再|禁止|严禁|避免|不得|不要/u;

/** A workflow chapter, a technical chapter, and the names that make a subject technical: an engine, its parts,
 * the architecture, data models, storage or indexes. */
// Workflow and positioning chapters both tempt the planner with mechanism subjects ("混合检索 Agent 逻辑" under 产品定位).

const POSITIONING_CHAPTER = /定位|价值|愿景|用户画像|差异化|positioning|vision|value proposition/iu;

/** A chapter the plan names after another project (相关项目：X). */
const RELATED_TITLE = /^(?:相关项目|related project)\s*[:：]/iu;

/** A name as code writes it: lowerCamelCase (validateProject, fitView), snake_case, a call (parse()), or UPPER_SNAKE
 * (LOAD_REQUIRES_DRIVER). Product names (ChatGPT, GitHub, PingFang) and acronyms (GPIO, CTA) say nothing of the kind:
 * interface points name them as often. */
const CODE_NAME = /\b[a-z]+[A-Z]\w*\b|\b[A-Za-z]+_[A-Za-z0-9_]+\b|\b\w+\(\)/u;

/** Counted case-sensitively: case-insensitive, "[a-z]+[A-Z]" took every word (ChatGPT, Claude) for a code name. */
const CODE_NAMES = new RegExp(CODE_NAME.source, "gu");

/** A chapter about the interface: its look, layout and interaction. */
const INTERFACE_CHAPTER = /界面|视觉|交互|UI|interface|visual/iu;

/** What a statement is about, by the words it uses: an interface rule (sizes, colours, layout, controls) or a mechanism
 * (schemas, validators, interfaces between modules, electrical checks). */
const INTERFACE_WORDS = /字号|字重|行高|圆角|颜色|配色|#[0-9A-Fa-f]{6}\b|\d+(?:\.\d+)?\s*(?:px|rem)\b|间距|留白|按钮|面板|弹窗|折叠|布局|深色|浅色|主题|视觉|样式|动画|\b(?:Tab|Drawer|Sheet|Bottom Bar|font size|line height|border radius|colou?rs?|padding|margin|spacing|button|panel|modal|dialog|layout|dark mode|light mode|theme|animation|hover|toolbar)\b/giu;

/** A mechanism, in any project: a name as code writes it (validateProject, user_id, GPIO, I2C, parse()) or a word for
 * how a system works. The lists named one project's parts (GPIO, 电压, Hardware IR, Planner) and placed nothing in others. */
const MECHANISM_WORDS = new RegExp(`校验|验证|事务|接口|协议|数据库|存储|索引|算法|缓存|队列|后端|服务端|字段|函数|\\b(?:API|SDK|schema|database|storage|index|algorithm|transaction|validat\\w*|cache|queue|backend|server|endpoint|function|field|protocol)\\b`, "giu");

/** A statement about what is shown to the user ("架构图与接线图彻底分开") stays with the interface, however electrical. */
const SHOWN = /图|显示|展示|界面|模式|小白|用户/u;

const SIZES_AND_COLOURS = /字号|字重|行高|圆角|颜色|配色|#[0-9A-Fa-f]{6}\b|\d+(?:\.\d+)?\s*(?:px|rem)\b|max-width|fitView|视口|可视区域|\b(?:font size|line height|border radius|colou?rs?|viewport)\b/giu;

/** A check a system runs, in any project's words; with the mechanism words, what moves an interface chapter's point to
 * the technical one. */
const SYSTEM_CHECK = new RegExp(`检查|检测|冲突|兼容|合法|\\b(?:check|conflict|compatib\\w*)\\b`, "giu");

const wordsOf = (pattern: RegExp, text: string) => (text.match(pattern) ?? []).length;

/** A count of components: "6 个元件", "约 20-30 种高频使用元件", "50-100 个常用模块". */
const PART_COUNT = /\d+(?:\s*[-~～至到]\s*\d+)?\s*(?:个|种)[^。，,；;\d]{0,8}?(?:元件|模块|组件|零件)/u;

/** What a statement says is not there yet: "当前画布仅为架构预览，Validator 不检查电压". Only a check or capability
 * missing, and 当前 opening a clause: "当前浏览器会话中，不保存到服务器" is a rule, "插入当前 AI 输入框，暂不实现……" a
 * plan, neither a limit. */
const CURRENT_LIMIT = /(?:^|[，,。；;])\s*(?:当前|目前|现阶段|现在)[^。]{0,20}?(?:不|未|尚未|暂不)(?:检查|校验|支持|实现|包含|处理|验证)|\b(?:currently|for now|at present)\b[^.]{0,30}?\b(?:does not|doesn't|cannot|can't|won't)\s+(?:check|validate|support|handle|verify)\b/iu;

const LIMIT_SHARED = 4;

/** Points the writer can only tell together when they sit under one subject: the component counts of each stage (6 now,
 * 20-30 in the first catalog, 50-100 in V1), written in three chapters, read as three answers; a limit of now ("Validator
 * 不检查电压") under one subject and the check planned under another read as a contradiction. The counts move to the
 * subject holding most of them, a limit to the subject of the unit it shares most terms with. Subjects only. */
export function gatherAcrossStages(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const related = new Set(organization.chapters.filter(chapter => RELATED_TITLE.test(chapter.title)).flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const subjects = organization.subjects.map(subject => ({ ...subject, unitIds: [...subject.unitIds] }));
  const placed = new Set(organization.chapters.flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const own = subjects.filter(subject => placed.has(subject.id) && !related.has(subject.id));
  const homeOf = new Map(own.flatMap(subject => subject.unitIds.map(id => [id, subject] as const)));
  const live = [...homeOf.keys()].map(id => units.get(id)).filter((unit): unit is WikiKnowledgeUnit => Boolean(unit) && !unit!.about);
  const move = (id: string, to: WikiSubject) => { const from = homeOf.get(id)!; if (from === to) return false; from.unitIds = from.unitIds.filter(other => other !== id); to.unitIds.push(id); homeOf.set(id, to); return true; };
  let counts = 0, limits = 0;
  const counted = live.filter(unit => PART_COUNT.test(unit.statement));
  if (counted.length >= 3 && new Set(counted.map(unit => homeOf.get(unit.id)!.id)).size >= 2 && new Set(counted.map(unit => unit.statement.match(PART_COUNT)![0].match(/\d+/u)![0])).size >= 2) {
    const tally = new Map<WikiSubject, number>(); for (const unit of counted) tally.set(homeOf.get(unit.id)!, (tally.get(homeOf.get(unit.id)!) ?? 0) + 1);
    const to = [...tally].sort((a, b) => b[1] - a[1])[0][0];
    for (const unit of counted) if (move(unit.id, to)) counts++;
  }
  for (const unit of live.filter(item => CURRENT_LIMIT.test(item.statement))) {
    const terms = knowledgeTerms(unit.statement);
    const best = live.filter(other => other !== unit && !CURRENT_LIMIT.test(other.statement) && homeOf.get(other.id) !== homeOf.get(unit.id)).map(other => { const theirs = knowledgeTerms(other.statement); let shared = 0; for (const term of terms) if (theirs.has(term)) shared++; return { other, shared }; }).sort((a, b) => b.shared - a.shared)[0];
    if (best && best.shared >= LIMIT_SHARED && move(unit.id, homeOf.get(best.other.id)!)) limits++;
  }
  if (!counts && !limits) return organization;
  if (counts) report.stage_counts_gathered = counts;
  if (limits) report.current_limits_gathered = limits;
  return { ...organization, subjects: subjects.filter(subject => subject.unitIds.length) };
}

/** What the project is, told in several subtopics of its positioning chapter ("AI Circuit Studio 定位为……", "产品初始形式
 *确定为桌面优先的网站", "产品形态定位为 Web 端可视化工作台", "面向大学生……的自然语言硬件设计工作台"): each subtopic's
 * writer told it again, four times in one run. They gather in the subject holding most of them, where the writer tells
 * the positioning once with what each adds. Other chapters and other points stay where they are. */
// The project or product itself, never a part of it ("右侧 AI 面板定位为 Hardware Copilot" is the panel's).
const SAYS_WHAT_IT_IS = /^(?:本|该|这个)?(?:项目|产品)(?:的)?(?:初始)?(?:形态|形式)?(?:定位|确定)?(?:为|是)|^面向[^。；]{0,24}(?:大学生|初学者|小白|新手|创客|开发者)[^。；]{0,30}(?:工作台|平台|工具|助手|应用)/u;

export function gatherPositioning(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const chapter = organization.chapters.find(item => POSITIONING_CHAPTER.test(item.title) && !TECHNICAL_CHAPTER.test(item.title) && !INTERFACE_CHAPTER.test(item.title));
  if (!chapter) return organization;
  const inChapter = new Set(chapter.subtopics.flatMap(topic => topic.subjectIds));
  const subjects = organization.subjects.map(subject => ({ ...subject, unitIds: [...subject.unitIds] }));
  const says = (id: string) => { const unit = units.get(id); return Boolean(unit) && !unit!.about && (POSITION_STATEMENT.test(unit!.statement) || SAYS_WHAT_IT_IS.test(unit!.statement)); };
  const holding = subjects.filter(subject => inChapter.has(subject.id)).map(subject => ({ subject, ids: subject.unitIds.filter(says) })).filter(item => item.ids.length);
  if (holding.length < 2) return organization;
  const home = [...holding].sort((a, b) => b.ids.length - a.ids.length)[0].subject;
  let moved = 0;
  for (const { subject, ids } of holding) {
    if (subject === home) continue;
    subject.unitIds = subject.unitIds.filter(id => !ids.includes(id)); home.unitIds.push(...ids); moved += ids.length;
  }
  report.positioning_gathered = moved;
  const live = new Set(subjects.filter(subject => subject.unitIds.length).map(subject => subject.id));
  return { ...organization, subjects: subjects.filter(subject => live.has(subject.id)), chapters: organization.chapters.map(item => ({ ...item, subtopics: item.subtopics.map(topic => ({ ...topic, subjectIds: topic.subjectIds.filter(id => live.has(id)) })).filter(topic => topic.subjectIds.length) })) };
}

/** One tool or product the project plans around, told in several subjects with different plans ("集成 Wokwi 在线仿真器"
 * under 验证引擎, "V1 不自建仿真器，跳转至 Wokwi" under 竞品, "Wokwi 推迟至 Prompt 到 Code 稳定后" under 路线): each
 * chapter told its own as the plan. A name a few points are about (at most NAMED_MAX, not lists naming many things) gathers
 * them in the subject of the latest, where the writer tells what holds now and the rest as stages. */
const NAMED = /\b[A-Z][A-Za-z0-9]{3,}\b/gu, NAMED_MAX = 6, LIST_NAMES = 4;

export function gatherNamedItems(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const placed = new Set(organization.chapters.flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const subjects = organization.subjects.map(subject => ({ ...subject, unitIds: [...subject.unitIds] }));
  const homeOf = new Map(subjects.filter(subject => placed.has(subject.id)).flatMap(subject => subject.unitIds.map(id => [id, subject] as const)));
  const live = [...homeOf.keys()].map(id => units.get(id)).filter((unit): unit is WikiKnowledgeUnit => Boolean(unit) && !unit!.about);
  const namesOf = (unit: WikiKnowledgeUnit) => [...new Set(unit.statement.match(NAMED) ?? [])];
  // A plan for the tool itself, not a word in passing: integrate, send to, defer, adopt it ("集成 Wokwi", "跳转至 Wokwi",
  // "Wokwi 仿真集成推迟"). An all-caps word (VERIFIED, TODO) is no tool; "Light", "Explorer" or "GitHub" in passing moved
  // two dozen points of one run before this.
  const escaped = (name: string) => name.replace(/[.+#]/gu, (char: string) => `\\${char}`);
  const plans = (name: string, text: string) => new RegExp(`(?:集成|接入|跳转(?:至|到)|导出(?:至|到)|引入|采用|改用|对接)\\s*${escaped(name)}|${escaped(name)}\\s*(?:仿真|在线仿真)?(?:集成|接入)?\\s*(?:推迟|延后|暂缓|作为|用于)`, "u").test(text);
  const names = new Set(live.flatMap(namesOf).filter(name => !/^[A-Z0-9]+$/u.test(name)));
  let moved = 0;
  for (const name of names) {
    const about = live.filter(unit => { const own = namesOf(unit); return own.includes(name) && own.length < LIST_NAMES && plans(name, unit.statement) && ["plan", "decision", "mechanism", "constraint"].includes(unit.kind); });
    if (about.length < 2 || about.length > NAMED_MAX || new Set(about.map(unit => homeOf.get(unit.id))).size < 2) continue;
    const latest = [...about].sort((a, b) => wikiByDiscussion(b, a))[0], home = homeOf.get(latest.id)!;
    for (const unit of about) {
      const from = homeOf.get(unit.id)!;
      if (from === home) continue;
      from.unitIds = from.unitIds.filter(id => id !== unit.id); home.unitIds.push(unit.id); homeOf.set(unit.id, home); moved++;
    }
  }
  if (!moved) return organization;
  report.named_items_gathered = moved;
  return { ...organization, subjects: subjects.filter(subject => subject.unitIds.length) };
}

/** Versions of one setting told with other values in two subjects ("底部区域默认折叠为 36-40px 的 Bottom Bar" under 工作台,
 * "底部 Drawer 默认收起，仅保留 40-48px 高的 Tab Bar" under 布局): each chapter's writer saw one and wrote it as the
 * rule. Two units each giving a measure, with different figures, sharing six or more terms (45% of the shorter one's)
 * are one setting: the later moves to the earlier one's subject, where the writer tells it once with what each version
 * gives. Different objects of one kind (a toolbar and a navigation bar, 4 shared terms) stay apart. Subjects only. */
// A colour is a measure too: three palettes (#FAFAFA…, #101011…, Page #FFFFFF…) were written as three rules.
const MEASURED = /\d+(?:\.\d+)?\s*(?:[-–~～至到]\s*\d+(?:\.\d+)?\s*)?(?:px|ms|%|pt|rem|em|秒|毫秒)|#[0-9A-Fa-f]{6}\b/giu, VERSION_SHARED = 6, VERSION_COVER = .45;

export function gatherVersions(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const placed = new Set(organization.chapters.flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const subjects = organization.subjects.map(subject => ({ ...subject, unitIds: [...subject.unitIds] }));
  const homeOf = new Map(subjects.filter(subject => placed.has(subject.id)).flatMap(subject => subject.unitIds.map(id => [id, subject] as const)));
  const figures = (text: string) => (text.match(MEASURED) ?? []).map(value => value.replace(/\s+/gu, "")).sort().join(",");
  const live = [...homeOf.keys()].map(id => units.get(id)).filter((unit): unit is WikiKnowledgeUnit => Boolean(unit) && !unit!.about && Boolean(figures(unit!.statement)))
    .sort(wikiByDiscussion).map(unit => ({ unit, terms: knowledgeTerms(unit.statement), figures: figures(unit.statement) }));
  let moved = 0;
  for (let later = 1; later < live.length; later++) for (let first = 0; first < later; first++) {
    const a = live[first], b = live[later], to = homeOf.get(a.unit.id)!, from = homeOf.get(b.unit.id)!;
    if (to === from || a.figures === b.figures) continue;
    let shared = 0; for (const term of b.terms) if (a.terms.has(term)) shared++;
    if (shared < VERSION_SHARED || shared / Math.min(a.terms.size, b.terms.size) < VERSION_COVER) continue;
    from.unitIds = from.unitIds.filter(id => id !== b.unit.id); to.unitIds.push(b.unit.id); homeOf.set(b.unit.id, to); moved++;
    break;
  }
  if (!moved) return organization;
  report.versions_gathered = moved;
  return { ...organization, subjects: subjects.filter(subject => subject.unitIds.length) };
}

/** Two statements of one rule in other words: seven or more shared terms, seven tenths of the shorter one's. */
const TWIN_SHARED = 7, TWIN_COVER = .7;

const TWIN_KINDS: Array<WikiKnowledgeUnit["kind"]> = ["constraint", "mechanism", "fact", "decision"];

/** One rule said in two subjects ("Hardware IR 是唯一可信数据源" under 整体技术栈 and under 硬件验证; "Vision Model 不是事实源"
 * under 视觉识别 and 元件库) is explained twice, each subject's writer seeing only its own. The pair gathers in the subject
 * whose other points share most of its terms, where the writer tells it once. A plan step naming the same parts ("Phase1: Next.js/TS/
 * Tailwind") is a different point from the stack itself: rules and facts only. Subjects only. */
export function gatherTwins(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const related = new Set(organization.chapters.filter(chapter => RELATED_TITLE.test(chapter.title)).flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const placed = new Set(organization.chapters.flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const subjects = organization.subjects.map(subject => ({ ...subject, unitIds: [...subject.unitIds] }));
  const homeOf = new Map(subjects.filter(subject => placed.has(subject.id) && !related.has(subject.id)).flatMap(subject => subject.unitIds.map(id => [id, subject] as const)));
  const live = [...homeOf.keys()].map(id => units.get(id)).filter((unit): unit is WikiKnowledgeUnit => Boolean(unit) && !unit!.about && TWIN_KINDS.includes(unit!.kind)).map(unit => ({ unit, terms: knowledgeTerms(unit.statement) }));
  const positioned = new Set(organization.chapters.filter(chapter => POSITIONING_CHAPTER.test(chapter.title) && !TECHNICAL_CHAPTER.test(chapter.title)).flatMap(chapter => chapter.subtopics.flatMap(topic => topic.subjectIds)));
  const termsOf = (subject: WikiSubject, except: string[]) => new Set(subject.unitIds.filter(id => !except.includes(id)).slice(0, 40).flatMap(id => [...knowledgeTerms(units.get(id)?.statement ?? "")]));
  let moved = 0;
  for (let later = 1; later < live.length; later++) for (let first = 0; first < later; first++) {
    const a = live[first], b = live[later], from = homeOf.get(b.unit.id)!, to = homeOf.get(a.unit.id)!;
    if (from === to || Math.min(a.terms.size, b.terms.size) < TWIN_SHARED) continue;
    let shared = 0; for (const term of b.terms) if (a.terms.has(term)) shared++;
    if (shared < TWIN_SHARED || shared / Math.min(a.terms.size, b.terms.size) < TWIN_COVER) continue;
    // The pair goes where both read best: the subject whose other points share more of their terms.
    const fit = (subject: WikiSubject, except: string[]) => { const theirs = termsOf(subject, except); let sum = 0; for (const item of [a, b]) for (const term of item.terms) if (theirs.has(term)) sum++; return sum; };
    // Never into the positioning chapter: a mechanism said once there too belongs with the mechanisms.
    const ids = [a.unit.id, b.unit.id], best = fit(to, ids) >= fit(from, ids) ? to : from;
    const positioning = POSITION_STATEMENT.test(a.unit.statement) || POSITION_STATEMENT.test(b.unit.statement);
    const home = positioning && (positioned.has(to.id) || positioned.has(from.id)) ? positioned.has(to.id) ? to : from
      : positioned.has(best.id) && !positioned.has((best === to ? from : to).id) ? best === to ? from : to : best;
    const unit = home === to ? b.unit : a.unit, leaving = home === to ? from : to;
    leaving.unitIds = leaving.unitIds.filter(id => id !== unit.id); home.unitIds.push(unit.id); homeOf.set(unit.id, home); moved++;
    break;
  }
  if (!moved) return organization;
  report.twins_gathered = moved;
  return { ...organization, subjects: subjects.filter(subject => subject.unitIds.length) };
}

/** A statement of what the project is: its positioning or core aim, said of the project itself, or by its name
 * ("AI Circuit Studio 定位为面向大学生……"): positioned for its users, not a part positioned as a panel. */
const POSITION_STATEMENT = /^(?:本|该|这个)?(?:项目|产品|平台)(?:的)?(?:定位(?:为|是)|核心目标是|是面向)|^[^，。,]{0,30}?定位(?:为|是)[^。，,]{0,6}面向|^(?:the |this )?(?:project|product|app|tool)(?:'s)? (?:is positioned as|positioning is|is built for|targets)\b|^[^,.]{0,30}? is positioned as (?:a |an )?[^,.]{0,20}?\bfor\b/iu;

/** Units a broad subject carried into the wrong chapter: an interface rule ("正文文字不得低于 14px，行高 1.65") in the
 * technical chapter, an electrical check ("基于 supplyVoltage 和 logicVoltage 判断逻辑电平兼容性") in the interface
 * chapter. A unit using two or more words of the other kind and none of its chapter's kind moves to the subject of
 * the other chapter that shares most of its words. Subjects only: the directory and its subtopics stay. */
export function placeUnitsByKind(organization: WikiKnowledgeOrganization, units: Map<string, WikiKnowledgeUnit>, report: Record<string, number> = {}): WikiKnowledgeOrganization {
  const technical = organization.chapters.find(chapter => TECHNICAL_CHAPTER.test(chapter.title) && !INTERFACE_CHAPTER.test(chapter.title));
  const visual = organization.chapters.find(chapter => INTERFACE_CHAPTER.test(chapter.title) && !TECHNICAL_CHAPTER.test(chapter.title));
  const positioning = organization.chapters.find(chapter => POSITIONING_CHAPTER.test(chapter.title) && !TECHNICAL_CHAPTER.test(chapter.title) && !INTERFACE_CHAPTER.test(chapter.title));
  if (!visual && !positioning) return organization;
  const subjectsOf = (chapter: WikiChapterPlan | undefined) => new Set(chapter?.subtopics.flatMap(topic => topic.subjectIds) ?? []);
  const inTechnical = subjectsOf(technical), inVisual = subjectsOf(visual), inPositioning = subjectsOf(positioning);
  // Another project's chapter keeps its own units.
  const inRelated = new Set(organization.chapters.filter(chapter => RELATED_TITLE.test(chapter.title)).flatMap(chapter => [...subjectsOf(chapter)]));
  const subjects = organization.subjects.map(subject => ({ ...subject, unitIds: [...subject.unitIds] }));
  let chapters = organization.chapters;
  // A positioning chapter may contain only a competitor comparison. Never put our
  // own positioning under that competitor's subject merely because it is the only one.
  if (positioning && !subjects.some(subject => inPositioning.has(subject.id) && subject.unitIds.some(id => units.get(id) && !units.get(id)!.about))) {
    const id = `${positioning.id}:own-positioning`;
    subjects.push({ id, name: positioning.title, aliases: [], unitIds: [] });
    inPositioning.add(id);
    chapters = chapters.map(chapter => chapter.id === positioning.id ? { ...chapter, subtopics: [{ title: positioning.title, subjectIds: [id] }, ...chapter.subtopics] } : chapter);
  }
  const termsOf = (subject: WikiSubject) => new Set(subject.unitIds.slice(0, 30).flatMap(id => [...knowledgeTerms(units.get(id)?.statement ?? "")]));
  const target = (statement: string, among: Set<string>) => {
    const own = knowledgeTerms(statement);
    return subjects.filter(subject => among.has(subject.id) && (!subject.unitIds.length || subject.unitIds.some(id => units.get(id) && !units.get(id)!.about))).map(subject => { const theirs = termsOf(subject); let shared = 0; for (const term of own) if (theirs.has(term)) shared++; return { subject, shared }; }).sort((a, b) => b.shared - a.shared)[0]?.subject;
  };
  let moved = 0;
  for (const subject of subjects) {
    if (inRelated.has(subject.id)) continue;
    const from = inVisual.has(subject.id) ? "visual" : inPositioning.has(subject.id) ? "positioning" : "other";
    for (const id of [...subject.unitIds]) {
      const unit = units.get(id);
      if (!unit || unit.about) continue;
      // Moved only on words that say nothing else: sizes and colours, or electrical checks. Broader words ("界面",
      // "布局", "接口", "IR") belong to both chapters ("禁止在用户界面直接使用 Hardware IR 等工程词汇" is an interface rule).
      // From any chapter: one run put page widths under 文档与维护 and the canvas zoom under 元件库.
      const looks = wordsOf(INTERFACE_WORDS, unit.statement), works = wordsOf(MECHANISM_WORDS, unit.statement) + wordsOf(CODE_NAMES, unit.statement);
      // What the project is ("项目定位为面向……的工作台") goes to the positioning chapter: told under 开发规划, the
      // overview counted it there and the positioning row read 未见你的确认.
      const to = from !== "positioning" && positioning && POSITION_STATEMENT.test(unit.statement) ? inPositioning
        : from !== "visual" && visual && ((sizes: number) => sizes >= 2 && sizes > works)(wordsOf(SIZES_AND_COLOURS, unit.statement)) ? inVisual
        : from === "visual" && technical && works + wordsOf(SYSTEM_CHECK, unit.statement) >= 2 && looks === 0 && !SHOWN.test(unit.statement) ? inTechnical : undefined;
      if (!to) continue;
      const home = target(unit.statement, to);
      if (!home || home === subject) continue;
      subject.unitIds = subject.unitIds.filter(other => other !== id); home.unitIds.push(id); moved++;
    }
  }
  if (!moved) return organization;
  report.units_placed_by_kind = moved;
  const liveSubjects = subjects.filter(subject => subject.unitIds.length), liveIds = new Set(liveSubjects.map(subject => subject.id));
  return { ...organization, subjects: liveSubjects, chapters: chapters.map(chapter => ({ ...chapter, subtopics: chapter.subtopics.map(topic => ({ ...topic, subjectIds: topic.subjectIds.filter(id => liveIds.has(id)) })).filter(topic => topic.subjectIds.length) })) };
}
