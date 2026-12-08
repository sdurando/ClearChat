# ClearChat GitHub release checklist

[简体中文](../RELEASE_CHECKLIST.md) · **English**

Target: public frontend source and one unpacked Early Preview extension ZIP for Chrome and Edge, without a shared backend. This checklist does not certify live acceptance.

Distinguish multi-platform file import, ChatGPT bulk history sync and native sidebar, and optional Beta page capture for Claude/Gemini/DeepSeek. Context reuse and BYOK selection do not establish website integration.

## Reproducible build

```bash
npm ci
npm run check
npm run check:public
npm audit --registry=https://registry.npmjs.org
pwsh -File scripts/package-demo.ps1
```

Complete checks before packaging. Extract the generated source ZIP to a clean directory and repeat `npm ci`, `npm run check` and `npm run check:public`. Verify both HTML entries, configuration, scripts, fixtures, current guides in both languages and LICENSE. The extension ZIP should contain `manifest.json`, `atlas.html` and `sidecar.html` directly, with no development loaders.

Packaging uses an explicit public-file manifest, produces `SOURCE_FILES.txt` and SHA256 checksums, and never pushes, creates a Release or deploys. Build outputs, `.env`, private examples, diagnostics, historical archives and deployment files are excluded. Public checks also reject Git-tracked files outside the manifest.

## Browser acceptance

Use a fresh profile and fictional material:

- Load the extension and open ChatGPT. Check branding, page entry, sidebar and shortcuts. Closing/switching chats must not automatically reopen or send.
- Exercise ZIP/JSON import, webpage sync, pause/resume and protection against empty/older overwrites.
- Confirm default local search makes no model calls. Open full originals and verify source return and reading position.
- Read saved projects offline; check chapter edits, collections and backup/restore.
- Pack context without an API; explicitly selected chapters stay complete, edits survive and copy/export agree.
- Export selected conversations for an agent. Import cited Markdown and check chapter order, tables, fenced code and the original-message panel.
- Import the same file twice and check existing chapters and edits. Verify the warning for unknown references and open a cited message whose text changed after export.
- Test the model connection from Settings. Verify that conversation import, search, Markdown round trips and citation review work without API credentials.
- Check light/dark/narrow layouts, local code scrolling and no page overflow.
- Search shows no discussion highlights directory or marking controls. Results support native location and Reader reading. The unified Context page retains task/source/edit state through collection and original-reading flows.
- Test native navigation after export import, partial visible capture, middle-history loading and branch changes. Calling a scroll API alone does not prove successful navigation.
- Check both documentation editions, language links and their inclusion in the public source manifest.

Local DOM fixtures do not verify the current live ChatGPT page.

## Agent round-trip acceptance

Give Codex or Claude Code the `atlas-sources.md` export from a fictional conversation and ask it to follow the instructions and write `summary.md`. Import the result into the original project. Open citations in both text and tables and check the wording, speaker and discussion order.

## GitHub steps

1. Commit only files in the public manifest, including MIT and third-party notices. Do not upload the entire local workspace.
2. Run `npm run check:public` before the first push and inspect staging. `.gitignore` does not remove tracked files.
3. Wait for actual GitHub Actions success, then create a Release matching the source version.
4. Attach `ClearChat-extension-v<version>.zip`, the optional source ZIP, SHA256 checksums and actual validation notes. Update the direct download link in both READMEs.
5. State Early Preview, ChatGPT native features and optional Beta capture, BYOK, local data and known limitations.

Record the actual results of hosted CI, browser and agent round-trip checks in the release notes.

## Optional page-capture acceptance

- Verify each signed-in site: no capture before opt-in, loaded messages after enable, no writes after disable, no model requests. Check roles, code/tables, stream completion, partial history, navigation and deduplication.
- DOM fixtures and production build tests do not establish live compatibility. The new adapters have not yet passed signed-in live-site acceptance and retain Beta labels.
- Check AI categories with sync/search filters, retained selection and narrow screens in the home source list, with text search, reading originals and adding to a project. Gemini Takeout time groups do not match native webpage conversation IDs; automatic merging is not promised.
