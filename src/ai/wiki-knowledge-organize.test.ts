import { expect,it } from "vitest";
import { opposesSwitch,placeUnitsByKind,gatherAcrossStages,gatherTwins,explicitSwitches } from "./wiki-knowledge-organize";
import { statementsConflict,type WikiKnowledgeUnit } from "../shared/wiki-knowledge";

let next = 0;
const unit = (subject: string, statement: string, extra: { role?: "user" | "assistant"; index?: number; adoption?: WikiKnowledgeUnit["adoption"]["status"]; details?: string[]; pasted?: boolean } = {}): WikiKnowledgeUnit => {
  const index = extra.index ?? next++;
  return { id: `unit:${index}`, subject, statement, kind: "decision", details: extra.details ?? [], evidence: { evidenceId: `e:${index}`, conversationId: "c", messageId: `m${index}`, messageIndex: index, role: extra.role ?? "assistant", pasted: extra.pasted ?? false, quote: statement }, adoption: { status: extra.adoption ?? "proposal" }, delivery: "unknown" };
};

it("tells a conflict between two statements by clause: a negated clause against the same clause, or another number", () => {
  expect(statementsConflict("发送前确认，不自动发送。", "自动发送到对话框。")).toBe(true);
  expect(statementsConflict("全文索引每 30 秒同步一次。", "全文索引每 60 秒同步一次。")).toBe(true);
  // A prohibition on something the other does not state is no conflict.
  expect(statementsConflict("检索采用 IndexedDB + Orama，避免引入新的大型数据库。", "检索采用 IndexedDB、Search Index Manager 与 Orama 的分层架构。")).toBe(false);
});

it("reads a statement saying not to use what a decision switches to as the approach it left", () => {
  const decision = "决定停止优化纯规则生成的 Context Pack，改为接入 LLM 进行语义分析和内容整理。";
  expect(opposesSwitch(decision, "ChatAtlas 的上下文功能默认直接打包 Project Brief 和选中的 Wiki 章节，不重新调用 LLM。")).toBe(true);
  // Using it, or not using something else, is no opposite.
  expect(opposesSwitch(decision, "LLM 仅用于分析候选结果以兼顾速度与成本。")).toBe(false);
  expect(opposesSwitch(decision, "基础搜索不依赖 API Key。")).toBe(false);
  expect(opposesSwitch("改用 IndexedDB 保存索引。", "索引无需使用 IndexedDB，放在内存即可。")).toBe(true);
});

it("writes a sizes-and-colours rule from the technical chapter in the interface chapter, and an electrical check the other way", () => {
  const units = new Map([
    unit("AI 核心", "Executor 输出 candidateProject 和 changes。"), unit("AI 核心", "正文最小字号为14px，行高设为1.65。"),
    unit("首页", "首页以输入框为视觉中心，大量留白。"), unit("首页", "Validator 检查电压兼容、GPIO 重复和 I²C 地址冲突。"),
    unit("首页", "架构图与接线图彻底分开，接线模式展示 GPIO21->SDA 引脚。"),
    unit("电气校验", "检测 I²C 总线上的地址冲突。"),
  ].map(item => [item.id, item]));
  const ids = [...units.keys()];
  const organization = { version: 1, generatedAt: 0, status: "complete", merged: [], relations: [], report: {},
    subjects: [{ id: "core", name: "AI 核心", aliases: [], unitIds: ids.slice(0, 2) }, { id: "home", name: "首页", aliases: [], unitIds: ids.slice(2, 5) }, { id: "check", name: "电气校验", aliases: [], unitIds: [ids[5]] }],
    chapters: [{ id: "a", title: "界面设计与视觉规范", question: "?", group: "", subtopics: [{ title: "首页", subjectIds: ["home"] }] }, { id: "b", title: "技术架构与核心引擎", question: "?", group: "", subtopics: [{ title: "核心", subjectIds: ["core", "check"] }] }] } as unknown as Parameters<typeof placeUnitsByKind>[0];
  const report: Record<string, number> = {};
  const placed = placeUnitsByKind(organization, units, report);
  const home = (name: string) => placed.subjects.find(subject => subject.unitIds.includes(ids.find(id => units.get(id)!.statement.startsWith(name))!))?.id;
  expect(home("正文最小字号")).toBe("home");
  expect(home("Validator 检查电压")).toBe("check");
  // What the user is shown stays with the interface, however electrical.
  expect(home("架构图与接线图")).toBe("home");
  expect(report.units_placed_by_kind).toBe(2);
});

it("moves what the project is to the positioning chapter and page sizes from any chapter to the interface", () => {
  const units = new Map([
    unit("用户", "目标用户是大学生和创客。"), unit("首页", "首页以输入框为视觉中心。"),
    unit("路线", "项目定位为面向硬件初学者的自然语言设计工作台。"), unit("路线", "第一阶段先做 Mock AI。"),
    unit("文档", "Welcome 页面 max-width 为 760~800px，Solution Draft 页面为 880px。"), unit("文档", "README 先写产品定义。"),
  ].map(item => [item.id, item]));
  const ids = [...units.keys()];
  const organization = { version: 1, generatedAt: 0, status: "complete", merged: [], relations: [], report: {},
    subjects: [{ id: "users", name: "用户", aliases: [], unitIds: [ids[0]] }, { id: "home", name: "首页", aliases: [], unitIds: [ids[1]] }, { id: "road", name: "路线", aliases: [], unitIds: ids.slice(2, 4) }, { id: "docs", name: "文档", aliases: [], unitIds: ids.slice(4) }],
    chapters: [{ id: "p", title: "产品定位与用户价值", question: "?", group: "", subtopics: [{ title: "用户", subjectIds: ["users"] }] }, { id: "a", title: "界面设计与交互体验", question: "?", group: "", subtopics: [{ title: "首页", subjectIds: ["home"] }] },
      { id: "d", title: "开发规划与外部参考", question: "?", group: "", subtopics: [{ title: "路线", subjectIds: ["road"] }, { title: "文档", subjectIds: ["docs"] }] }] } as unknown as Parameters<typeof placeUnitsByKind>[0];
  const report: Record<string, number> = {};
  const placed = placeUnitsByKind(organization, units, report);
  const home = (name: string) => placed.subjects.find(subject => subject.unitIds.includes(ids.find(id => units.get(id)!.statement.startsWith(name))!))?.id;
  expect(home("项目定位为")).toBe("users");
  expect(home("Welcome 页面")).toBe("home");
  expect(home("第一阶段")).toBe("road");expect(home("README")).toBe("docs");
  expect(report.units_placed_by_kind).toBe(2);
});

it("gathers each stage's component count, and a limit of now beside the check it lacks, under one subject", () => {
  const units = new Map([
    unit("技术栈", "在 6 个元件的链路稳定前，严禁扩展元件库。"), unit("元件库", "第一版元件数据库仅收录约 20-30 种高频使用元件。"),
    unit("路线", "V1 版本支持 ESP32 及 50-100 个常用模块。"), unit("路线", "第一阶段只用 5 个测试元件。"),
    unit("AI", "当前画布仅为架构预览，Validator 不检查电压/GPIO 冲突/电源安全。"), unit("校验", "实现 validateProject 函数检查电压兼容、GPIO 重复与地址冲突。"),
    unit("安全", "API Key 默认仅保存在当前浏览器会话中，不保存到服务器。"),
  ].map(item => [item.id, item]));
  const ids = [...units.keys()];
  const organization = { version: 1, generatedAt: 0, status: "complete", merged: [], relations: [], report: {},
    subjects: [{ id: "stack", name: "技术栈", aliases: [], unitIds: [ids[0]] }, { id: "parts", name: "元件库", aliases: [], unitIds: [ids[1]] }, { id: "road", name: "路线", aliases: [], unitIds: ids.slice(2, 4) }, { id: "ai", name: "AI", aliases: [], unitIds: [ids[4]] }, { id: "check", name: "校验", aliases: [], unitIds: [ids[5]] }, { id: "safe", name: "安全", aliases: [], unitIds: [ids[6]] }],
    chapters: [{ id: "t", title: "技术架构", question: "?", group: "", subtopics: [{ title: "栈", subjectIds: ["stack", "parts", "ai", "check", "safe"] }] }, { id: "d", title: "开发规划", question: "?", group: "", subtopics: [{ title: "路线", subjectIds: ["road"] }] }] } as unknown as Parameters<typeof gatherAcrossStages>[0];
  const report: Record<string, number> = {};
  const gathered = gatherAcrossStages(organization, units, report);
  const home = (start: string) => gathered.subjects.find(subject => subject.unitIds.includes(ids.find(id => units.get(id)!.statement.startsWith(start))!))?.id;
  expect([home("在 6 个"), home("第一版元件"), home("V1 版本")]).toEqual(["road", "road", "road"]);
  expect(home("当前画布")).toBe("check");
  // A rule about now is no limit.
  expect(home("API Key")).toBe("safe");
  expect(report).toEqual({ stage_counts_gathered: 2, current_limits_gathered: 1 });
});

it("reads a statement doing what a decision says it is instead of as the approach it left", () => {
  const decision = "实施 BYOK 模式，由用户提供 API 密钥而非使用服务端环境变量。";
  expect(opposesSwitch(decision, "利用 Next.js API Routes 处理 LLM 请求，API Key 存储于服务器环境变量。")).toBe(true);
  // A statement refusing it too, or about something else, is no opposite.
  expect(opposesSwitch(decision, "API Key 严禁写入 localStorage。")).toBe(false);
  expect(opposesSwitch(decision, "首页以输入框为视觉中心。")).toBe(false);
});

it("gathers one rule said in two subjects where both read best, never into the positioning chapter", () => {
  const units = new Map([
    unit("视觉识别", "Vision Model 不是事实源，识别结果必须经 Catalog Match 和用户确认后才能写入 Inventory。"), unit("视觉识别", "识别结果展示最多 3 个候选项。"),
    unit("元件库", "Vision Model 不是事实源，识别结果必须经过 Catalog Match 和用户确认才能写入 Inventory。"), unit("元件库", "Catalog 描述元件事实，Inventory 描述用户拥有的元件。"), unit("元件库", "Inventory 与 Hardware IR 分开存储。"),
    unit("价值", "Orama 内存索引不自动永久保存，需负责序列化、持久化和崩溃恢复。"), unit("性能", "Orama 内存索引不会自动永久保存，项目需负责序列化、持久化和崩溃恢复。"),
  ].map(item => [item.id, item]));
  const ids = [...units.keys()];
  const organization = { version: 1, generatedAt: 0, status: "complete", merged: [], relations: [], report: {},
    subjects: [{ id: "vision", name: "视觉识别", aliases: [], unitIds: ids.slice(0, 2) }, { id: "parts", name: "元件库", aliases: [], unitIds: ids.slice(2, 5) }, { id: "value", name: "价值", aliases: [], unitIds: [ids[5]] }, { id: "speed", name: "性能", aliases: [], unitIds: [ids[6]] }],
    chapters: [{ id: "p", title: "产品定位与核心价值", question: "?", group: "", subtopics: [{ title: "价值", subjectIds: ["value"] }] }, { id: "t", title: "技术架构", question: "?", group: "", subtopics: [{ title: "识别", subjectIds: ["vision"] }, { title: "元件", subjectIds: ["parts"] }, { title: "性能", subjectIds: ["speed"] }] }] } as unknown as Parameters<typeof gatherTwins>[0];
  const report: Record<string, number> = {};
  const gathered = gatherTwins(organization, units, report);
  const home = (id: string) => gathered.subjects.find(subject => subject.unitIds.includes(id))?.id;
  // Its candidates and confirmation are told under 视觉识别: the twins meet there.
  expect([home(ids[0]), home(ids[2])]).toEqual(["vision", "vision"]);
  expect([home(ids[5]), home(ids[6])]).toEqual(["speed", "speed"]);
  expect(report.twins_gathered).toBe(2);
});

it("reads an approach a later choice says it is chosen instead of as replaced, and a contrast as nothing", () => {
  const units = new Map([
    { ...unit("后端", "初期利用 Next.js API Routes 处理 LLM 请求，API Key 仅存于服务器环境变量。"), evidence: { ...unit("后端", "").evidence, messageIndex: 19 } },
    { ...unit("密钥", "确定采用 BYOK 模式，由用户提供 API 密钥，而非仅使用服务端环境变量。"), evidence: { ...unit("密钥", "").evidence, messageIndex: 106 } },
    { ...unit("定位", "核心目标用户是长期使用多个 AI 的开发者，而非所有多 AI 用户。"), evidence: { ...unit("定位", "").evidence, messageIndex: 107 } },
    { ...unit("定位", "面向所有 AI 用户的对话管家。"), evidence: { ...unit("定位", "").evidence, messageIndex: 5 } },
  ].map(item => [item.id, item]));
  const ids = [...units.keys()];
  const organization = { version: 1, generatedAt: 0, status: "complete", merged: [], relations: [], report: {}, subjects: [{ id: "s", name: "架构", aliases: [], unitIds: ids }], chapters: [{ id: "c", title: "技术架构", question: "?", group: "", subtopics: [{ title: "架构", subjectIds: ["s"] }] }] } as unknown as Parameters<typeof explicitSwitches>[0];
  const report: Record<string, number> = {};
  expect(explicitSwitches(organization, units, report).relations).toEqual([{ older: ids[0], newer: ids[1], kind: "replaces", status: "resolved" }]);
  expect(report.switches_explicit).toBe(1);
});
