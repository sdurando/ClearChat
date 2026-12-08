import { defineManifest } from "@crxjs/vite-plugin";
import { allWebCapturePatterns } from "./src/shared/web-capture";

export function createManifest(_apiBaseUrl = "") {
  void _apiBaseUrl; // A previous build URL must not restore hosted access.
  return defineManifest({
  manifest_version: 3,
  name: "ClearChat",
  short_name: "ClearChat",
  version: "0.2.0",
  description: "Turn scattered AI chats into living, source-cited Markdown docs and offline interactive pages right beside your chat.",
  icons: {
    16: "src/assets/brand/icon-16.png",
    32: "src/assets/brand/icon-32.png",
    48: "src/assets/brand/icon-48.png",
    128: "src/assets/brand/icon-128.png",
  },
  permissions: ["storage", "tabs", "alarms", "scripting", "sidePanel"],
  sandbox: { pages: ["reader-preview.html"] },
  content_security_policy: {
    sandbox: "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-src 'self' about:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
  },
  host_permissions: [
    "https://chatgpt.com/*",
    ...allWebCapturePatterns(),
    "https://lh3.googleusercontent.com/*",
    "https://contribution.usercontent.google.com/*",
    "https://*.oaiusercontent.com/*",
    "https://oaidalleapiprodscus.blob.core.windows.net/*",
  ],
  optional_host_permissions: ["https://*/*", "http://*/*"],
  side_panel: { default_path: "sidecar.html?native=1" },
  action: {
    default_title: "Open ClearChat",
    default_icon: {
      16: "src/assets/brand/icon-16.png",
      32: "src/assets/brand/icon-32.png",
      48: "src/assets/brand/icon-48.png",
    },
  },
  commands: {
    _execute_action: { suggested_key: { default: "Ctrl+Shift+Y", mac: "Command+Shift+Y" }, description: "Open ClearChat sidebar on a supported AI page" },
  },
  background: {
    service_worker: "src/background/service-worker.ts",
    type: "module",
  },
  content_scripts: [
    {
      matches: ["https://chatgpt.com/*"],
      js: ["src/content/chatgpt-content.ts"],
      run_at: "document_idle",
    },
  ],
  // Only the side panel is framed inside a web page (ChatGPT's native navigator). The workspace (atlas.html) is opened by
  // the extension itself, so no website may load it: listing it for <all_urls> let any page frame or probe it.
  web_accessible_resources: [
    {
      resources: ["sidecar.html"],
      matches: ["https://chatgpt.com/*"],
    },
  ],
  });
}

export default createManifest();
