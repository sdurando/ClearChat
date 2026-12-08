import { describe, expect, it } from "vitest";
import { foldEditorCitations, restoreEditorCitations } from "./editor-citation-tokens";

describe("editor-citation-tokens", () => {
  it("folds verbose agent workspace citation hashes into compact @mXXXX tokens and restores losslessly", () => {
    const raw = [
      "早期 README 报告 12 个测试文件、95 项通过。",
      "[早期验收](#atlas-original-agent-markdown%3Aworkspace-6aecf8a0e715b132db2f2e60e064e258bf1a381df45c4fdf2f79e773096dcb19%3Am0059) · ",
      "[Alpha 计划](#atlas-original-agent-markdown%3Aworkspace-6aecf8a0e715b132db2f2e60e064e258bf1a381df45c4fdf2f79e773096dcb19%3Am0078)",
    ].join("");

    const folded = foldEditorCitations(raw);
    expect(folded.count).toBe(2);
    expect(folded.tokens.size).toBe(2);
    expect(folded.text).toBe(
      "早期 README 报告 12 个测试文件、95 项通过。[早期验收](@m0059) · [Alpha 计划](@m0078)",
    );
    expect(restoreEditorCitations(folded.text, folded.tokens)).toBe(raw);
  });

  it("reuses the same token for identical hrefs and disambiguates collisions cleanly", () => {
    const hrefA = "#atlas-original-agent-markdown%3Aworkspace-aaaa%3Am0012";
    const hrefB = "#atlas-original-agent-markdown%3Aworkspace-bbbb%3Am0012";
    const raw = `A [第一次](${hrefA})，重复 [第二次](${hrefA})，另一个来源 [第三次](${hrefB})，手动文本 [保留](@m0012-2)`;

    const folded = foldEditorCitations(raw);
    expect(folded.count).toBe(3);
    expect(folded.text).toBe("A [第一次](@m0012)，重复 [第二次](@m0012)，另一个来源 [第三次](@m0012-3)，手动文本 [保留](@m0012-2)");
    expect(restoreEditorCitations(folded.text, folded.tokens)).toBe(raw);
  });

  it("assigns sequential @ref-N tokens for non-alias citations and preserves angle brackets and edits", () => {
    const raw = "结论一 [来源](#atlas-original-fixture-uuid) 与 [表格](<#atlas-original-doc-2/table/0:a1>)";
    const folded = foldEditorCitations(raw);
    expect(folded.text).toBe("结论一 [来源](@ref-1) 与 [表格](@ref-2)");

    // Simulate user editing surrounding prose, renaming a label, and adding a normal link
    const edited = folded.text
      .replace("结论一", "更新后的结论一")
      .replace("[来源](@ref-1)", "[原话依据](@ref-1)") + " 及 [官网](https://example.com)";
    const restored = restoreEditorCitations(edited, folded.tokens);
    expect(restored).toBe(
      "更新后的结论一 [原话依据](#atlas-original-fixture-uuid) 与 [表格](<#atlas-original-doc-2/table/0:a1>) 及 [官网](https://example.com)",
    );
  });

  it("returns original text untouched when no internal citations exist", () => {
    const raw = "# 标题\n\n普通链接 [ClearChat](https://example.com/guide) 和 [引用](@m0001)";
    const folded = foldEditorCitations(raw);
    expect(folded.count).toBe(0);
    expect(folded.text).toBe(raw);
    expect(restoreEditorCitations(folded.text, folded.tokens)).toBe(raw);
  });
});
