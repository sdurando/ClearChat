import { expect,it } from "vitest";
import { projectSession } from "../test/project-fixture";
import { projectKnowledgeView } from "./project-knowledge-view";
import { knowledgeBodyPresentation } from "./wiki-knowledge-prose";

it("cleans the observed rating variants and qualifies table states without changing source quotes, code or real test counts",()=>{
 const input="当前版本成熟度评估达9/10，主要提升在于界面。\n\n目前视觉优化已基本完成，评分约为9/10。\n\nMilestone 2 的完成标志着底层架构稳定。\n\n| 模块 | 完成度估计 | 状态 |\n|---|---|---|\n| Canvas | ~90% | 冻结 |\n| Validator | N/A | 开发中 |\n\n回归测试结果为9/10，共177项测试。\n\n> 助手评价：成熟度9/10。\n\n```ts\nconst completed = true;\n```";
 const output=knowledgeBodyPresentation(input);expect(output).not.toContain("评分约为9/10");expect(output).not.toContain("成熟度评估达9/10");expect(output).not.toContain("~90%");expect(output).toContain("曾建议冻结");expect(output).toContain("（未核实）");expect(output).toContain("回归测试结果为9/10，共177项测试。");expect(output).toContain("> 助手评价：成熟度9/10。");expect(output).toContain("const completed = true;");expect(knowledgeBodyPresentation(output)).toBe(output);
});

it("does not retain a generated resolved status after its settlement basis changes",()=>{
 const session=projectSession();session.projectState!.questions=[{id:"decision",text:"首版是否接入视觉识别？",reason:"",status:"superseded",quote:"首版是否接入视觉识别？",evidenceIds:["e1"],sourceBasisSignature:"old-source",matter:{state:"settled",subject:"首版视觉识别",settlement:{text:"先不接入",quote:"我决定先不接入",evidenceIds:["e1"]}}}];
 expect(projectKnowledgeView(session).questions.map(question=>question.text)).toContain("首版是否接入视觉识别？");
});
