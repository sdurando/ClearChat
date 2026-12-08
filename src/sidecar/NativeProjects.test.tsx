import "fake-indexeddb/auto";
import { cleanup,fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { getDatabase } from "../storage/db";
import { projectSession } from "../test/project-fixture";
import { createLivingProject,renameFocusProject } from "../storage/focus-sessions";
import { saveProjectMarkdownText } from "../storage/sidecar-projects";
import { NativeProjects } from "./NativeProjects";
import { ProjectContextCards } from "./ProjectContextCards";
import { SidecarProjectWiki } from "./SidecarProjectWiki";
import { projectDesk } from "../storage/project-desk";
import type { AtlasMessage } from "../shared/messages";
import type { ProjectPage } from "../shared/project-pages";
import { PROJECT_FILE_DRAG } from "../shared/project-files";

beforeEach(async () => {
  localStorage.removeItem("atlas-sidecar-update-log-v1");
  const db = await getDatabase();
  await db.clear("focusSessions");
  await db.clear("canvases");
  await db.clear("conversations");
  await db.clear("messages");
  await db.clear("sourceVersions");
  await db.clear("aiSettings");
  await db.clear("sidecarUpdateDrafts");
  await db.clear("projectPages");
  await db.clear("projectPageRuns");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("browses chapter citations from the dock and returns focus to the source control", async () => {
  const project = projectSession();
  const first = "第一条建议是保存计时记录。", second = "第二条建议是提供导出的入口。";
  const source = (id: string, excerpt: string) => ({ id, excerpt, title: "计时器讨论", conversationId: "c", messageId: id });
  const refs = [source("one", first), source("two", second)];
  const chapter = { ...project.sections[0], title: "记录与导出", body: first + "\n\n" + second,
    evidenceIds: refs.map(ref => ref.id), claims: refs.map(ref => ({
      text: ref.excerpt, quote: ref.excerpt, evidenceIds: [ref.id], holder: "ai" as const, holderMark: true,
    })) };
  const onSource = vi.fn();
  render(<SidecarProjectWiki project={{ ...project, sections: [chapter], evidence: refs }} chapterId={chapter.id}
    onRead={vi.fn()} zh onSource={onSource}/>);
  fireEvent.click(await screen.findByRole("button", { name: "显示出处" }));
  const status = await screen.findByRole("button", { name: "AI 建议 2" });
  status.focus();
  fireEvent.click(status);
  const dock = screen.getByRole("complementary", { name: "出处预览" });
  expect(within(dock).getByText("1 / 2")).toBeVisible();
  expect(within(dock).getByText(first)).toBeVisible();
  expect(within(dock).getByRole("button", { name: "上一处" })).toBeDisabled();
  const next = within(dock).getByRole("button", { name: "下一处" });
  next.focus();
  fireEvent.click(next);
  expect(within(dock).getByText("2 / 2")).toBeVisible();
  expect(within(dock).getByText(second)).toBeVisible();
  expect(next).toBeDisabled();
  fireEvent.click(within(dock).getByRole("button", { name: "查看上下文" }));
  expect(onSource).toHaveBeenCalledWith(refs[1], second);
  fireEvent.keyDown(next, { key: "Escape" });
  expect(dock).not.toBeInTheDocument();
  expect(status).toHaveFocus();
});

it("refreshes the sidebar after a workbench project save without waiting for polling",async ()=>{
  const project=await createLivingProject("旧项目名","","zh-CN");
  const listeners=new Set<(message:AtlasMessage)=>void>();
  vi.stubGlobal("chrome",{runtime:{
    onMessage:{addListener:(listener:(message:AtlasMessage)=>void)=>listeners.add(listener),
      removeListener:(listener:(message:AtlasMessage)=>void)=>listeners.delete(listener)},
    sendMessage:async(message:AtlasMessage)=>{for(const listener of listeners)listener(message);},
  }});
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="" conversationTitle="" canInsert={false} platformLabel=""/>);
  expect(await screen.findByRole("button",{name:"旧项目名"})).toBeInTheDocument();
  await renameFocusProject(project,"工作台刚改的标题");
  expect(await screen.findByRole("button",{name:"工作台刚改的标题"})).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"旧项目名"})).not.toBeInTheDocument();
});

it("merges interactive HTML pages into the 交接 tab and opens them in a dedicated tab", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", { runtime: { id: "fixture", sendMessage } });
  const db = await getDatabase();
  const chat = "gemini:page-list";
  await db.put("conversations", { id: chat, platform: "gemini", title: "架构讨论", url: "https://gemini.google.com/app/arch", updatedAt: 1, messageCount: 2 });
  const project = await createLivingProject("架构项目", "", "zh-CN", [chat]);
  const projectId = project.canvasId!;
  const page: ProjectPage = {
    id: "workspace:page-v1",
    projectId,
    title: "系统架构全景",
    filename: "系统架构全景.html",
    origin: "workspace",
    kind: "custom",
    version: 1,
    html: "<!doctype html><html><body><h1>系统架构全景</h1></body></html>",
    sourceMode: "conversations",
    sourceIds: [chat],
    covered: [{ id: chat, fingerprint: "fp1", messages: {} }],
    evidence: [],
    createdAt: 100,
    updatedAt: 100,
  };
  await db.put("projectPages", page);
  sendMessage.mockClear();

  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId={chat} conversationTitle="架构讨论" canInsert platformLabel="Gemini" />);
  expect(await screen.findByRole("tab", { name: "交接" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "互动网页" })).not.toBeInTheDocument();
  const openBtn = await screen.findByRole("button", { name: /^系统架构全景\.html/u });
  fireEvent.click(openBtn);
  await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "ATLAS_OPEN_PAGE", pageId: "workspace:page-v1" }));

  // Verify the exposed delete button uses inline two-step confirmation instead of window.confirm, and linked chats can be unlinked from 关联对话.
  const confirmSpy = vi.spyOn(window, "confirm");
  const pageCard = openBtn.closest("li")!;
  fireEvent.click(within(pageCard).getByRole("button", { name: "删除互动网页" }));
  expect(confirmSpy).not.toHaveBeenCalled();
  fireEvent.click(within(pageCard).getByRole("button", { name: "移除" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "ATLAS_PAGE_DELETE", projectId, pageId: "workspace:page-v1" }));

  fireEvent.click(screen.getByText("关联对话").closest("summary")!);
  fireEvent.click(await screen.findByRole("button", { name: "解除关联 架构讨论" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "解除关联 架构讨论" })).not.toBeInTheDocument());
});

it("opens a project's Wiki in the sidebar and offers direct navigation to workbench home", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const db = await getDatabase();
  const project = { ...projectSession(), canvasId: "wiki-workspace" };
  project.goal = "以前填写的项目简介";
  project.sections.push({ ...project.sections[0], id: "next", title: "后续计划", body: "下一章保留已确认的实施步骤。" });
  await db.put("focusSessions", project);
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="other" conversationTitle="另一段对话" canInsert platformLabel="Claude"/>);

  expect(screen.queryByRole("button", { name: "查找历史消息" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: project.title }));
  expect(screen.getByRole("tablist", { name: "项目工作区" })).toBeVisible();
  let wiki = screen.getByRole("region", { name: "项目 Wiki" });
  expect(within(wiki).getByRole("heading", { name: "章节目录" })).toBeVisible();
  expect(screen.queryByText(project.goal)).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "另一段对话" })).toBeVisible();
  expect(screen.getByText("Claude")).toBeVisible();
  expect(screen.getByRole("button", { name: "加入当前对话" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "更新项目" })).not.toBeInTheDocument();
  expect(screen.queryByText("Markdown 导出选项")).not.toBeInTheDocument();
  expect(sendMessage).not.toHaveBeenCalled();
  fireEvent.click(within(wiki).getByRole("button", { name: "核心流程" }));
  wiki = screen.getByRole("region", { name: "项目 Wiki" });
  expect(await within(wiki).findByText(/需求采集提取目标与约束/)).toBeVisible();
  expect(within(wiki).getByText("1 / 2")).toBeVisible();
  expect(screen.queryByRole("tablist", { name: "项目工作区" })).not.toBeInTheDocument();
  expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
  fireEvent.click(within(wiki).getByRole("button", { name: "下一章" }));
  expect(await within(wiki).findByText("下一章保留已确认的实施步骤。")).toBeVisible();
  expect(within(wiki).getByText("2 / 2")).toBeVisible();

  fireEvent.click(within(wiki).getByRole("button", { name: "打开工作区" }));
  await waitFor(() => expect(sendMessage).toHaveBeenLastCalledWith({ type: "ATLAS_OPEN_REVIEW", sessionId: project.id, sectionId: "next" }));
  fireEvent.click(within(wiki).getByRole("button", { name: "章节目录" }));
  expect(within(screen.getByRole("region", { name: "项目 Wiki" })).getByRole("button", { name: "核心流程" })).toBeVisible();
  expect(screen.getByRole("tablist", { name: "项目工作区" })).toBeVisible();
  expect(screen.getByRole("button", { name: "删除项目" })).toBeVisible();
  expect(screen.queryByLabelText("侧栏设置")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回我的项目" }));
  expect(screen.getByRole("button", { name: "Switch to English" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "打开工作台首页" }));
  await waitFor(() => expect(sendMessage).toHaveBeenLastCalledWith({ type: "ATLAS_OPEN", home: true }));
});

it("keeps files and sticky notes beside the document without writing them into the Wiki", async () => {
  const project = await createLivingProject("工作区", "", "zh-CN");
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn() } });
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="chat" conversationTitle="当前对话" canInsert platformLabel="ChatGPT"/>);
  fireEvent.click(await screen.findByRole("button", { name: project.title }));
  expect(screen.getByRole("tab", { name: "交接" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("region", { name: "项目资料" })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole("tab", { name: "交接" }), { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "素材" })).toHaveFocus();
  expect(screen.getByRole("tabpanel", { name: "素材" })).toBeVisible();
  expect(await screen.findByText("拖入、粘贴或点击添加资料")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: "自动收录本页上传" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "便利贴" }));
  const create = screen.getByRole("button", { name: "新建" });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  fireEvent.change(screen.getByRole("textbox", { name: "便利贴内容" }), { target: { value: "待会儿问暂停规则" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(within(await screen.findByRole("list", { name: "已保存的便利贴" })).getByText("待会儿问暂停规则")).toBeVisible();
  expect((await projectDesk(project.canvasId!)).notes[0].text).toBe("待会儿问暂停规则");
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    fireEvent.click(screen.getByRole("button", { name: "复制便利贴" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("待会儿问暂停规则");
    expect(await screen.findByText(/已复制便利贴/)).toBeVisible();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
  fireEvent.click(screen.getByRole("tab", { name: "交接" }));
  expect(screen.queryByText("待会儿问暂停规则")).not.toBeInTheDocument();
  expect((await (await getDatabase()).get("focusSessions", project.id))?.sections).toEqual([]);
});

it("omits the legacy version-diff card while opening the saved Markdown document cleanly", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: false, reason: "draft" });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const project = await createLivingProject("发布计划", "", "zh-CN");
  const previous = await saveProjectMarkdownText(project, "发布计划", "# 发布计划\n\n长期说明保持原样。 [来源](#atlas-original-first)\n\n- 周四发布\n- 每周复盘", true);
  const details = Array.from({ length: 40 }, (_, index) => `迭代记录 ${index + 1} 保留对应的上下文和发布条件。`).join("\n\n");
  const latest = await saveProjectMarkdownText(previous, "发布计划", `# 发布计划\n\n长期说明保持原样。 [新来源](#atlas-original-second)\n\n- 周五发布\n- 每周复盘\n\n${details}\n\n## 文档结尾\n\n| 步骤 | 状态 |\n| --- | --- |\n| 第四十项 | 待核对 |\n\n\`\`\`text\nlast-line\n\`\`\``, true);
  const db = await getDatabase();
  await db.put("focusSessions", { ...latest, sidecarConversationIds: ["chat"], sections: [{ ...projectSession().sections[0], id: "retained" }, ...latest.sections] });
  await db.put("conversations", { id: "chat", platform: "gemini", title: "当前对话", url: "", messageCount: 0, updatedAt: 1 });
  sendMessage.mockClear();

  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="chat" conversationTitle="当前对话" canInsert platformLabel="Gemini"/>);
  const cards = await screen.findByRole("region", { name: "项目文档" });
  const sources = (await screen.findByText("关联对话")).closest("summary")!;
  expect(sources.compareDocumentPosition(screen.getByRole("tablist")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(cards).getByRole("heading", { name: /^项目产出/ })).toBeVisible();
  expect(within(cards).queryByRole("heading", { name: "本轮更新" })).toBeNull();

  fireEvent.click(within(within(cards).getByRole("list", { name: "项目产出文件" })).getByRole("button", { name: /项目进展\.md/ }));
  const reader = await screen.findByRole("region", { name: "项目正文" });
  expect(within(reader).getByText(/长期说明保持原样/)).toBeVisible();
  expect(within(reader).getByText("周五发布")).toBeVisible();
  expect(within(reader).getByText("需求采集提取目标与约束", { exact: false })).toBeVisible();
  expect(within(reader).getByRole("heading", { name: "文档结尾" })).toBeVisible();
  expect(within(reader).getByRole("table")).toHaveTextContent("第四十项");
  expect(within(reader).getByText("last-line")).toBeVisible();
  fireEvent.click(within(reader).getByRole("button", { name: "交接" }));
  expect(screen.getByRole("region", { name: "项目文档" })).toBeVisible();
});

it("previews a dropped Markdown update, keeps its previous version, and attaches it from a new web chat", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  const settings: Record<string, string> = {};
  vi.stubGlobal("chrome", { runtime: { sendMessage }, storage: { local: {
    get: async () => ({ ...settings }), set: async (data: Record<string, string>) => { Object.assign(settings, data); },
  } } });
  const project = await createLivingProject("跨网页项目", "", "zh-CN");
  const previous = await saveProjectMarkdownText(project, "旧进展", "# 旧进展\n\n原发布计划。", true);
  const gemini = render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="gemini:source" conversationTitle="Gemini 里的讨论" canInsert platformLabel="Gemini" />);
  fireEvent.click(await screen.findByRole("button", { name: project.title }));
  const card = screen.getByRole("heading", { name: /^项目产出/ }).closest("article")!;
  const body = "# 最新进展\n\n下周发布。";
  const file = new File([body], "summary.md", { type: "text/markdown" });
  Object.defineProperty(file, "text", { value: async () => body });
  fireEvent.drop(card, { dataTransfer: { files: [file] } });
  expect(await screen.findByRole("region", { name: "导入预览" })).toHaveTextContent("下周发布。");
  const db = await getDatabase();
  expect((await db.getAll("focusSessions")).some(entry => entry.sections[0]?.body.includes("下周发布。"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "保存这版" }));
  expect(await screen.findByText("已保存总结文档。")).toBeVisible();
  const latest = (await db.getAll("focusSessions")).find(entry => entry.previousSessionId === previous.id)!;
  expect(await db.get("focusSessions", previous.id)).toMatchObject({ sections: previous.sections });
  expect(latest.sections[0].body).toContain("下周发布。");

  gemini.unmount();
  sendMessage.mockClear();
  const pageUrl = "https://chatgpt.com/";
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="" conversationTitle="" pageUrl={pageUrl} canInsert platformLabel="ChatGPT" />);
  expect(await screen.findByRole("heading", { name: /^项目产出/ })).toBeVisible();
  const docCard = screen.getByRole("list", { name: "项目产出文件" }).querySelector("li")!;
  const setData = vi.fn();
  fireEvent.dragStart(docCard, { dataTransfer: { setData } });
  const dragToken = setData.mock.calls.find(([format]) => format === PROJECT_FILE_DRAG)?.[1];
  expect(dragToken).toBeTruthy();
  await waitFor(() => expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
    type: "ATLAS_PROJECT_DOCUMENT_ATTACH", projectId: project.canvasId, versionId: latest.id,
    updatedAt: latest.updatedAt, conversationId: "", pageUrl, zh: true, token: dragToken,
  }));
});

it("confirms document removal inline without invoking browser window.confirm", async () => {
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn().mockResolvedValue({ ok: true }) } });
  const confirmSpy = vi.spyOn(window, "confirm");
  const project = await createLivingProject("本地整理", "", "zh-CN");
  const saved = await saveProjectMarkdownText(project, "本地整理", "# 整理结果\n\n下一步复核登录。", true);
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="gemini:review" conversationTitle="进展" canInsert platformLabel="Gemini" />);
  fireEvent.click(await screen.findByRole("button", { name: saved.title }));
  const cards = await screen.findByRole("region", { name: "项目文档" });
  expect(within(cards).queryByRole("button", { name: "查看 Agent 草稿" })).toBeNull();
  fireEvent.click(within(cards).getByRole("button", { name: "删除总结文档" }));
  expect(confirmSpy).not.toHaveBeenCalled();
  expect(within(cards).getByRole("alert")).toHaveTextContent("清空当前总结文档");
  fireEvent.click(within(cards).getByRole("button", { name: "移除" }));
  await waitFor(() => expect(within(cards).queryByRole("button", { name: /项目进展\.md/ })).toBeNull());
});

it("includes soft preference focus, optional idea, and avoids referencing missing MD when handing off interactive HTML generation", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const project = { ...projectSession(), sections: [], sidecarConversationIds: ["chat-1"] };
  const onSyncWorkspace = vi.fn().mockResolvedValue({
    folderRelativePath: "projects/os-review",
    conversationsWritten: 1,
    newMessagesCount: 4,
    imagesExported: 0,
    documentUpdated: false,
    pages: [],
    skippedPages: [],
  });
  render(
    <ProjectContextCards
      project={project}
      zh
      canInsert={false}
      busy={false}
      workspaceStatus={{ state: "ready", name: "ClearChat" }}
      onSyncWorkspace={onSyncWorkspace}
      onInsert={vi.fn()}
      onCopy={vi.fn()}
      onRead={vi.fn()}
      onAttach={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  // Generator card is open by default with 自由定制 selected and a multi-line custom prompt box.
  expect(screen.getByRole("radio", { name: "互动网页" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("radio", { name: "总结文档" })).toBeVisible();
  expect(screen.getByRole("button", { name: "自由定制" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(/按你的提示词自由发挥/)).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "自定义提示词（可选）" }), { target: { value: "做成 5 天行程时间轴" } });
  fireEvent.click(screen.getByRole("button", { name: /复制 Agent 指令/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  expect(onSyncWorkspace).toHaveBeenCalledWith({ silent: true, pullChat: "if-missing" });
  const customPrompt = writeText.mock.calls[0][0] as string;
  expect(customPrompt).toContain("自由定制模式");
  expect(customPrompt).toContain("用户定制要求：做成 5 天行程时间轴");
  expect(customPrompt).toContain("ClearChat 基础底座契约");

  // Re-open chooser to test preset chips (学习刷题 / 总结文档 / 两者都要).
  fireEvent.click(screen.getByRole("button", { name: /交给 Agent 生成/ }));
  fireEvent.click(screen.getByRole("button", { name: "学习刷题" }));
  expect(screen.getByText(/接着学、复习知识点或验证独立作答/)).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "补充想法（可选）" }), { target: { value: "重点考内存模型" } });
  fireEvent.click(screen.getByRole("button", { name: /复制 Agent 指令/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  const prompt = writeText.mock.calls[1][0] as string;
  expect(prompt).toContain("当前没有 项目进展.md");
  expect(prompt).toContain("study");
  expect(prompt).toContain("补充想法：重点考内存模型");
  expect(prompt).toContain("[1]");

  fireEvent.click(screen.getByRole("button", { name: /交给 Agent 生成/ }));
  fireEvent.click(screen.getByRole("radio", { name: "总结文档" }));
  expect(screen.getByRole("group", { name: "总结文档模板" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "排障记录" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "自由定制" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "学习笔记" }));
  expect(screen.getByText(/概念公式、卡点纠偏与代表母题/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /复制 Agent 指令/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  const mdPrompt = writeText.mock.calls[2][0] as string;
  expect(mdPrompt).toContain("study（学习与刷题）");
  expect(mdPrompt).toContain("禁止抽样略题");

  fireEvent.click(screen.getByRole("button", { name: /交给 Agent 生成/ }));
  fireEvent.click(screen.getByRole("radio", { name: "两者都要" }));
  expect(screen.getByRole("group", { name: "统一生成模板" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "排障步骤" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "产品全景" }));
  fireEvent.click(screen.getByRole("button", { name: /复制 Agent 指令/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(4));
  const bothPrompt = writeText.mock.calls[3][0] as string;
  expect(bothPrompt).toContain("project（项目与产品）");
  expect(bothPrompt).toContain("product");
});

it("forwards full cross-platform delta metadata into prompts and surfaces empty conversation notices", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const onNotify = vi.fn();
  const project = { ...projectSession(), sections: [], sidecarConversationIds: ["chatgpt:a", "claude:b", "claude:empty"] };
  const onSyncWorkspace = vi.fn().mockResolvedValue({
    folderRelativePath: "projects/cross-ai",
    conversationsWritten: 2,
    newMessagesCount: 15,
    editedMessagesCount: 2,
    removedMessagesCount: 1,
    totalMessagesCount: 160,
    addedConversations: [{ filename: "02-claude-b.md", title: "Claude 架构评审", platform: "claude", messageCount: 12 }],
    updatedConversations: [{ filename: "01-chatgpt-a.md", title: "ChatGPT 初版方案", platform: "chatgpt", addedCount: 3, editedCount: 2, removedCount: 1 }],
    emptyConversations: [{ id: "claude:empty", title: "待同步的 Claude 讨论", platform: "claude" }],
    imagesExported: 0,
    documentUpdated: false,
    pages: [],
    skippedPages: [],
  });
  render(
    <ProjectContextCards
      project={project}
      zh
      canInsert={false}
      busy={false}
      workspaceStatus={{ state: "ready", name: "ClearChat" }}
      onSyncWorkspace={onSyncWorkspace}
      onRead={vi.fn()}
      onSave={vi.fn()}
      onNotify={onNotify}
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "两者都要" }));
  fireEvent.click(screen.getByRole("button", { name: /复制 Agent 指令/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const prompt = writeText.mock.calls[0][0] as string;
  expect(prompt).toContain("本次新并入 1 条新对话");
  expect(prompt).toContain("02-claude-b.md");
  expect(prompt).toContain("已有对话新增 3 条 / 修改 2 条 / 分支移除 1 条消息");
  expect(prompt).toContain("当前共有 160 条消息");
  expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({
    kind: "info",
    text: expect.stringContaining("另有 1 条对话暂无同步正文：待同步的 Claude 讨论"),
  }));
});

it("auto-routes on chat switch: opens linked project, returns to My Projects for new chats, and creates+links in 1 click", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const db = await getDatabase();
  const existing = await createLivingProject("已有项目", "", "zh-CN");
  await db.put("conversations", {
    id: "gemini:old", platform: "gemini", title: "老对话", url: "https://gemini.google.com/app/old",
    updatedAt: 10, messageCount: 2, importState: "complete", hydrationState: "hydrated",
  });
  await db.put("conversations", {
    id: "gemini:fresh", platform: "gemini", title: "MySQL 索引笔记", url: "https://gemini.google.com/app/fresh",
    updatedAt: 20, messageCount: 2, importState: "complete", hydrationState: "hydrated",
  });
  await db.put("focusSessions", { ...existing, sidecarConversationIds: ["gemini:old"] });

  const view = render(
    <NativeProjects zh onToggleLanguage={vi.fn()} conversationId="gemini:old" conversationTitle="老对话" canInsert platformLabel="Gemini" />,
  );
  // 1. Linked conversation auto-opens its project directly.
  expect(await screen.findByRole("heading", { name: "老对话" })).toBeVisible();
  expect(screen.getAllByText("已有项目").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: /用此对话新建项目/ })).not.toBeInTheDocument();

  // 2. Switching to an unlinked conversation auto-returns to My Projects with 1-click creation + quick link.
  view.rerender(
    <NativeProjects zh onToggleLanguage={vi.fn()} conversationId="gemini:fresh" conversationTitle="MySQL 索引笔记" canInsert platformLabel="Gemini" />,
  );
  const quickCreate = await screen.findByRole("button", { name: /用此对话新建项目/ });
  expect(quickCreate).toBeVisible();
  expect(screen.queryByRole("button", { name: "关联到 已有项目" })).not.toBeInTheDocument();

  // 3. One click creates, links, and opens the new project.
  fireEvent.click(quickCreate);
  expect(await screen.findByRole("heading", { name: "MySQL 索引笔记" })).toBeVisible();
  expect(await screen.findByText(/已保存 2 条|已关联/)).toBeVisible();

  // 4. Switching back to the first conversation automatically jumps back into Existing Project.
  view.rerender(
    <NativeProjects zh onToggleLanguage={vi.fn()} conversationId="gemini:old" conversationTitle="老对话" canInsert platformLabel="Gemini" />,
  );
  expect(await screen.findByRole("heading", { name: "老对话" })).toBeVisible();
  expect(screen.getAllByText("已有项目").length).toBeGreaterThan(0);

  // 5. Clicking the direct back button returns straight to My Projects directory.
  fireEvent.click(screen.getByRole("button", { name: "返回我的项目" }));
  expect(await screen.findByRole("heading", { name: "我的项目" })).toBeVisible();
  expect(screen.getByRole("heading", { name: /全部项目/ })).toBeVisible();
});

it("shows global default workspace binding on My Projects and keeps project detail focused on linked chats", async () => {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const workspaceMod = await import("../storage/local-workspace");
  const statusSpy = vi.spyOn(workspaceMod, "getWorkspaceRootStatus").mockImplementation(async (projectId?: string) => {
    if (!projectId) return { state: "unconfigured" };
    return { state: "ready", name: "ClearChat" };
  });
  const pickSpy = vi.spyOn(workspaceMod, "pickWorkspaceRoot").mockResolvedValue({ state: "ready", name: "ClearChat" });

  const project = await createLivingProject("硬件AI", "", "zh-CN");
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId="" conversationTitle="" canInsert={false} platformLabel="" />);

  // 1. Directory view ("我的项目") displays the global default workspace binding prompt and unified dismissible notice bar.
  expect(await screen.findByText("尚未绑定本地工作区")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "选择目录" }));
  await waitFor(() => expect(pickSpy).toHaveBeenCalledWith());
  expect(await screen.findByText("默认工作区 · ClearChat")).toBeVisible();
  expect(screen.getByRole("button", { name: "更换" })).toBeVisible();
  expect(screen.getByRole("button", { name: "关闭提示" })).toBeVisible();

  // 2. Inside a project, folder bar & floating "写入工作区" row are completely absent; generator is open by default.
  fireEvent.click(screen.getByRole("button", { name: project.title }));
  expect(await screen.findByRole("button", { name: "复制 Agent 指令" })).toBeVisible();
  expect(screen.getByRole("button", { name: "读取最新产出" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "写入工作区" })).not.toBeInTheDocument();
  expect(screen.queryByText("尚未绑定本地工作区")).not.toBeInTheDocument();
  expect(screen.queryByText("更换独立目录")).not.toBeInTheDocument();
  expect(screen.queryByText("解除目录绑定")).not.toBeInTheDocument();
  statusSpy.mockRestore();
});

it("unifies chat sync with workspace export and avoids re-scraping already saved long chats on generate", async () => {
  const id = "gemini:receipt";
  await (await getDatabase()).put("conversations", { id, title: "同步回执", platform: "gemini", url: "",
    updatedAt: 1, messageCount: 12, importState: "complete" });
  await createLivingProject("同步回执", "", "zh-CN", [id]);
  const sync = vi.fn().mockResolvedValue({
    ok: true,
    summary: { conversationId: id, title: "同步回执", messageCount: 12, fetchedCount: 12, addedCount: 6, savedAt: 1 },
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage: sync } });
  const workspace = await import("../storage/local-workspace");
  vi.spyOn(workspace, "getWorkspaceRootStatus").mockResolvedValue({ state: "ready", name: "ClearChat" });
  const write = vi.spyOn(workspace, "syncProjectWorkspace").mockResolvedValue({
    folderRelativePath: "projects/receipt",
    conversationsWritten: 1,
    newMessagesCount: 6,
    editedMessagesCount: 0,
    imagesExported: 0,
    documentUpdated: false,
    pages: [],
    skippedPages: [],
  });
  const copy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: copy }, configurable: true });
  render(<NativeProjects zh onToggleLanguage={vi.fn()} conversationId={id} conversationTitle="同步回执" canInsert platformLabel="Gemini" />);

  // 1. Clicking chat refresh pulls latest messages AND writes to workspace in one step (no separate "写入工作区" row).
  const capture = await screen.findByRole("button", { name: "同步当前对话" });
  expect(screen.queryByRole("button", { name: "写入工作区" })).not.toBeInTheDocument();
  fireEvent.click(capture);
  await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/已保存 12 条/)).toBeVisible();

  // 2. Clicking "复制 Agent 指令" reuses the already-saved 12 messages directly without scraping the webpage a second time.
  fireEvent.click(screen.getByRole("button", { name: "复制 Agent 指令" }));
  await waitFor(() => expect(copy).toHaveBeenCalledOnce());
  expect(sync).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ readPages: false }));
  expect(await screen.findByText(/指令已复制/)).toBeVisible();
});
