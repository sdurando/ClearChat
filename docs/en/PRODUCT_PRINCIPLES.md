# ClearChat product principles

[简体中文](../../PRODUCT_PRINCIPLES.md) · **English**

Updated 2026-11-24. These principles describe product choices. Current code and maintained guides describe implementation.

File import accepts official exports from ChatGPT, Claude, Gemini (Google Takeout JSON) and DeepSeek, plus Markdown/JSON transcripts from other AIs. Beta website adapters for Claude, Gemini, DeepSeek, Doubao, Kimi and Qianwen (including Qwen international) run automatically after browser website permission. They support the native sidebar, project association, loaded-message sync, source location and composer insertion. Website history import reads loaded titles and saves loaded bodies one at a time; it saves currently loaded messages, not guaranteed full history. ChatGPT retains its dedicated history inventory and body sync. The new adapters still need signed-in live-site acceptance; BYOK model providers are independent of conversation-source support.

## Core value

Help users continue the same project across AI chats and trace decisions back to the original discussion. Measure the effort required to switch platforms and review sources.

## Responsibilities

- Sidecar handles project creation, linking the current conversation, and access to project material. Project files and sticky notes stay separate from the document.
- Conversation Canvas/library: source material and continuous discussion in original question/answer order.
- Knowledge Space: user intent and confirmed Source Scope define the space. AI proposes; the user owns the knowledge.
- Reader: the intended reading path is Knowledge Graph → Reader → continuous context → previous/next knowledge. Native-platform navigation is a source-tracing fallback.
- Overview: brief document description, chapter reading order and sources; lasting detail belongs in Wiki.

Start in the conversation library. Import, find, and read conversations, then select the ones for a project. Export selected sources to an external agent and import its Markdown into the same project. Preview the document and review the original sources in the workspace. Local backups preserve saved records.

## Knowledge and provenance

Keep original material, generated explanation and personal maintenance distinct. Preserve continuity and the user's learning path across conversations. AI suggestions, direct confirmation, user reports, personal workflow status and verified code delivery are different. A pasted suggestion inside a user message does not prove adoption.

Compare subjects, operating modes, versions and prerequisites before declaring a conflict. Parallel modes such as platform-provided AI and user BYOK do not replace each other merely by chronology. Consolidating repetition must retain their distinct conditions and sources. Tangential discussion is not automatically a current-project feature; relevance-routing proposals must preserve originals and the user's ability to include them, without silent keyword deletion.

Do not silently expand source scope. Preserve traceable quotes, roles, order and source versions. Report changed sources; unknown dates do not become sync timestamps. Missing/deleted material does not prove resolution. Saving or reading does not confirm truth.

Never overwrite or silently truncate personal edits, drafts, snapshots, original code or conditions. Preview updates before adoption. Do not turn errors into content or partial material into supposedly complete results. Retain successful batches after failure. Cancellation and source changes block stale publication.

## Producing and consuming knowledge

The workbench displays imported Markdown as one continuous document with its original headings, tables and code. A citation can open its original message when it matches the project's recorded source export.

The native sidebar shows the current chat and project sources above the Handoff, Files, and Notes tabs. When switching AI platforms, use Handoff to drag in the full document or the changes between its two most recently saved versions. Use the workbench to adopt an agent draft and see the full version history.

Reading, keyword search, and Markdown export and import run without model calls. Users can configure and test an AI connection. Native insertion leaves sending to the user and preserves their existing draft.

## Development and release

Respect the explicit task scope. Product discussion alone does not authorize implementation. Reuse analysis and successful requests; renaming does not clear caches. Keep concurrency/recovery bounded, and never discard original conditions merely to reduce a bill. Automated simulation is not live-model validation.

Use **ClearChat** as the visible product name. Retain legacy `AtlasAI`, `atlas-*`, database and backup identifiers where needed for compatibility. Historical implementation notes cannot override current product direction or explicit user scope.
