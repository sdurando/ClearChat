import { expect,it } from "vitest";
import { pendingWritingQuestions,withWritingAnswer } from "./wiki-writing-questions";
import { resolveWikiReading } from "./wiki-knowledge-reading";
import type { WikiKnowledgeLedger,WikiKnowledgeUnit,WikiWritingQuestion } from "../shared/wiki-knowledge";
import { readQuestions,wikiLocalAnswer } from "./wiki-question-parse";
import { wikiRoadmapScope } from "../shared/wiki-roadmap-scope";
const unit = (index: number, statement: string, extra: Partial<WikiKnowledgeUnit> = {}): WikiKnowledgeUnit => ({ id: `u${index}`, subject: "密钥", statement, kind: "constraint", details: [], evidence: { evidenceId: `e${index}`, conversationId: "c", messageId: `m${index}`, messageIndex: index, role: "assistant", pasted: false, quote: statement }, adoption: { status: "proposal" }, delivery: "unknown", ...extra });
const earlier = unit(1, "可选“在此设备记住”时把 API Key 存 localStorage。"), later = unit(2, "API Key 仅保存在内存，禁止写入 localStorage。");
const atlas = unit(3, "需识别新决定替代旧决定的关系，避免保留冲突方案。", { subject: "决策演变" });
const header = unit(4, "Header 不显示 Provider 连接状态。", { subject: "界面", details: ["除非用户正在进行需要 Provider 的任务。"] });
header.evidence.quote = "Header 不显示 Provider 连接状态。除非用户正在进行需要 Provider 的任务。";
const book = (): WikiKnowledgeLedger => ({ version: 1, generatedAt: 0, status: "complete", materials: 4, batches: [{ sourceIds: [], status: "ok", units: [earlier, later, atlas, header], rejected: {} }],
  organization: { version: 1, generatedAt: 7, status: "complete", subjects: [{ id: "s", name: "密钥", aliases: [], unitIds: [earlier.id, later.id, atlas.id, header.id] }], merged: [], report: {},
    relations: [{ older: earlier.id, newer: later.id, kind: "replaces", status: "unresolved" }], chapters: [{ id: "c", title: "安全", question: "", group: "", subtopics: [{ title: "密钥", subjectIds: ["s"] }] }] } });

it("projects the selected release without rejecting a different release or confirming extras", () => {
  const first = unit(5, "V0 阶段不包含拖拽画布，仅提供“一句话需求 -> AI分析 -> 输出推荐方案/BOM/接线/代码”的静态结果页，用于验证核心价值。", { subject: "V0 MVP" });
  const follow = unit(6, "在 V0 验证通过后引入画布，支持 Hardware IR 和实时规则检查。", { subject: "画布规划", kind: "plan" });
  const ledger = book();
  ledger.batches[0].units.push(first, follow);
  ledger.organization!.subjects[0].unitIds.push(first.id, follow.id);
  const question: WikiWritingQuestion = { id: "canvas-scope", organization: 7, about: "V1画布", ask: "V1版本是否包含交互式画布，还是仅保留V0的静态结果页？",
    unitIds: [first.id, follow.id], options: [
      { id: "include", label: "V1包含画布", actions: [{ do: "confirm", units: [follow.id] }, { do: "reject", units: [first.id] }] },
      { id: "static", label: "V1仅静态页", actions: [{ do: "confirm", units: [first.id] }] },
    ] };
  const selected = withWritingAnswer(ledger, question, "include", undefined, 8);
  expect(selected.decisions?.[first.id]).toBeUndefined();
  expect(selected.decisions?.[follow.id]).toBeUndefined();
  const legacy = { ...selected, decisions: { [first.id]: { verdict: "rejected" as const, at: 8 }, [follow.id]: { verdict: "confirmed" as const, at: 8 } } };
  const reading = resolveWikiReading(legacy);
  const answer = reading.units.find(item => item.id === "answer:canvas-scope:include")!;
  expect(answer.statement).toBe("V1包含画布。");
  expect(reading.statuses.get(answer.id)).toBe("confirmed");
  expect(wikiLocalAnswer(reading.ledger, answer.id)?.answer).toBe("V1包含画布");
  expect(reading.statuses.get(first.id)).not.toBe("history");
  expect(reading.statuses.get(follow.id)).not.toBe("confirmed");
  expect(wikiRoadmapScope(answer).rawLabels).toEqual(["V1"]);
  const restorable = reading.ledger.writingQuestions?.find(item => item.id === question.id);
  if (!restorable) throw new Error("Missing saved choice");
  expect(restorable.options.map(option => option.id)).toEqual(["include", "static"]);
  const changed = withWritingAnswer(legacy, restorable, "static", undefined, 9);
  const updated = resolveWikiReading(changed);
  expect(updated.units.find(item => item.id === "answer:canvas-scope:static")?.statement).toBe("V1仅静态页。");
  expect(updated.statuses.get("answer:canvas-scope:static")).toBe("confirmed");
  expect(updated.units.some(item => item.id === answer.id)).toBe(false);
  expect(updated.statuses.get(first.id)).toBe("proposal");
  expect(updated.statuses.get(follow.id)).toBe("proposal");
  expect(changed.userAnswers?.[0].previousChoices?.[0].answer).toBe("V1包含画布");
  expect(legacy.decisions[first.id].verdict).toBe("rejected");
});

it("derives stage, priority and exclusion without assigning an unsupported current release", () => {
  const staged = unit(8, "M3.2 暂不做拍照识别，Phase B / GitHub Alpha 讨论开放。");
  expect(wikiRoadmapScope(staged)).toMatchObject({
    rawLabels: ["M3.2", "Phase B", "GitHub Alpha"], priorities: [], bucket: "out_of_scope", exclusionType: "phase_only", exclusionLabels: ["M3.2"],
  });
  const priority = unit(9, "Phase A 优先级为 P0。");
  expect(wikiRoadmapScope(priority)).toMatchObject({ rawLabels: ["Phase A"], priorities: ["P0"], bucket: undefined });
  const boundary = unit(10, "永久禁止向第三方写入密钥。");
  expect(wikiRoadmapScope(boundary)).toMatchObject({ exclusionType: "permanent", bucket: "out_of_scope" });
});

it("does not ask a paraphrased choice with new source IDs after the user answered it", () => {
  const old = unit(5, "检索结果使用 Compact Rows/List。"), next = unit(6, "结果列表可采用 Compact Rows/List。");
  const alternative = unit(7, "搜索结果按已归档和未归档两组显示。");
  const ledger = book();
  ledger.batches[0].units.push(old, next, alternative);
  ledger.organization!.subjects[0].unitIds.push(old.id, next.id, alternative.id);
  const options = (id: string): WikiWritingQuestion["options"] => [
    { id: "rows", label: "Compact Rows/List", actions: [{ do: "confirm", units: [id] }] },
    { id: "groups", label: "分为已归档和未归档两组", actions: [{ do: "confirm", units: [alternative.id] }] },
  ];
  const asked: WikiWritingQuestion = { id: "original", about: "检索结果", organization: 7, ask: "检索结果的样式是 Compact Rows/List，还是分为已归档和未归档两组？",
    unitIds: [old.id, alternative.id], options: options(old.id) };
  const repeated: WikiWritingQuestion = { ...asked, id: "rewritten", ask: "检索结果最终采用 Compact Rows/List 还是分为已归档和未归档两组？", unitIds: [next.id, alternative.id], options: options(next.id) };
  const version = { ...repeated, id: "version", ask: "V2 " + repeated.ask };
  const change = { ...repeated, id: "change", ask: repeated.ask.replace("已归档和未归档", "当前项目和其他项目") };
  const answered = withWritingAnswer(ledger, asked, "rows", undefined, 8);
  const queue = { ...answered, writingQuestions: [...answered.writingQuestions ?? [], repeated, version, change] };
  expect(pendingWritingQuestions(queue).map(question => question.id)).toEqual([version.id, change.id]);
  const reading = resolveWikiReading(queue);
  expect(pendingWritingQuestions(reading.ledger, reading.statuses).map(question => question.id)).toEqual([version.id, change.id]);
});

it("drops a question or an answer that shows an id the model was sent", () => {
  const real = new Map([["k1", "u1"], ["k2", "u2"]]);
  const option = (label: string) => ({ label, actions: [{ do: "confirm", units: ["k1"] }] });
  expect(readQuestions({ questions: [{ about: "密钥", ask: "k1 和 k2 哪个算数？", unitIds: ["k1", "k2"], options: [option("是"), option("否")] }] }, real, 1)).toEqual([]);
  expect(readQuestions({ questions: [{ about: "密钥", ask: "密钥放在哪里？", unitIds: ["k1"], options: [option("按 k1"), option("本地")] }] }, real, 1)).toEqual([]);
  expect(readQuestions({ questions: [{ about: "密钥", ask: "密钥放在哪里？", unitIds: ["k1"], options: [option("服务端"), option("本地")] }] }, real, 1)).toHaveLength(1);
});

it("keeps from an answer's rejection a unit with other rules, the other mode the answer keeps, and another wording of what it confirms", () => {
  const light = unit(1, "主背景接近 #FAFAFA，文字接近 #18181B。"), dark = unit(2, "主背景 #0D0D0D ~ #111111，Panel #151515，Border #27272A。");
  const wish = unit(3, "针对小白用户，项目应增加直接询问购买清单、提供比价推荐及链接的功能。"), bom = unit(4, "BOM 必须从 Hardware IR 派生，不由 LLM 重新生成；V0.1 不需要实时价格、商城购买或电商链接。");
  const missing = unit(5, "明确区分已有和缺少元件，对缺少元件显示采购规格，提供复制采购清单功能，本阶段不包含商城、比价或价格信息。"), early = unit(6, "前期不做实时全网比价，仅提供中英文搜索词，引导用户自行购买缺失零件。");
  const chosen = unit(7, "项目定位为 AI Hardware Canvas，即面向大学生和硬件初学者的 Web 端可视化工作台，通过自然语言生成硬件方案。");
  const same = unit(8, "面向大学生、电子/嵌入式初学者和创客的自然语言硬件设计工作台，核心是帮助小白理解并搭建硬件系统。"), other = unit(9, "项目定位为面向硬件小白的AI辅助硬件设计工具，解决“有想法但不会电子设计”的问题，而非专业EDA软件。");
  const ledger = { ...book(), batches: [{ sourceIds: [], status: "ok" as const, units: [light, dark, wish, bom, missing, early, chosen, same, other], rejected: {} }] };
  const ask = (id: string, about: string, text: string, label: string, confirm: string[], reject: string[]) => ({ id, about, ask: text, unitIds: [...confirm, ...reject], organization: 1, options: [{ id: "o1", label, actions: [{ do: "confirm" as const, units: confirm }, { do: "reject" as const, units: reject }] }, { id: "o2", label: "暂不确定", actions: [] }] });
  let next = withWritingAnswer(ledger, ask("q1", "首页视觉", "首页采用浅色（#FAFAFA）还是深色（#0D0D0D）作为默认主背景？", "浅色为主，支持切换深色", [light.id], [dark.id]), "o1");
  next = withWritingAnswer(next, ask("q2", "比价", "当前阶段是否包含“直接询问购买清单、提供比价推荐及链接”的功能？", "包含，需实现比价和链接推荐", [wish.id], [bom.id, missing.id, early.id]), "o1");
  next = withWritingAnswer(next, ask("q3", "定位", "项目核心定位是“AI Hardware Canvas”工作台，还是通用的“AI辅助硬件设计工具”？", "定位为 AI Hardware Canvas", [chosen.id], [same.id, other.id]), "o1");
  const verdict = (id: string) => next.decisions?.[id]?.verdict;
  expect([light, wish, chosen].map(item => verdict(item.id))).toEqual([undefined, "confirmed", "confirmed"]);
  expect([early, other].map(item => verdict(item.id))).toEqual(["rejected", "rejected"]);
  // Kept: the dark mode the answer keeps, the BOM rule, the rule closing on a limit, the same positioning in other words.
  expect([dark, bom, missing, same].map(item => verdict(item.id))).toEqual([undefined, undefined, undefined, undefined]);
  // The answer still reaches the writer for every unit asked about.
  expect(next.userAnswers?.find(answer => answer.questionId === "q2")?.unitIds).toContain(bom.id);
});

it("rejects the option set aside when it gives other values for the same setting", () => {
  const short = unit(1, "第一版默认专注时长为25分钟，短休息时长为5分钟。"), long = unit(2, "用户决定将默认专注时长改为 50 分钟，休息时长改为 10 分钟。", { evidence: { evidenceId: "e2", conversationId: "c", messageId: "m2", messageIndex: 2, role: "user", pasted: false, quote: "" } });
  const ledger = { ...book(), batches: [{ sourceIds: [], status: "ok" as const, units: [short, long], rejected: {} }] };
  const question = { id: "q1", about: "默认专注/休息时长", ask: "第一版默认时长用 25/5 还是 50/10？", unitIds: [short.id, long.id], organization: 1, options: [{ id: "o1", label: "25分钟专注，5分钟休息", actions: [{ do: "confirm" as const, units: [short.id] }, { do: "reject" as const, units: [long.id] }] }, { id: "o2", label: "暂不确定", actions: [] }] };
  const next = withWritingAnswer(ledger, question, "o1");
  expect(next.decisions?.[short.id]?.verdict).toBe("confirmed");
  // Nearly every word is shared, but 50/10 is not another wording of 25/5.
  expect(next.decisions?.[long.id]?.verdict).toBe("rejected");
});

it("retires what another option kept open once a choice is made", () => {
  const narrow = unit(1, "宽度固定为360px。"), wide = unit(2, "建议将 Popup 宽度设为 380px。"), both = unit(3, "弹窗宽度保留 B1（380px）与 B2（360px）两案并存，未最终指定前不做选择。"), tip = unit(4, "宽度可用 CSS 变量控制。");
  const ledger = { ...book(), batches: [{ sourceIds: [], status: "ok" as const, units: [narrow, wide, both, tip], rejected: {} }] };
  const question = { id: "q", about: "Popup 宽度", ask: "Popup 宽度定为 360px 还是 380px？", unitIds: [narrow.id, wide.id, both.id, tip.id], organization: 1, options: [
    { id: "o1", label: "380px", actions: [{ do: "confirm" as const, units: [wide.id] }, { do: "reject" as const, units: [narrow.id] }] },
    { id: "o3", label: "暂不决定", actions: [{ do: "open" as const, units: [both.id, tip.id] }] }] };
  const next = withWritingAnswer(ledger, question, "o1");
  expect(next.decisions?.[both.id]?.verdict).toBe("rejected");
  // A point not saying the choice is open stays as it was.
  expect(next.decisions?.[tip.id]).toBeUndefined();
  // Answering "not yet" retires nothing.
  expect(withWritingAnswer(ledger, question, "o3").decisions?.[both.id]?.verdict).toBe("open");
});
