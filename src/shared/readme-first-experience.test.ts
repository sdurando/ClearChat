import {expect,it} from "vitest";
import zh from "../../docs/README.zh-CN.md?raw";
import en from "../../README.md?raw";
import zhPrinciples from "../../PRODUCT_PRINCIPLES.md?raw";
import enPrinciples from "../../docs/en/PRODUCT_PRINCIPLES.md?raw";

it("introduces local-first docs, interactive pages, and original quote traceability",()=>{
 const zhIntro = zh.split("## 安装到")[0], enIntro = en.split("## Install on")[0];
 expect(enIntro).toContain("[Simplified Chinese](docs/README.zh-CN.md)");
 expect(zhIntro).toContain("[English](../README.md)");
 expect(zhIntro).toMatch(/本地优先/u);
 expect(enIntro).toMatch(/local-first/iu);
 expect(zhIntro).toMatch(/原话/u);
 expect(zhIntro).toMatch(/Markdown/u);
 expect(zhIntro).toMatch(/离线交互网页/u);
 expect(enIntro).toMatch(/original/iu);
 expect(enIntro).toMatch(/Markdown/iu);
 expect(enIntro).toMatch(/offline interactive/iu);
});
it("links to ClearChat releases and explains loading the extension in both browsers",()=>{
 const releases="https://github.com/sdurando/ClearChat/releases";
 for(const [text,heading,load] of [
  [zh,"## 安装到","加载已解压的扩展程序"],
  [en,"## Install on","Load unpacked"],
 ]){
  const install=text.slice(text.indexOf(heading)).split("\n## ")[0];
  expect(install).toContain(releases);
  expect(install).toContain("chrome://extensions");
  expect(install).toContain("edge://extensions");
  expect(install).toContain(load);
  expect(install).toContain("manifest.json");
  expect(install.match(/^\d\. /gmu)).toHaveLength(3);
 }
});
it("keeps platform coverage and capture boundaries in both versions of the product principles",()=>{
 for(const text of [zhPrinciples,enPrinciples]){
  for(const platform of ["ChatGPT","Claude","Gemini","Google Takeout JSON","DeepSeek","Kimi","Qwen"])expect(text).toContain(platform);
 }
 expect(zhPrinciples).toMatch(/浏览器授予(?:对应)?网站权限后[^。\n]*默认(?:自动运行|启用)/u);
 expect(enPrinciples).toMatch(/run automatically after browser website permission/iu);
 expect(zhPrinciples).toMatch(/仅保存当前已加载的消息[^。\n]*(?:不保证完整历史|更早的历史可能尚未加载)/u);
 expect(enPrinciples).toMatch(/saves currently loaded messages, not guaranteed full history/iu);
});
