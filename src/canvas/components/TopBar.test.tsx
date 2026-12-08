import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PreferencesProvider } from "../preferences";
import { TopBar } from "./TopBar";

describe("workbench navigation", () => {
  it("keeps the workbench header free of graph controls and global search", () => {
    localStorage.setItem("atlas-locale", "zh-CN");
    render(<PreferencesProvider><TopBar view="canvas" onNewCard={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} canUndo={false} canRedo={false} mode="browse" onModeChange={vi.fn()} onSettings={vi.fn()} allowEdit={false} /></PreferencesProvider>);
    expect(screen.queryByRole("button", { name: /搜索/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "返回阅读" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "浏览" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置" })).toBeVisible();
    expect(document.querySelector(".topbar-generation-slot")).toBeNull();
  });
});
