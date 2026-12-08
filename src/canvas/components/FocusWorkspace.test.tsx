import "fake-indexeddb/auto";
import { cleanup,fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { PreferencesProvider } from "../preferences";
import { FocusWorkspace } from "./FocusWorkspace";
import { getDatabase } from "../../storage/db";
import { sourceMessageSignature } from "../../shared/source-signature";
import { wikiCoverageItems } from "../../shared/wiki-coverage-notices";
import type { FocusSession } from "../../shared/focus-session";
import type { Conversation } from "../../shared/types";
import * as focusStorage from "../../storage/focus-sessions";
import type { WikiKnowledgeUnit } from "../../shared/wiki-knowledge";
import { projectSession } from "../../test/project-fixture";
import { contextKnowledge } from "../../test/context-fixture";
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const conversation: Conversation = { id: "c", title: "Control discussion", platform: "chatgpt", url: "", messageCount: 2, importState: "complete", hydrationState: "hydrated", updatedAt: 1 };
const session: FocusSession = { id: "s", goal: "Review poles", mode: "answer", title: "Stability review", sourceConversationIds: ["c"], evidence: [{ id: "e1", conversationId: "c", messageId: "m1", title: "Control discussion", excerpt: "Why poles?" }], sections: [{ id: "one", title: "Understanding poles", body: "Read the original explanation.", kind: "review", transition: "", evidenceIds: ["e1"] }], activeSectionId: "one", completedSectionIds: [], notes: "Keep my edits", createdAt: 1, updatedAt: 1 };
beforeEach(async () => { vi.clearAllMocks(); localStorage.setItem("atlas-locale", "en"); localStorage.removeItem("atlas-wiki-categories:s"); const db = await getDatabase(); await db.clear("canvases"); await db.clear("projectQueryThreads"); await db.clear("focusGenerationTasks"); await db.clear("focusSessions"); await db.clear("conversations"); await db.clear("aiSettings"); await db.put("aiSettings", { id: "ai-settings", mode: "byok", provider: "openai", baseUrl: "https://api.example/v1", apiKey: "fixture", model: "fixture", updatedAt: 1 }); await db.clear("messages"); await db.put("messages", { id: "m1", conversationId: "c", messageIndex: 0, role: "user", content: "Why poles?", preview: "Why poles?", contentHash: "hash", createdAt: 1, updatedAt: 1 }); });

it("offers a sidebar version that arrives while an older workbench version remains open", async () => {
  const initial = { ...projectSession(), canvasId: "sidecar-project", createdAt: 10, updatedAt: 10 };
  const saved = { ...initial, id: "sidecar-saved", previousSessionId: initial.id, createdAt: 20, updatedAt: 20,
    continuationUpdate: { at: 20, conversationId: "c", sectionIds: [initial.sections[0].id] } };
  const onOpenSession = vi.fn();
  const view = (availableSessions: FocusSession[]) => <PreferencesProvider><FocusWorkspace initialSession={initial} availableSessions={availableSessions}
    conversations={[]} canvases={[]} onOpenSession={onOpenSession} onClose={vi.fn()}
    onSaved={vi.fn()}/></PreferencesProvider>;
  const { rerender } = render(view([initial]));
  expect(screen.queryByRole("button", { name: "Open latest version" })).not.toBeInTheDocument();
  rerender(view([saved, initial]));
  expect(screen.getByText("The sidebar saved a new version")).toBeVisible();
  expect(onOpenSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open latest version" }));
  await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(saved.id, undefined, false));
});

it("opens the previous-version comparison from More and lets the reader switch changed chapters", () => {
  const base = projectSession();
  const shared = "First shared passage.\n\nSecond shared passage.\n\nThird shared passage.";
  const unchanged = { ...base.sections[0], id: "unchanged", title: "Stable chapter", body: "Same note." };
  const previous = { ...base, id: "comparison-prev", sections: [{ ...base.sections[0], body: `${shared}\n\nOld approach.` }, unchanged, { ...base.sections[0], id: "old", title: "Retired chapter", body: "Old note only." }] };
  const current = { ...base, id: "comparison-current", previousSessionId: previous.id,
    sections: [{ ...base.sections[0], body: `${shared}\n\n**Updated** approach.` }, unchanged] };
  render(<PreferencesProvider><FocusWorkspace initialSession={current} projectSessions={[previous, current]} conversations={[]} canvases={[]}
    onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
  fireEvent.click(screen.getByText("More", { exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Compare with previous version" }));
  const dialog = screen.getByRole("dialog", { name: "Compare with previous version" });
  expect(within(dialog).getByText("Updated").closest("[data-kind=added]")).not.toBeNull();
  expect(within(dialog).getByText("2 changed · 1 unchanged")).toBeInTheDocument();
  const toggle = within(dialog).getByRole("button", { name: "Show 3 unchanged passages" });
  const sharedBody = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(sharedBody).not.toBeVisible();
  fireEvent.click(toggle);
  expect(toggle).toHaveAccessibleName("Hide unchanged passages");
  expect(sharedBody).toBeVisible();
  expect(Array.from(sharedBody.children, row => Array.from(row.children, cell => cell.textContent))).toEqual(
    shared.split("\n\n").map(line => [line, line]),
  );
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(sharedBody).not.toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Retired chapter Removed" }));
  expect(within(dialog).getByText("Old note only.").closest("[data-kind=removed]")).not.toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close comparison" }));
  expect(dialog).not.toBeInTheDocument();
});

it("collapses the Wiki directory with the Reader control and restores its selected tab", () => {
  const key = "atlas-project-navigation-layout";
  localStorage.setItem(key, JSON.stringify({ side: "right", width: 280, collapsed: false }));
  try {
    render(<PreferencesProvider><FocusWorkspace initialSession={projectSession()} conversations={[]} canvases={[]}
      onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    const nav = screen.getByRole("navigation", { name: "Conversation chapters" });
    fireEvent.click(within(nav).getByRole("tab", { name: /Sources/ }));
    fireEvent.click(within(nav).getByRole("button", { name: "Collapse sidebar" }));
    expect(nav).toHaveAttribute("hidden");
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ width: 280, collapsed: true });
    fireEvent.click(screen.getByText("More", { exact: true }));
    expect(screen.queryByRole("button", { name: /Move project sidebar/ })).not.toBeInTheDocument();
    const open = within(document.querySelector(".project-navigation-rail") as HTMLElement).getByRole("button", { name: "Expand sidebar" });
    expect(open).toHaveAttribute("aria-controls", nav.id);
    fireEvent.click(open);
    expect(nav).not.toHaveAttribute("hidden");
    expect(within(nav).getByRole("tab", { name: /Sources/, selected: true })).toBeVisible();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ width: 280, collapsed: false });
  } finally { localStorage.removeItem(key); }
});

it("reviews unlabelled and default AI points individually, decrementing the count before leaving the chapter",async()=>{
 const db=await getDatabase();
 const texts=["全文检索保留各候选消息的位置。","混合检索支持使用模糊描述定位原始对话。"];
 const original=(await db.get("messages","m1"))!;
 await db.put("messages",{...original,content:texts.join("\n\n")});
 await db.put("conversations",conversation);
 const page={...session.sections[0],title:"Search sources",body:texts.join("\n\n"),claims:texts.map((text,index)=>({
  text,quote:text,evidenceIds:["e1"],...(index?{holder:"ai" as const,holderMark:true}:{})
 }))};
 const project:FocusSession={...session,mode:"work",status:"ready",sections:[page],evidence:[{...session.evidence[0],excerpt:"索引设置。"}]};
 await db.put("focusSessions",project);
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 fireEvent.click(await screen.findByRole("button",{name:"Check evidence · 2 to confirm"}));
 expect(await screen.findByText("Review 1 of 2")).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Source is fine"}));
 expect(screen.getByText("Review 2 of 2")).toBeVisible();
 expect(screen.getByRole("button",{name:"Check evidence · 1 to confirm"})).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Change"}));
 fireEvent.click(screen.getByRole("button",{name:"Decided"}));
 expect(screen.getAllByText("Chapter reviewed").length).toBeGreaterThan(0);
 expect(screen.queryByRole("button",{name:"Check evidence · 1 to confirm"})).toBeNull();
 await waitFor(async()=>{
  const saved=await db.get("focusSessions",project.id);
  expect(saved?.sections[0].claims?.map(claim=>[claim.checked,claim.holder])).toEqual([[true,undefined],[true,"decided"]]);
 });
});

it("opens pending evidence from the orange workbench control in the original source panel", async () => {
  const db = await getDatabase();
  const chat = { ...conversation, id: "gemini:review", platform: "gemini" };
  const original = "Gemini only proposed this scope.";
  const source = { ...(await db.get("messages", "m1"))!, id: "gemini:review-message", conversationId: chat.id,
    role: "assistant" as const, content: `###### Gemini said\n\n${original}` };
  await db.put("conversations", chat);
  await db.put("messages", source);
  const unit: WikiKnowledgeUnit = {
    id: "reference-gap", subject: "StudyDash", facet: "Scope", statement: "StudyDash implemented the full data scope.",
    kind: "fact", details: [], delivery: "unknown", adoption: { status: "unknown" }, about: { name: "StudyDash", role: "reference" },
    evidence: { evidenceId: "gap-ref", conversationId: chat.id, messageId: source.id, messageIndex: 0, role: "assistant",
      pasted: false, quote: "Previously retained excerpt.", sourceSignature: sourceMessageSignature(source.content) },
  };
  const second = { ...unit, id: "another-gap", statement: "StudyDash supports every export format." };
  const project: FocusSession = { ...session, id: "evidence-review-workbench", title: "Sources", mode: "work", status: "ready",
    sourceConversationIds: [chat.id], wikiKnowledge: { version: 1, status: "partial", generatedAt: 1, materials: 1,
      draft: { version: 1, generatedAt: 1, status: "complete", report: {}, chapters: [] },
      batches: [{ status: "ok", sourceIds: ["gap-ref"], rejected: {}, units: [unit, second],
        fidelityResults: Object.fromEntries([unit, second].map(item => [item.id, { version: 11, signature: "checked", blocked: true, reasons: ["strength"] }])) }] } };
  const workspace = (initialSession: FocusSession) => <PreferencesProvider><FocusWorkspace initialSession={initialSession}
    conversations={[chat]} canvases={[]} onClose={vi.fn()}
    onSaved={vi.fn()}/></PreferencesProvider>;
  await db.put("focusSessions", project);
  render(workspace(project));
  const trigger = await screen.findByRole("button", { name: "Check evidence · 2 to confirm" });
  expect(trigger).toHaveClass("has-attention");
  expect(trigger).toHaveTextContent("2 to review");
  fireEvent.click(trigger);
  const region = screen.getByLabelText("Original evidence");
  expect(region).toHaveClass("workspace-source-panel");
  const queue = within(region);
  expect(queue.getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
  expect(await queue.findByText(original)).toBeVisible();
  expect(queue.getByText("Previously retained excerpt.")).toBeVisible();
  expect(queue.queryByText("Gemini said")).not.toBeInTheDocument();
  fireEvent.click(queue.getByRole("button", { name: "Context" }));
  expect(queue.getByRole("button", { name: "Context" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(queue.getByRole("button", { name: "Next claim" }));
  expect(queue.getByText(second.statement)).toBeVisible();
  fireEvent.click(queue.getByRole("button", { name: "Open the conversation in the reader" }));
  fireEvent.click(await screen.findByRole("button", { name: "Back to reading" }));
  const reopened = within(await screen.findByLabelText("Original evidence"));
  expect(reopened.getByText(second.statement)).toBeVisible();
  fireEvent.click(reopened.getByRole("button", { name: "Previous claim" }));
  expect(reopened.getByText(unit.statement)).toBeVisible();
  fireEvent.click(reopened.getByRole("button", { name: "Keep omitted" }));
  expect(await reopened.findByRole("button", { name: "Reopen review" })).toBeEnabled();
  expect(trigger).toHaveAccessibleName("Check evidence · 1 to confirm");
  const saved = (await db.get("focusSessions", project.id))?.wikiKnowledge;
  expect(wikiCoverageItems(saved)[0].omitted).toBe(true);
  expect(saved?.decisions).toBeUndefined();
  fireEvent.click(reopened.getByRole("button", { name: "Reopen review" }));
  expect(await reopened.findByRole("button", { name: "Keep omitted" })).toBeEnabled();
  expect(wikiCoverageItems((await db.get("focusSessions", project.id))?.wikiKnowledge)[0].omitted).toBe(false);
  fireEvent.keyDown(reopened.getByRole("button", { name: "Close original evidence" }), { key: "Escape" });
  expect(screen.queryByLabelText("Original evidence")).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("reviews a question inline and uses the sidebar only for its source", async () => {
  const db = await getDatabase();
  const choice = "Enable Markdown export.";
  const unit: WikiKnowledgeUnit = { id:"markdown", subject:"Export", statement:choice, kind:"plan", details:[],
    adoption:{status:"proposal"}, delivery:"planned",
    evidence:{evidenceId:"option-source",conversationId:"c",messageId:"export-source",messageIndex:1,role:"assistant",pasted:false,quote:choice} };
  const section={...session.sections[0],title:"Export chapter",body:choice,evidenceIds:[unit.evidence.evidenceId]};
  const chapter={id:section.id,title:section.title,question:"What can be exported?",group:"",subtopics:[{title:"Export",subjectIds:["s-export"]}]};
  const ask="Should the first release enable Markdown export?";
  const project:FocusSession={...session,mode:"work",status:"ready",sections:[section],evidence:[{
    id:unit.evidence.evidenceId,conversationId:"c",messageId:unit.evidence.messageId,title:conversation.title,excerpt:choice,
  }],wikiKnowledge:{version:1,status:"complete",generatedAt:1,materials:1,documentType:"project",
    batches:[{sourceIds:[unit.evidence.evidenceId],units:[unit],rejected:{},status:"ok"}],
    organization:{version:1,generatedAt:1,status:"complete",chapters:[chapter],subjects:[{id:"s-export",name:"Export",aliases:[],unitIds:[unit.id]}],merged:[],relations:[],report:{}},
    draft:{version:1,generatedAt:1,status:"complete",report:{},chapters:[{...chapter,body:choice,problems:[],paragraphs:[{text:choice,subtopic:"Export",unitIds:[unit.id]}]}]},
    writingQuestions:[{id:"export",about:"Markdown export",ask,unitIds:[unit.id],organization:1,options:[
      {id:"enable",label:choice,actions:[{do:"confirm",units:[unit.id]}]},
      {id:"defer",label:"Not yet decided",actions:[{do:"open",units:[unit.id]}]},
    ]}],
  }};
  await db.put("conversations",conversation);
  await db.put("messages",{id:unit.evidence.messageId,conversationId:"c",messageIndex:1,role:"assistant",content:choice,preview:choice,contentHash:"export",createdAt:2,updatedAt:2});
  await db.put("focusSessions",project);
  vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,1280,840));
  render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
  fireEvent.click(screen.getByRole("button",{name:"Document overview"}));
  fireEvent.click((await screen.findByText(ask)).closest("summary")!);
  const overview=within(screen.getByRole("region",{name:"Open questions"}));
  expect(overview.getByRole("radio",{name:choice})).toBeVisible();
  expect(screen.queryByRole("complementary",{name:"Original evidence"})).toBeNull();
  fireEvent.click(overview.getByRole("button",{name:"Source 1"}));
  const pane=screen.getByRole("complementary",{name:"Original evidence"});
  expect(within(pane).queryByRole("radio")).toBeNull();
  expect(screen.getByRole("button",{name:"Document overview"})).toHaveAttribute("aria-current","page");
  fireEvent.click(overview.getByRole("radio",{name:choice}));
  fireEvent.click(overview.getByRole("button",{name:"Confirm choice"}));
  await waitFor(async()=>expect((await db.get("focusSessions",project.id))?.wikiKnowledge?.decisions?.[unit.id]?.verdict).toBe("confirmed"));
  fireEvent.click(await overview.findByRole("button",{name:"Undo"}));
  await waitFor(async()=>expect((await db.get("focusSessions",project.id))?.wikiKnowledge?.decisions?.[unit.id]).toBeUndefined());
});
it.each(["ready"] as const)("switches versions of an unsaved result without attaching or accepting a project (%s)",async status=>{
 const old:FocusSession={...session,mode:"work",id:"unsaved-old",createdAt:1,status:"ready"};
 const current:FocusSession={...old,id:"unsaved-new",createdAt:2,status,rootSessionId:old.id,previousSessionId:old.id};
 const unrelated:FocusSession={...old,id:"unrelated",goal:"Different intent"},open=vi.fn(),attach=vi.spyOn(focusStorage,"attachFocusSession");
 render(<PreferencesProvider><FocusWorkspace initialSession={current} availableSessions={[old,unrelated]} onOpenSession={open} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 fireEvent.click(screen.getByRole("button",{name:"Result versions"}));
 const options=screen.getByRole("group",{name:"Choose or delete a version"});
 expect(within(options).getAllByRole("button")).toHaveLength(2);
 fireEvent.click(within(options).getAllByRole("button")[1]);await waitFor(()=>expect(open).toHaveBeenCalledWith(old.id));
 expect(attach).not.toHaveBeenCalled();expect(await(await getDatabase()).getAll("canvases")).toHaveLength(0);expect(current.status).toBe(status);
});






it("saves the whole-project name and keeps manual renaming aligned with exported session metadata",async()=>{
 const project={...session,mode:"work" as const,status:"ready" as const,title:"Knowledge workspace",wikiSuggestedTitle:"Suggested name"},onSaved=vi.fn();
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={onSaved}/></PreferencesProvider>);
 fireEvent.click(screen.getByRole("button",{name:"Save project"}));
 await waitFor(()=>expect(onSaved).toHaveBeenCalled());
 const saved=onSaved.mock.calls.at(-1)![0] as FocusSession,db=await getDatabase();
 expect(await db.get("canvases",saved.canvasId!)).toMatchObject({name:project.title,title:project.title});
 fireEvent.click(screen.getByText("More",{exact:true}));fireEvent.click(screen.getByRole("button",{name:"Rename project"}));
 expect(screen.queryByRole("button",{name:/Use the project name/})).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:"Use suggested name"}));
 expect(screen.getByRole("textbox",{name:"Project title"})).toHaveValue("Suggested name");
 expect(await db.get("canvases",saved.canvasId!)).toMatchObject({title:project.title});
 fireEvent.change(screen.getByRole("textbox",{name:"Project title"}),{target:{value:"My project name"}});fireEvent.click(screen.getByRole("button",{name:"Save"}));
 await waitFor(async()=>expect((await db.get("focusSessions",project.id))?.title).toBe("My project name"));
 expect((await db.get("focusSessions",project.id))?.wikiSuggestedTitle).toBeUndefined();
 expect(await db.get("canvases",saved.canvasId!)).toMatchObject({name:"My project name",title:"My project name"});
 expect(await within(screen.getByRole("navigation",{name:"Conversation chapters"})).findByRole("heading",{name:"My project name"})).toBeVisible();

});

it("keeps Rename project available before attaching a Wiki",async()=>{
 const project={...session,mode:"work" as const,status:"ready" as const};
 const onSaved=vi.fn();
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={onSaved}/></PreferencesProvider>);
 fireEvent.click(screen.getByRole("button",{name:"More"}));
 fireEvent.click(screen.getByRole("button",{name:"Rename project"}));
 expect(screen.getByRole("textbox",{name:"Project title"})).toHaveValue(project.title);
 fireEvent.change(screen.getByRole("textbox",{name:"Project title"}),{target:{value:"Renamed draft"}});
 fireEvent.click(screen.getByRole("button",{name:"Save"}));
 await waitFor(()=>expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({title:"Renamed draft"})));
 expect(screen.getByRole("button",{name:"Save project"})).toBeVisible();
});

it("shows the current project name when opening an older Wiki version",()=>{
 const canvas={id:"project",name:"New project name",title:"New project name",type:"topic" as const,createdAt:1,updatedAt:2};
 const older={...session,mode:"work" as const,status:"ready" as const,canvasId:canvas.id};
 render(<PreferencesProvider><FocusWorkspace initialSession={older} conversations={[conversation]} canvases={[canvas]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 expect(within(screen.getByRole("navigation",{name:"Conversation chapters"})).getByRole("heading",{name:canvas.title})).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"More"}));
 fireEvent.click(screen.getByRole("button",{name:"Rename project"}));
 expect(screen.getByRole("textbox",{name:"Project title"})).toHaveValue(canvas.title);
});

it("opens selected project file export directly from the toolbar without running a model",async()=>{
 const project={...session,mode:"work" as const,status:"ready" as const};
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 expect(screen.getByRole("button",{name:"Save project"})).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Export"}));
 const dialog=await screen.findByRole("dialog",{name:"Export project files"},{timeout:5000});expect(within(dialog).getByRole("checkbox",{name:"Project Wiki"})).toBeChecked();fireEvent.click(within(dialog).getByRole("button",{name:"Choose Wiki chapters"}));expect(within(dialog).getByRole("checkbox",{name:"Understanding poles"})).toBeChecked();expect(within(dialog).queryByRole("checkbox",{name:"Project matters"})).toBeNull();expect(within(dialog).getByRole("combobox",{name:"File format"})).toHaveValue("md");
});

describe("goal reading workflow", () => {
  it("does not expose the removed manual merge workflow or incomplete-directory notice",async()=>{
    const draft:FocusSession={...session,mode:"work",status:"ready",wikiDirectoryReview:{status:"pending",reason:"analysis"},sections:[session.sections[0],{...session.sections[0],id:"two",title:"Second chapter"},{...session.sections[0],id:"three",title:"Third chapter"}]};
    const before=structuredClone(draft);
    render(<PreferencesProvider><FocusWorkspace initialSession={draft} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
    expect(screen.getByRole("heading",{name:draft.title,level:1})).toBeVisible();
    expect(screen.queryByRole("button",{name:/Merge overlapping chapters|合并重复章节/})).toBeNull();
    expect(screen.queryByText(/Directory review is incomplete|目录去重尚未全部完成/)).toBeNull();
    expect(screen.getByRole("button",{name:"Import Markdown"})).toBeEnabled();
    expect(draft).toEqual(before);
  });
  it("keeps the document workspace free of independent project analyses, even with legacy state",async()=>{
 const project={...projectSession(),id:"s",sourceConversationIds:["c"],evidence:session.evidence,sections:session.sections};
 const before=structuredClone(project);
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 const navigation=screen.getByRole("navigation",{name:"Conversation chapters"});
 expect(within(navigation).getByRole("button",{name:"Document overview"})).toBeVisible();
 for(const name of ["Project conversation","Project items","Project evolution"])expect(within(navigation).queryByRole("button",{name})).toBeNull();
 expect(screen.queryByRole("textbox",{name:"Project question"})).toBeNull();expect(screen.queryByLabelText("More project features")).toBeNull();
 fireEvent.click(within(navigation).getByRole("button",{name:/Understanding poles/}));
 fireEvent.click(within(navigation).getByRole("button",{name:"Document overview"}));
 fireEvent.click(screen.getByRole("button",{name:"Export"}));await screen.findByRole("dialog",{name:"Export project files"});
 expect(project).toEqual(before);
});
  it("does not reopen a cached matters analysis when opening a saved document",async()=>{
 const project={...projectSession(),id:"s",sourceConversationIds:["c"],evidence:session.evidence,sections:session.sections};
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 expect(screen.getByRole("article",{name:"Document overview"})).toBeVisible();
 expect(screen.queryByRole("button",{name:"Use new plan"})).toBeNull();expect(screen.queryByRole("button",{name:"Organize project matters"})).toBeNull();
});
  it("opens the existing project exporter from the primary toolbar without context entry points or AI calls", async () => {
    const knowledge=contextKnowledge(),db=await getDatabase();
    await db.put("focusSessions",knowledge.session);
    render(<PreferencesProvider><FocusWorkspace initialSession={knowledge.session} conversations={knowledge.conversations} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
    expect(screen.queryByRole("button",{name:"Use project context"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Export"}));
    const dialog=await screen.findByRole("dialog",{name:"Export project files"});
    expect(within(dialog).getByRole("checkbox",{name:"Project Wiki"})).toBeChecked();
    expect(within(dialog).getByRole("button",{name:"Choose Wiki chapters"})).toHaveAttribute("aria-expanded","false");
    expect(within(dialog).getByRole("combobox",{name:"File format"})).toHaveValue("md");
    expect(within(dialog).queryByRole("textbox",{name:"Current task"})).toBeNull();
    fireEvent.click(within(dialog).getByRole("button",{name:"Close export"}));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await db.get("focusSessions",knowledge.session.id)).toEqual(knowledge.session);
  });
  it("opens the existing exporter for an empty project without inventing Wiki chapters",async()=>{
    const empty:FocusSession={...session,mode:"work",sections:[],evidence:[],sourceConversationIds:[],notes:""};
    render(<PreferencesProvider><FocusWorkspace initialSession={empty} conversations={[]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
    fireEvent.click(screen.getByRole("button",{name:"Export"}));
    const dialog=await screen.findByRole("dialog",{name:"Export project files"});
    expect(within(dialog).getByRole("checkbox",{name:"Project Wiki"})).toBeChecked();
    expect(within(dialog).queryByRole("button",{name:"Choose Wiki chapters"})).toBeNull();
    expect(within(dialog).queryByRole("checkbox",{name:"Reference examples"})).toBeNull();

  });
  it("uses the shared document layout for review, with section navigation, source evidence and review progress", () => {
    const reading: FocusSession = { ...session, mode:"review" as const, sections: [{ ...session.sections[0], body: "## Original difficulty\n\nSource problem.\n\n## Conditions\n\nOnly when applicable.\n\n## Worked example\n\nStep by step." }] };
    render(<PreferencesProvider><FocusWorkspace initialSession={reading} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    const article = screen.getByRole("article", { name: "Review document" });
    expect(article).toHaveClass("wiki-document");
    expect(article.querySelector(".wiki-document-heading")).toHaveTextContent("Understanding poles");
    expect(within(article).queryByText("On this page")).toBeNull();
    expect(screen.getByRole("navigation",{name:"Chapter navigation"})).toBeVisible();
    expect(within(article).getByText("Original discussions")).toBeVisible();
    fireEvent.click(within(article).getByText("Original discussions"));
    expect(within(article).getByRole("button", { name: /Control discussion Why poles\? Read original/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark understood" })).toBeVisible();
    expect(document.querySelector(".reader-section-heading")).toBeNull();

  });
  it("omits the retired personal-notes block while preserving its data when editing the document description",async()=>{
 const project={...session,mode:"work" as const,detachedNotes:[{title:"Saved answer",text:"My retained answer",sources:[]}]};
 render(<PreferencesProvider><FocusWorkspace initialSession={project} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 expect(screen.queryByText("Saved personal notes")).toBeNull();expect(screen.queryByText("My retained answer")).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:/Add description|Edit description/}));fireEvent.change(screen.getByLabelText("Project description"),{target:{value:"My personal document description"}});fireEvent.click(screen.getByRole("button",{name:"Save"}));
 await waitFor(async()=>expect((await(await getDatabase()).get("focusSessions","s"))?.projectMaintenance?.overview).toBe("My personal document description"));
 const saved=await(await getDatabase()).get("focusSessions","s");expect(saved?.notes).toBe(project.notes);expect(saved?.detachedNotes).toEqual(project.detachedNotes);
});
  it("continues through the saved chapter order without marking understanding or requesting AI", async () => {
    const reading: FocusSession = { ...session, activeSectionId: "two", sections: [
      { ...session.sections[0], id: "two", title: "Personal first step" },
      session.sections[0],
      { ...session.sections[0], id: "three", title: "Last step" },
    ] };
    render(<PreferencesProvider><FocusWorkspace initialSession={reading} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    const navigation = within(screen.getByRole("navigation", { name: "Conversation chapters" }));
    expect(screen.queryByRole("navigation", { name: "Chapter navigation" })).not.toBeInTheDocument();
    fireEvent.click(navigation.getByRole("button", { name: "2 Understanding poles" }));
    expect(screen.getByRole("heading", { name: "Understanding poles", level: 1 })).toBeVisible();
    fireEvent.click(navigation.getByRole("button", { name: "3 Last step" }));
    expect(screen.getByRole("heading", { name: "Last step", level: 1 })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Next chapter|Previous chapter/ })).not.toBeInTheDocument();
    fireEvent.click(navigation.getByRole("button", { name: "2 Understanding poles" }));
    await waitFor(async () => {
      const saved = await (await getDatabase()).get("focusSessions", session.id);
      expect(saved?.activeSectionId).toBe("one");
      expect(saved?.completedSectionIds).toEqual([]);
      expect(saved?.sections.map(item => item.id)).toEqual(["two", "one", "three"]);
    });

  });
  it("keeps review editing and sources in More without the removed handoff entry",()=>{
    render(<PreferencesProvider><FocusWorkspace initialSession={session} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
    const more=screen.getByText("More");fireEvent.click(more);
    expect(within(more.closest("details")!).getAllByRole("button").map(button=>button.textContent)).toEqual(["More","Edit content","Chapter sources"]);
    expect(screen.queryByRole("button",{name:"Handoff and export"})).toBeNull();

  });
  it("keeps a readable citation and keyboard return when conversation metadata is missing", async () => {
    render(<PreferencesProvider><FocusWorkspace initialSession={session} conversations={[]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    fireEvent.click(screen.getByText("More")); fireEvent.click(screen.getByRole("button", { name: "Chapter sources" }));
    fireEvent.click(await within(screen.getByRole("complementary", { name: "Chapter sources" })).findByRole("button", { name: /Why poles\?/ }));
    const context = screen.getByRole("complementary", { name: "Original question and context" });
    await within(context).findByText("Why poles?");
    expect(context).toHaveFocus();
    expect(within(context).getByRole("button", { name: "Focus question" })).toBeVisible();
    fireEvent.keyDown(context, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Project question" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Understanding poles", level: 1 })).toBeVisible();

  });
  it("saves the project without leaving a persistent success caption", async () => {
    const onSaved = vi.fn();
    render(<PreferencesProvider><FocusWorkspace initialSession={session} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={onSaved} /></PreferencesProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Save project" }));
    expect(screen.queryByRole("combobox", { name: "Space" })).not.toBeInTheDocument();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ canvasId: expect.any(String) })));
    expect(document.querySelector(".reader-save-status")).toBeNull();
    expect(screen.queryByText("Saved to project")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("More")); fireEvent.click(screen.getByRole("button", { name: "Edit content" }));
    expect(screen.getByRole("button", { name: "Rename project" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back Edit content/ }));
    const saved = onSaved.mock.calls.at(-1)![0] as FocusSession;
    expect(await (await getDatabase()).get("canvases", saved.canvasId!)).toMatchObject({ name: conversation.title, sourceConversationIds: ["c"] });
    fireEvent.click(screen.getByRole("button", { name: "Reading overview" }));
    expect(document.querySelector(".focus-reader-location small")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit content" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename project" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project title" }), { target: { value: "Saved review" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(await (await getDatabase()).get("canvases", saved.canvasId!)).toMatchObject({ name: "Saved review", sourceConversationIds: ["c"] }));
    expect((await (await getDatabase()).get("focusSessions", session.id))?.canvasId).toBeTruthy();

    const db = await getDatabase();
    for (const canvas of await db.getAll("canvases")) if (canvas.name === "Saved review") await db.delete("canvases", canvas.id);
  });
  it("prevents duplicate project creation and retries a failed save without losing edits", async () => {
    const attach = vi.spyOn(focusStorage, "attachFocusSession").mockRejectedValueOnce(new Error("Storage unavailable"));
    const onSaved = vi.fn();
    render(<PreferencesProvider><FocusWorkspace initialSession={session} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={onSaved} /></PreferencesProvider>);
    const button = screen.getByRole("button", { name: "Save project" });
    fireEvent.click(button); fireEvent.click(button);
    await screen.findByText("Storage unavailable"); expect(attach).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Save project" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry generation" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save project" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByText("More")); fireEvent.click(screen.getByRole("button", { name: "Edit content" }));
    await screen.findByRole("button", { name: "Rename project" });
    expect(attach).toHaveBeenCalledTimes(2);
    expect(onSaved.mock.calls.at(-1)![0]).toMatchObject({ notes: session.notes, activeSectionId: session.activeSectionId });
  });
  it("captures the selected saved version before flushing pending reader writes", async () => {
    const open = vi.fn(), other = { ...session, id: "another-version", title: "Earlier version" };
    render(<PreferencesProvider><FocusWorkspace initialSession={session} projectSessions={[session, other]} onOpenSession={open} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Result versions" }));
    fireEvent.click(screen.getByRole("button", { name: /Switch to Earlier version/ }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(other.id));
  });
  it("navigates document chapters without mounting an independent conversation",()=>{
 render(<PreferencesProvider><FocusWorkspace initialSession={{...session,mode:"work"}} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()}/></PreferencesProvider>);
 fireEvent.click(within(screen.getByRole("navigation",{name:"Conversation chapters"})).getByRole("button",{name:/Understanding poles/}));
 expect(screen.getByRole("article",{name:"Wiki document"})).toBeVisible();expect(document.querySelector(".project-query-thread")).toBeNull();

});
  it("opens an empty project and saves its first continuous Markdown document", async () => {
    const empty = await focusStorage.createLivingProject("Empty Wiki", "", "en");
    const props = { initialSession: empty, conversations: [conversation], canvases: [], settingsRevision: 0, onClose: vi.fn(), onReturnToWorkbench: vi.fn(), onSettings: vi.fn(), onSaved: vi.fn() };
    const first = render(<PreferencesProvider><FocusWorkspace {...props} /></PreferencesProvider>);
    const overview = screen.getByRole("article", { name: "Project document" });
    expect(within(overview).getByRole("heading", { name: "Empty Wiki" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Chapters" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Source conversations" })).toHaveTextContent("No linked conversations");
    expect(screen.queryByText("Reading path")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Understanding card" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add conversations" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Coding tasks" })).not.toBeInTheDocument();
    fireEvent.click(within(overview).getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("textbox", { name: "Section title" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Document Markdown" }), { target: { value: "**An explanation I wrote**" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await within(await screen.findByRole("region", { name: "Document body" })).findByText("An explanation I wrote")).toBeVisible();
    const db = await getDatabase();
    const saved = (await focusStorage.listFocusSessions()).find(item => item.previousSessionId === empty.id);
    expect(saved?.sections[0]).toMatchObject({ origin: "markdown", userEdited: true, title: "Empty Wiki", body: "**An explanation I wrote**", evidenceIds: [] });
    expect((await db.get("focusSessions", empty.id))?.sections).toEqual([]);
    first.unmount();
    render(<PreferencesProvider><FocusWorkspace {...props} initialSession={saved} /></PreferencesProvider>);
    expect(await screen.findByText("An explanation I wrote")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("button", { name: "Update MD" })).not.toBeInTheDocument();
  });
  it("opens a selected conversation inside a cross-review and returns without AI or losing the current chapter", async () => {
    const reading = { ...session, sourceConversationIds: ["c", "other"], sourceOutlines: [{ conversationId: "c", chapters: [{ id: "neutral-stage", title: "Original source stage", summary: "Why poles matter", messageIds: ["m1"] }] }] };
    render(<PreferencesProvider><FocusWorkspace initialSession={reading} conversations={[conversation, { ...conversation, id: "other", title: "Other source" }]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Conversation chapters" })).getByRole("button", { name: /Understanding poles/ }));
    const body = document.querySelector<HTMLElement>(".focus-reading-body")!;
    body.scrollTop = 420;
    expect(screen.queryByRole("button", { name: "Control discussion" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Sources/ }));
    fireEvent.click(screen.getByRole("button", { name: "Control discussion" }));
    const original = await screen.findByRole("region", { name: "Original discussion reader" });
    await within(original).findByText("Why poles?");
    expect(within(original).getByRole("button", { name: "Focus question" })).toBeVisible();
    // Simulate a browser focus/scroll adjustment behind the source overlay.
    body.scrollTop = 0;
    fireEvent.keyDown(original, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Project question" })).not.toBeInTheDocument();
    expect(body.scrollTop).toBe(420);
    expect(screen.getByRole("heading", { level: 1, name: "Understanding poles" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reading overview" }));
    expect(screen.queryByRole("textbox", { name: "Project question" })).not.toBeInTheDocument();

  });
  it("opens retired review content without any generation controls", async () => {
    render(<PreferencesProvider><FocusWorkspace initialSession={{...session,mode:"review"}} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    expect(screen.getByRole("article", {name:"Review document"})).toHaveTextContent(session.sections[0].body);
    fireEvent.click(screen.getByText("More"));
    fireEvent.click(screen.getByRole("button", {name:"Edit content"}));
    expect(screen.queryByRole("button",{name:"Revise with AI"})).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Explain section"})).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Analyze all sources"})).not.toBeInTheDocument();

  });



  it("keeps work sources collapsed and persists edited work text", async () => {
    const work: FocusSession = { ...session, mode: "work", sections: [{ ...session.sections[0], kind: "finding" }] };
    render(<PreferencesProvider><FocusWorkspace initialSession={work} conversations={[conversation]} canvases={[]} onClose={vi.fn()} onSaved={vi.fn()} /></PreferencesProvider>);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Conversation chapters" })).getByRole("button", { name: "1 Understanding poles" }));
    expect(screen.getByRole("article", { name: "Wiki document" })).toBeVisible();
    expect(screen.queryByRole("complementary", { name: "Chapter sources" })).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("article", { name: "Wiki document" })).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Section content" }), { target: { value: "My reviewed project brief" } });
    // A draft is not the project's text until it is saved.
    expect((await (await getDatabase()).get("focusSessions", "s"))?.sections[0].body).not.toBe("My reviewed project brief");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect((await (await getDatabase()).get("focusSessions", "s"))?.sections[0].body).toBe("My reviewed project brief"));
    expect((await (await getDatabase()).get("focusSessions", "s"))?.sections[0].userEdited).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Section content" })).not.toBeInTheDocument();
  });
});
