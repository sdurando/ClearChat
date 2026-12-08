import { expect,it } from "vitest";
import { projectSession } from "../test/project-fixture";
import { knowledgeFactText,projectKnowledgeIntroduction,projectKnowledgeSection,relatedProjectFacts,type ProjectKnowledgeFact } from "./project-knowledge-view";
import { sourceMessageSignature } from "./source-signature";
import { type WikiClaim } from "./wiki-claims";
import type { ConversationMessage } from "./types";
import { knowledgeBodyPresentation } from "./wiki-knowledge-prose";

function fixture(){
 const session=projectSession();session.projectState=undefined;
 const texts=["这是面向创客的硬件画布。","当前项目处于M2阶段。","当前项目进入M3阶段。","建议下一步进入M4阶段。"];
 const originals:ConversationMessage[]=texts.map((content,index)=>({id:`m${index}`,conversationId:"source",messageIndex:index,role:index===3?"assistant":"user",content,preview:"",contentHash:"",createdAt:0,updatedAt:0}));
 session.evidence=originals.map((message,index)=>({id:`e${index}`,conversationId:"source",messageId:message.id,title:"开发讨论",excerpt:message.content,sourceSignature:sourceMessageSignature(message.content)}));
 session.sourceRoles={source:Object.fromEntries(originals.map(message=>[message.id,message.role]))};session.sourceSignatures={source:Object.fromEntries(originals.map(message=>[message.id,sourceMessageSignature(message.content)]))};session.sourceMessageOrder={source:originals.map(message=>message.id)};
 session.sections=originals.map((message,index)=>({id:`s${index}`,title:index===0?"产品定位":"开发路径",body:message.content,kind:"finding",transition:"",evidenceIds:[`e${index}`],claims:[{text:message.content,quote:message.content,evidenceIds:[`e${index}`],overviewRole:index===0?"scope":"stage",subject:index===0?"产品定位":"项目阶段",scope:"V0.1",...(index===3?{workStatus:"planned" as const}:{})}]}));
 return {session,originals};
}

it("keeps unresolved versioned alternatives in rewrite navigation without asserting adoption or changing facts",()=>{
 const {session}=fixture(),page=session.sections[0];
 page.claims=[
  {text:"V1 计划仅导入 ChatGPT。",quote:"计划仅导入 ChatGPT。",evidenceIds:["e0"],verification:"uncertain",subject:"导入范围",scope:"V1",workStatus:"planned"},
  {text:"未来考虑导入多个平台。",quote:"考虑导入多个平台。",evidenceIds:["e0"],verification:"uncertain",subject:"导入范围",scope:"未来",workStatus:"proposed"},
 ];
 session.sections=[page];
 const before=structuredClone(session),context=relatedProjectFacts(session,page.id,"导入范围");
 expect(context.facts).toHaveLength(2);
 expect(context.facts.map(fact=>fact.scope)).toEqual(["V1","未来"]);
 expect(context.facts.every(fact=>fact.status==="uncertain"&&fact.adoption!=="accepted"&&fact.implementation!=="reported")).toBe(true);
 expect(context.coverage).toEqual({included:2,omitted:0});expect(session).toEqual(before);
});
it("qualifies unsupported completion, removes subjective maturity scores, and preserves actual code, quotes and metrics",()=>{
 const body="系统建立了E2E BenchKit测试套件。\n\n最终评估UI成熟度达9/10分，建议锁定主框架。\n\n回归测试结果为9/10。\n\n```ts\nconst completed = true;\n```\n\n> 用户原文：我已经完成测试。";
 const result=knowledgeBodyPresentation(body);expect(result).toContain("（未核实）");expect(result).not.toContain("成熟度达9/10");expect(result).toContain("建议锁定主框架");expect(result).toContain("测试结果为9/10");expect(result).toContain("const completed = true;");expect(result).toContain("> 用户原文：我已经完成测试。");expect(knowledgeBodyPresentation(result)).toBe(result);
 const {session}=fixture();const personal={...session.sections[0],body,userEdited:true};expect(projectKnowledgeSection(personal,session)).toBe(personal);
});
it("does not let a clipped supported clause or a future instruction certify adjacent completion",()=>{
 const claim:WikiClaim={text:"目录存在",quote:"目录存在",evidenceIds:["e1"]};
 const result=knowledgeBodyPresentation("目录存在，系统已经完成全部测试，必须继续开发。",[claim],true,()=>({reported:true}));
 expect(result).toContain("（未核实）");
});

it("keeps attributed UI advice in the Wiki while projecting a concise qualified purpose, preserving personal overviews",()=>{
 const {session}=fixture(),purpose="这是面向创客的工具，帮助维护长期项目。首版只使用用户确认的来源。";
 const body=purpose+"助手建议新增独立的 Memory 页面。";
 session.sections=[{...session.sections[0],body,claims:[{text:body,quote:body,evidenceIds:["e0"],overviewRole:"purpose",verification:"uncertain"}]}];
 const before=structuredClone(session);
 expect(projectKnowledgeIntroduction(session)).toBe(purpose);expect(session).toEqual(before);
 session.sections[0].claims!.push({...session.sections[0].claims![0],text:purpose+"助手建议使用现有导出按钮。"});expect(projectKnowledgeIntroduction(session)).toBe(purpose);
 session.projectMaintenance={...session.projectMaintenance,overview:body};expect(projectKnowledgeIntroduction(session)).toBe(body);
});

it("does not let prose claim a user confirmation that the sources read as an AI proposal",async()=>{
 const {groundWikiClaims}=await import("./wiki-claims");
 const session=projectSession();session.projectState=undefined;
 const proposal="我建议采用 Orama 作为搜索引擎。",rule="只有用户确认后才保存搜索记录。";
 const originals:ConversationMessage[]=[{id:"m0",conversationId:"source",messageIndex:0,role:"assistant",content:proposal,preview:"",contentHash:"",createdAt:0,updatedAt:0},{id:"m1",conversationId:"source",messageIndex:1,role:"assistant",content:rule,preview:"",contentHash:"",createdAt:0,updatedAt:0}];
 session.evidence=originals.map((message,index)=>({id:`e${index}`,conversationId:"source",messageId:message.id,title:"搜索",excerpt:message.content,sourceSignature:sourceMessageSignature(message.content)}));
 session.sourceRoles={source:{m0:"assistant",m1:"assistant"}};session.sourceSignatures={source:Object.fromEntries(originals.map(message=>[message.id,sourceMessageSignature(message.content)]))};session.sourceMessageOrder={source:["m0","m1"]};
 const claimed="用户已确认采用 Orama 作为搜索引擎。";
 session.sections=groundWikiClaims([{id:"s0",title:"搜索",body:`${claimed}\n\n${rule}`,kind:"finding",transition:"",evidenceIds:["e0","e1"],claims:[{text:claimed,quote:proposal,evidenceIds:["e0"],workStatus:"proposed"},{text:rule,quote:rule,evidenceIds:["e1"]}]}],session.evidence,originals,true);
 expect(session.sections[0].claims?.[0].sourceReading?.status).toBe("proposal");
 const body=projectKnowledgeSection(session.sections[0],session).body;
 expect(body).not.toContain("用户已确认");
 expect(body).toContain("讨论建议（未发现用户确认）：采用 Orama 作为搜索引擎。");
 // A described rule mentioning confirmation is not a claimed decision.
 expect(body).toContain(rule); expect(body).not.toContain(`：${rule}`);
});

it("labels a project's chosen approach and proposal, and leaves a learning record's points as they are",()=>{
 const fact=(adoption:string,status:string,text:string)=>({claim:{text,quote:text,evidenceIds:[]},adoption,status,implementation:"unknown"}) as unknown as ProjectKnowledgeFact;
 expect(knowledgeFactText(fact("accepted","confirmed","能独立完成新建分支并创建 Pull Request。"))).toBe("已选择的方案：能独立完成新建分支并创建 Pull Request。");
 expect(knowledgeFactText(fact("accepted","confirmed","能独立完成新建分支并创建 Pull Request。"),true,undefined,true)).toBe("能独立完成新建分支并创建 Pull Request。");
 expect(knowledgeFactText(fact("unknown","proposal","Git 是本地版本控制工具。"),true,undefined,true)).toBe("Git 是本地版本控制工具。");
});
