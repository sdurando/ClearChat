import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assetsRoot = path.join(root, "skills", "clearchat-interactive-page", "assets");
const outDir = path.join(root, "dist-demo", "showcase");
const SHOWCASE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const [rawData, rawFubian, productShell, reviewShell, componentStyles, componentScript, readingFonts] = await Promise.all([
  readFile(path.join(root, "src", "demo", "showcase-data.json"), "utf8"),
  readFile(path.join(root, "src", "demo", "fubian-study.json"), "utf8"),
  readFile(path.join(assetsRoot, "product.html"), "utf8"),
  readFile(path.join(assetsRoot, "review.html"), "utf8"),
  readFile(path.join(assetsRoot, "components.css"), "utf8"),
  readFile(path.join(assetsRoot, "components.js"), "utf8"),
  readFile(path.join(assetsRoot, "reading-fonts.css"), "utf8"),
]);

const bundles = {
  ...JSON.parse(rawData),
  "study-zh": JSON.parse(rawFubian),
};
await mkdir(outDir, { recursive: true });

for (const [key, bundle] of Object.entries(bundles)) {
  const shell = bundle.kind === "product" ? productShell : reviewShell;
  const title = String(bundle.data?.title ?? "ClearChat Demo")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const payload = {
    data: bundle.data,
    contexts: bundle.contexts,
    projectId: bundle.projectId,
    pageId: bundle.pageId,
    ...(bundle.kind === "product" ? { sourceImages: {}, images: {} } : {}),
  };
  const slots = {
    LANG: bundle.lang === "en" ? "en" : "zh-CN",
    TITLE: title,
    MARKER: bundle.handoffMarker,
    DATA: JSON.stringify(payload).replaceAll("<", "\\u003c"),
    COMPONENT_STYLES: `${componentStyles}\n${readingFonts}`,
    COMPONENT_SCRIPT: componentScript,
  };
  const rendered = shell.replace(/@@(LANG|TITLE|MARKER|DATA|COMPONENT_STYLES|COMPONENT_SCRIPT)@@/g, (_, slot) => slots[slot] ?? "");
  const html = rendered.replace(
    /<meta charset="UTF-8"\s*\/?>/i,
    match => `${match}\n  <meta http-equiv="Content-Security-Policy" content="${SHOWCASE_CSP}">`,
  );
  const filePath = path.join(outDir, `${key}.html`);
  await writeFile(filePath, html, "utf8");
  console.log(`Built showcase/${key}.html (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);
}
