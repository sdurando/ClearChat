# Getting started with ClearChat

[简体中文](../GETTING_STARTED.md) · **English**

Follow the [three-step installation guide](../../README.md#install-on-chrome-or-edge) to load ClearChat in Chrome or Edge.

File import accepts official exports from ChatGPT, Claude, Gemini (Google Takeout JSON) and DeepSeek, plus Markdown/JSON transcripts from other AIs. Beta website adapters for Claude, Gemini, DeepSeek, Doubao, Kimi and Qianwen (including Qwen international) run automatically after browser website permission. They support the native sidebar, project association, loaded-message sync, source location and composer insertion. Website history import reads loaded titles and saves loaded bodies one at a time; it saves currently loaded messages, not guaranteed full history. ChatGPT retains its dedicated history inventory and body sync. The new adapters still need signed-in live-site acceptance; BYOK model providers are independent of conversation-source support.

After you grant browser website access, **Sync check** on the home page checks open AI conversations for new chats and updates to saved ones. By default, choose **Sync** next to a conversation to save it. Turn on **Auto-sync** to save detected updates locally as they appear. Bulk history import remains available in the conversation list, which also lets you filter saved conversations by platform. Revoking a site's browser permission stops detection and capture there.

## Manage projects and sources

Load the extension from source or a published Release, then open the workbench from its icon. Import, local search, reading, existing knowledge and the example do not need an API key.

Scan ChatGPT conversation titles and sync selected text, or import a ChatGPT ZIP/JSON export. Web sync needs a signed-in ChatGPT browser session; file import is a fallback. A visible title does not mean its complete text has been saved, and visible webpage messages do not represent all history.

The workbench has a conversation library and a list of saved projects. Select chats to start a project or add them to an existing one. You can also start with an empty project.

## Import Markdown written by an agent

1. Select chats in the library, choose **Export for an agent**, and select or create the project for the summary. Download `atlas-sources.md`. From inside a project, use **Export conversations for an agent** in the **Import Markdown** dialog.
2. Give the file to Codex or Claude Code and describe your purpose, what to retain, and the level of detail. Ask the agent to write Markdown with links to source messages and put the export marker at the end. You can use the [ClearChat summary skill](../../skills/clearchat-summarize/SKILL.md).
3. Choose the agent's Markdown file in the same project. Preview the content and citations, then select **Add to workspace**. Read it as one continuous document. Choose **Update MD** for a replacement and use version history to find the earlier draft.
4. Click a citation in the text or a table to open the evidence panel and read the original message and its context as saved at export time.

This workflow works without an API key. To configure or manually test a model connection, open **Settings → AI connection**.

## Read and maintain

The overview introduces the project and maintained matters. Wiki holds lasting detail. Open chapter navigation, source comparisons or continuous originals when needed. Previous/next navigation follows saved reading order and does not mark content understood automatically.

Use the document's navigation rail to jump to a heading. The sidebar lists the source conversations. Choose a citation or **Sources** in the document toolbar to open the saved original message and its context.

## Use the AI website sidebar

ChatGPT retains its page entries. The six other supported AI website adapters automatically show a ClearChat button after browser website permission. Open the native sidebar from that button, the extension icon or Ctrl+Shift+Y.

Choose **New project**, or select an existing project and link the current conversation to it. Project sources appear above **Handoff**, **Files**, and **Notes**. Under **Handoff**, read the full document, drag it or its latest update into the current AI composer, or choose **Insert into chat**. The latest update uses the two most recent saved versions. Review and adopt agent drafts in the workbench. For a manual agent update, use **Update MD** in the workbench to copy the current document with its source links.

**Files** keeps images, PDFs, code, and text handy. When you attach a file in a linked chat, confirm the small on-page prompt to save it. Enable **Auto-save uploads in this chat** to automatically collect supported files up to 20 MB. Larger files require confirmation, and the per-file limit is 64 MB. Try dragging a file into the composer, or download it. Use **Notes** for quick ideas and questions.

After an upgrade, reload the extension, accept browser website permissions and refresh the AI pages to replace old scripts.

The composer adapters support ChatGPT and the six Beta websites. Explicit insertion fills an empty composer without sending and preserves existing drafts. The new adapters still need signed-in live-site acceptance.

## Hand knowledge to another AI

Select relevant conversations in the home library, then choose **Export for an agent** to download `atlas-sources.md`. Import the resulting Markdown into the original project.

## Backups and troubleshooting

Download a backup in **Settings → Local data** before uninstalling, clearing data or changing extension identity. Restore replaces local knowledge. API keys are excluded.

- The export has no messages. Sync or import the conversation text and select the chat in the project.
- A citation cannot be found. Import into the original project and check the export marker at the end or on the first line, and compare the message ID with `atlas-sources.md`.
- Cannot list models: check provider, region and permissions, or enter the provider's documented exact model ID.
- If the export is too long, select fewer conversations in the library.
