import { House, MoreHorizontal, Settings, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { BrandMark } from "../shared/BrandMark";

export function SidecarHeader({
  zh,
  onToggleLanguage,
  showBrand = true,
  compactMenu = false,
  notifyMin,
  onChangeNotifyMin,
  onOpenHome,
  onDeleteProject,
}: {
  zh: boolean;
  onToggleLanguage: () => void;
  showBrand?: boolean;
  compactMenu?: boolean;
  notifyMin?: number;
  onChangeNotifyMin?: (next: number) => void;
  onOpenHome?: () => void;
  onDeleteProject?: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) menu.current?.removeAttribute("open");
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return <div className={`native-sidecar-header${showBrand ? "" : " sidecar-inline-controls"}`}>{showBrand ? <strong><BrandMark />ClearChat</strong> : null}
    <details ref={menu} className="sidecar-settings-menu" onKeyDown={event => { if (event.key === "Escape" && event.currentTarget.open) { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }}>
      <summary aria-label={zh ? "侧栏设置" : "Sidebar settings"} title={zh ? "侧栏设置" : "Sidebar settings"}>{compactMenu ? <MoreHorizontal size={15} /> : <Settings size={showBrand ? 17 : 15} />}</summary>
      <div>
        {onOpenHome ? <button type="button" onClick={() => { menu.current?.removeAttribute("open"); onOpenHome(); }}><House size={13} aria-hidden="true" />{zh ? "打开工作台首页" : "Workbench home"}</button> : null}
        <button className="sidecar-language-toggle" type="button" aria-label={zh ? "Switch to English" : "切换为中文"} onClick={onToggleLanguage}>{zh ? "English" : "简体中文"}</button>
        {onChangeNotifyMin && <label className="sidecar-notify-setting">
          <span>{zh ? "更新提醒" : "Update prompt"}</span>
          <select aria-label={zh ? "更新提醒频率" : "Update reminder frequency"} value={String(notifyMin ?? 1)} onChange={event => onChangeNotifyMin(Number(event.target.value))}>
            <option value="1">{zh ? "有新消息时" : "Any new message"}</option>
            <option value="2">{zh ? "每 1 轮（2 条）" : "Every turn (2)"}</option>
            <option value="4">{zh ? "每 2 轮（4 条）" : "Every 2 turns (4)"}</option>
            <option value="6">{zh ? "每 3 轮（6 条）" : "Every 3 turns (6)"}</option>
            <option value="0">{zh ? "仅手动更新" : "Manual only"}</option>
          </select>
        </label>}
        <button type="button" onClick={() => { menu.current?.removeAttribute("open"); void chrome.runtime.sendMessage({ type: "ATLAS_OPEN_AI_SETTINGS" }); }}>{zh ? "AI 设置" : "AI settings"}</button>
        {onDeleteProject ? <button type="button" className="sidecar-menu-danger" onClick={() => { menu.current?.removeAttribute("open"); onDeleteProject(); }}><Trash2 size={13} aria-hidden="true" />{zh ? "删除项目" : "Delete project"}</button> : null}
      </div>
    </details>
  </div>;
}
