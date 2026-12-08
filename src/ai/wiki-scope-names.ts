import type { WikiKnowledgeUnit } from "../shared/wiki-knowledge";

const TECHNOLOGY = /^(?:(?:纯|本地)?\s*json(?:\s*文件(?:存储)?)?|(?:sqlite(?:\s*\+\s*fts\d*)?|fts\d*|indexeddb|markdown|md|yaml|toml|xml|csv|txt|html|css|sql|pdf|png|jpeg|utf-?8|http[s]?|tcp|udp|websocket|rest|graphql|oauth\s*\d*|api|sdk|ipc|ocr|ui|ux|mvp|llm|cli|byok|dpapi|wal|wasm|webassembly|windows|macos|linux|electron(?:\s+globalshortcut)?|tauri|react(?:\s+native)?|vue|angular|svelte|node(?:\.js)?|vite|typescript|javascript|rust|python|better-sqlite3)(?:\s+v?\d+(?:\.\d+)*)?)$/iu;

export function wikiTechnicalScopeName(name: string) {
  const value = name.normalize("NFKC").replace(/[`*_]/gu, "").trim();
  return TECHNOLOGY.test(value) || value.includes("+") && value.split(/\s*\+\s*/u).every(part => TECHNOLOGY.test(part));
}

/** Distinguish a dependency from a separately discussed project, including
 * unknown libraries whose only evidence is the project's adoption of them. */
export function wikiDependencyMention(name: string, statement: string, quote: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const mention = String.raw`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`;
  const dependency = new RegExp(String.raw`(?:选用|采用|使用|改用|基于|依赖|集成|引入|切换到|\b(?:using|uses?|adopts?|depends on|built with|switch(?:es)? to)\b)\s*[\x60“「"']?${mention}|${mention}\s*(?:库|框架|运行时|插件|数据格式|协议)`, "iu");
  return dependency.test(statement) && dependency.test(quote);
}

export const wikiSeparateScopeName = (name: string, units: readonly WikiKnowledgeUnit[]) =>
  !wikiTechnicalScopeName(name) && (!units.length || !units.every(unit => wikiDependencyMention(name, unit.statement, unit.evidence.quote)));
