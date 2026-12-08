import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AGENT_MODE_KEY } from "../../shared/local-workspace";
import { getDatabase } from "../../storage/db";
import { resetAllLocalExtensionData } from "../../storage/local-storage-maintenance";
import { PreferencesProvider } from "../preferences";
import { SettingsPanel } from "./SettingsPanel";

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem(DEFAULT_AGENT_MODE_KEY);
  await resetAllLocalExtensionData();
});

describe("ClearChat settings panel", () => {
  it("defaults to workspace & preferences without legacy AI connection tab", () => {
    localStorage.setItem("atlas-locale", "zh-CN");
    render(<PreferencesProvider><SettingsPanel onClose={vi.fn()} /></PreferencesProvider>);
    expect(screen.getByRole("button", { name: "工作区与偏好" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: "AI 连接" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "侧边栏默认生成偏好" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "外观与语言" })).toBeVisible();
  });

  it("persists the default sidecar output preference and switches theme/language", () => {
    localStorage.setItem("atlas-locale", "zh-CN");
    render(<PreferencesProvider><SettingsPanel onClose={vi.fn()} /></PreferencesProvider>);
    const summaryRadio = screen.getByRole("radio", { name: "总结文档" });
    fireEvent.click(summaryRadio);
    expect(summaryRadio).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem(DEFAULT_AGENT_MODE_KEY)).toBe("progress");

    fireEvent.click(screen.getByRole("radio", { name: "English" }));
    expect(screen.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
    expect(screen.getByRole("button", { name: "Workspace & prefs" })).toHaveAttribute("aria-current", "page");
  });

  it("shows local data & privacy summary and supports closing with Escape", () => {
    localStorage.setItem("atlas-locale", "en");
    const close = vi.fn();
    render(<PreferencesProvider><SettingsPanel initialTab="data" onClose={close} /></PreferencesProvider>);
    expect(screen.getByRole("button", { name: "Data & privacy" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "Data & Privacy", level: 3 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Local knowledge backup", level: 3 })).toBeVisible();
    expect(screen.getByText(/Does not upload conversations/)).toBeVisible();
    fireEvent.click(screen.getByText("How data is handled"));
    expect(screen.getByText(/IndexedDB/)).toBeVisible();
    fireEvent.keyDown(screen.getByRole("complementary", { name: "Settings" }), { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
  });

  it("clears temporary cache and pending placeholders with inline confirmation", async () => {
    localStorage.setItem("atlas-locale", "zh-CN");
    const db = await getDatabase();
    await db.put("conversations", {
      id: "ready-1",
      platform: "chatgpt",
      title: "已同步",
      url: "",
      updatedAt: 100,
      messageCount: 2,
      importState: "complete",
      hydrationState: "hydrated",
    });
    await db.put("conversations", {
      id: "pending-1",
      platform: "chatgpt",
      title: "未同步占位",
      url: "",
      updatedAt: 90,
      messageCount: null,
      importState: "discovered",
      hydrationState: "queued",
    });
    await db.put("diagnostics", {
      id: "lastImportDiagnostics",
      sessionId: "sess-1",
      stage: "completed",
      discovered: 1,
      persisted: 1,
      hydrated: 1,
      failed: 0,
      retried: 0,
      duration: 10,
      finalState: "completed",
      events: [],
      updatedAt: 100,
    });

    const onStorageChanged = vi.fn();
    render(<PreferencesProvider><SettingsPanel initialTab="data" onClose={vi.fn()} onStorageChanged={onStorageChanged} /></PreferencesProvider>);

    expect(await screen.findByText(/1 待同步/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "清理缓存" }));
    expect(await screen.findByText(/已清理 1 条临时缓存/)).toBeVisible();
    expect(onStorageChanged).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "清理占位" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清理" }));
    expect(await screen.findByText(/已清理 1 条未同步对话占位/)).toBeVisible();
    expect(onStorageChanged).toHaveBeenCalledTimes(2);
    await waitFor(async () => expect(await db.get("conversations", "pending-1")).toBeUndefined());
    expect(await db.get("conversations", "ready-1")).toBeTruthy();
  });
});
