export async function downloadAgentInstaller(zh: boolean) {
  const response = await fetch(chrome.runtime.getURL("ClearChat-Agent-Setup.exe")).catch(() => undefined);
  if (!response?.ok) throw new Error(zh ? "当前扩展包缺少 Windows 安装器。" : "This extension package has no Windows installer.");
  const browser = /\bEdg\//u.test(navigator.userAgent) ? "edge" : "chrome";
  const url = URL.createObjectURL(await response.blob());
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `ClearChat-Agent-Setup-${browser}-${chrome.runtime.id}.exe`;
    link.click();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
