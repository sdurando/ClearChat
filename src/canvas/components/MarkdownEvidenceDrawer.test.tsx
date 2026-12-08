import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FocusEvidence, FocusSession } from "../../shared/focus-session";
import type { Conversation, ConversationMessage } from "../../shared/types";
import { getDatabase } from "../../storage/db";
import type { EvidencePoint } from "../workspace-evidence-context";
import { MarkdownEvidenceDrawer } from "./MarkdownEvidenceDrawer";

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  const db = await getDatabase();
  await Promise.all([db.clear("conversations"), db.clear("messages")]);
});

describe("MarkdownEvidenceDrawer", () => {
  it("shows Q&A pair, highlights the relevant passage in a long reply, expands context, and switches sibling citations", async () => {
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal("CSS", { highlights });
    vi.stubGlobal("Highlight", class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });

    const conversation: Conversation = {
      id: "conv-hw",
      title: "硬件AI方向推荐",
      platform: "chatgpt",
      url: "",
      updatedAt: 100,
      messageCount: 5,
      importState: "complete",
      hydrationState: "hydrated",
    };
    const longReply = [
      "这是一段很长的背景讨论，用来铺垫硬件原型开发的整体工作流、团队协作和历史演变过程，包含大量与本次关键决定无关的泛化介绍文字，用来确保消息长度超过两百六十个字符以便触发分段相关度匹配与高亮定位逻辑。",
      "最终我们确认模型调用全部改为用户自带 API Key（BYOK）方案，密钥默认仅驻留内存，不走服务端托管。",
      "后续还会讨论外壳设计与实物测试预算等其他话题，这里只是占位说明文字。",
    ].join("\n\n");
    const messages: ConversationMessage[] = [
      { id: "m0", conversationId: "conv-hw", role: "user", messageIndex: 0, content: "最早的问题", preview: "", contentHash: "h0", createdAt: 1, updatedAt: 1 },
      { id: "m1", conversationId: "conv-hw", role: "assistant", messageIndex: 1, content: "最早的回答", preview: "", contentHash: "h1", createdAt: 2, updatedAt: 2 },
      { id: "m2", conversationId: "conv-hw", role: "user", messageIndex: 2, content: "模型费用怎么处理？", preview: "", contentHash: "h2", createdAt: 3, updatedAt: 3 },
      { id: "m3", conversationId: "conv-hw", role: "assistant", messageIndex: 3, content: longReply, preview: "", contentHash: "h3", createdAt: 4, updatedAt: 4 },
      { id: "m4", conversationId: "conv-hw", role: "user", messageIndex: 4, content: "那接下来测实物", preview: "", contentHash: "h4", createdAt: 5, updatedAt: 5 },
    ];
    const db = await getDatabase();
    await db.put("conversations", conversation);
    for (const msg of messages) await db.put("messages", msg);

    const ref1: FocusEvidence = { id: "e1", conversationId: "conv-hw", messageId: "m3", title: "硬件AI方向推荐", excerpt: longReply.slice(0, 80) };
    const ref2: FocusEvidence = { id: "e2", conversationId: "conv-hw", messageId: "m4", title: "硬件AI方向推荐", excerpt: "那接下来测实物" };
    const session = {
      id: "sess-1",
      title: "硬件AI方向推荐",
      goal: "",
      mode: "work",
      status: "ready",
      livingProject: true,
      sourceConversationIds: ["conv-hw"],
      sections: [],
      evidence: [ref1, ref2],
      completedSectionIds: [],
      createdAt: 10,
      updatedAt: 10,
    } as unknown as FocusSession;

    const points: EvidencePoint[] = [
      { key: "document-citation:0", claim: "模型采用用户自带 API Key（BYOK）。", reference: ref1, references: [ref1], citationLabel: "BYOK 决定", blockGroup: "block-0", source: "other", placed: true },
      { key: "document-citation:1", claim: "模型采用用户自带 API Key（BYOK）。", reference: ref2, references: [ref2], citationLabel: "实物测试", blockGroup: "block-0", source: "other", placed: true },
    ];
    const onPoint = vi.fn();

    render(
      <MarkdownEvidenceDrawer
        session={session}
        reference={ref1}
        conversationTitle={conversation.title}
        points={points}
        pointIndex={0}
        claim={points[0].claim}
        zh
        onPoint={onPoint}
        onClose={vi.fn()}
        onReader={vi.fn()}
      />,
    );

    // Paired Q&A turn (m2 + m3) is shown initially; earlier (m0, m1) and later (m4) are behind expand buttons.
    expect(await screen.findByText("模型费用怎么处理？")).toBeVisible();
    expect(screen.getByText(/密钥默认仅驻留内存/)).toBeVisible();
    expect(screen.queryByText("最早的问题")).not.toBeInTheDocument();
    expect(screen.queryByText("那接下来测实物")).not.toBeInTheDocument();

    // Relevant passage inside the long reply gets highlighted.
    await waitFor(() => {
      const hitBlock = document.querySelector('[data-md-ev-hit="true"]');
      expect(hitBlock?.textContent).toContain("BYOK");
      expect([...highlights.get("atlas-original-proof") ?? []].map(r => r.toString()).join("")).toContain("BYOK");
    });

    // Expanding earlier and later context reveals surrounding messages.
    fireEvent.click(screen.getByRole("button", { name: /展开前文/ }));
    expect(await screen.findByText("最早的问题")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /展开后文/ }));
    expect(await screen.findByText("那接下来测实物")).toBeVisible();

    // Sibling citations on the same sentence can switch in one click.
    fireEvent.click(screen.getByRole("button", { name: "实物测试" }));
    expect(onPoint).toHaveBeenCalledWith(1);
  });
});
