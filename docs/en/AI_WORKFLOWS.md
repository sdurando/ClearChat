# Organize conversations with an agent

1. Import or sync conversations, then add the selected chats to a project.
2. Select chats in the library, choose **Export for an agent**, and pick the project for the summary. Download `atlas-sources.md`.
3. Give the file and your task to an agent such as Codex or Claude Code. Follow the included instructions or use the [ClearChat skill](../../skills/clearchat-summarize/SKILL.md).
4. In the same project, import the resulting Markdown. Preview the document and its citations before saving. Use **Update MD** to replace the current Markdown while keeping the earlier version in history. The default filename is `summary.md`.

Choose the length and structure that fit the task. A short conversation can become a single note. Study notes can keep reasoning, worked examples, and corrections. Use citation labels from the exported source file. Copy the export marker unchanged onto its own line at the end of the document. Existing files with a first-line marker still import.

```markdown
[Original discussion](atlas-sources.md#m0001)
```

The workspace stores the handoff ID, message IDs, and source snapshots locally. A resolved citation opens the saved original message. Unresolved citations are shown in the import preview. Plain Markdown can be imported without source links.

Capture, search, export, import, and source review run without model calls. The AI Connection settings are available for manually saving a connection, listing models, and testing it.
