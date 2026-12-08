<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo2.png">
  <img src="docs/images/logo1.png" alt="" width="64">
</picture>

# ClearChat

[Simplified Chinese](docs/README.zh-CN.md)

ClearChat is a local-first Chrome and Edge extension for collecting AI conversations across platforms. Organize chats into cited Markdown documents and offline interactive pages, then jump to the original messages to check a quote.

- **Import chats** · Save the current conversation from the sidebar or import a supported history export.
- **Organize projects** · Keep chats, attachments, and project documents together in a searchable workspace.
- **Work with a local agent** · Sync materials to a local folder and use Codex or Claude Code to produce documents and interactive pages.

![ClearChat workbench](docs/images/workbench-preview.png)

## Install on Chrome or Edge

Get the extension ZIP from [Releases](https://github.com/sdurando/ClearChat/releases) or build it from source.

1. Extract the ZIP and find the folder containing `manifest.json`. For a source build, use `dist/`.
2. Open `chrome://extensions` or `edge://extensions` and enable Developer mode.
3. Select **Load unpacked** and choose that folder. Open a supported AI site and select the ClearChat icon to open the sidebar.

## Build from source

Use Node.js 22 or later.

```sh
npm ci
npm run build
```

Run `npm run check` for lint, type checks, tests, and the extension build. Run `npm run dev:demo` for the sample workbench in a browser. Run `npm run build:demo` to build the static demo into `dist-demo/`.

[Getting started](docs/en/GETTING_STARTED.md) · [Privacy and permissions](docs/en/PRIVACY.md) · [Contributing](docs/en/CONTRIBUTING.md) · [MIT license](LICENSE)
