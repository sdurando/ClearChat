<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/logo2.png">
  <img src="images/logo1.png" alt="" width="64">
</picture>

# ClearChat

[English](../README.md)

ClearChat 是一款本地优先的 Chrome 和 Edge 扩展。把散落在多个 AI 网页里的对话收进项目，整理为带引用的 Markdown 文档和离线交互网页，并随时回到对话原话核对。

- **导入对话** · 使用网页侧栏保存当前对话，或导入受支持的历史导出文件。
- **整理项目** · 将不同平台的对话、附件和项目文档集中管理，在工作台内检索和阅读。
- **交接给本机 Agent** · 将素材同步到本地文件夹，用 Codex 或 Claude Code 生成文档和互动网页。

![ClearChat 工作台](images/workbench-preview.png)

## 安装到 Chrome 或 Edge

通过 [Releases](https://github.com/sdurando/ClearChat/releases) 获取扩展包，或按下文从源码构建。

1. 解压 ZIP，找到含 `manifest.json` 的目录。从源码构建时使用 `dist/`。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择该目录。打开受支持的 AI 网页后，点击 ClearChat 图标打开侧栏。

## 从源码构建

需要 Node.js 22 或更高版本。

```sh
npm ci
npm run build
```

运行 `npm run check` 可完成 lint、类型检查、测试和构建。运行 `npm run dev:demo` 可在浏览器中体验示例工作台。运行 `npm run build:demo` 可生成静态示例站点到 `dist-demo/`。

[开始使用](GETTING_STARTED.md) · [隐私与权限](PRIVACY.md) · [贡献指南](../CONTRIBUTING.md) · [MIT 许可证](../LICENSE)
