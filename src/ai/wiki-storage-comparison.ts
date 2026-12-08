import type { FocusSection } from "../shared/focus-session";
import { wikiDocumentBlocks } from "../shared/wiki-document-blocks";
import { wikiHistoricalHeading } from "../shared/wiki-history-layout";
import type { WikiDraftChapter } from "../shared/wiki-knowledge";
import { isWikiTableIntroduction } from "../shared/wiki-plan-tables";
import { wikiSupplementRanges } from "../shared/wiki-source-supplements";
import { wikiTableCells, wikiTableKey } from "../shared/wiki-table-source";
import { putUnderWikiDecisionTopic } from "./wiki-editorial-review";

const STORAGE_CHAPTER = /^(?:数据(?:的)?存储|存储架构|持久化|数据库|(?:data )?storage\b|persistence\b|database\b)/iu;
const STORAGE_TOPIC = /^(?:存储(?:方案|选型)对[比照]|数据库(?:选型|方案对比)|(?:database|storage) (?:comparison|options))/iu;
const DIMENSION = /^(?:维度|对比(?:维度|项)?|指标|dimension|criteria|criterion|aspect)$/iu;
const OPTION = /^(?:方案|存储方案|数据库|option|approach|database)$/iu;
const ENGINES = [/\bjson\b/iu, /\bsqlite\b|\bfts5\b/iu, /\bindexeddb\b/iu, /\bpostgres(?:ql)?\b/iu, /\bmysql\b/iu, /\bleveldb\b/iu, /\blocalstorage\b/iu, /\bmongodb\b/iu];
const engineCount = (text: string) => ENGINES.filter(engine => engine.test(text)).length;
const comparisonTable = (text: string) => {
  const [header, , ...rows] = text.split("\n");
  const [first = "", ...columns] = wikiTableCells(header);
  const options = DIMENSION.test(first) ? columns : OPTION.test(first) ? rows.map(row => wikiTableCells(row)[0] ?? "") : [];
  return options.filter(cell => engineCount(cell) === 1).length >= 2 && engineCount(options.join(" ")) >= 2;
};
const comparisonLead = (text: string) => engineCount(text) >= 2 && /存储|数据库|索引|全文检索|\b(?:storage|database|index|full.text search)\b/iu.test(text)
  && /对比|相比|比较|选型|\b(?:compar(?:e|ed|ing|ison)|versus|vs\.?)\b/iu.test(text);
const sourceCaption = /讨论中的原文表格|Table from the discussion/iu;
const sourceLocator = /^\s*(?:表格来源|Table source)\s*[:： ]/iu;
const headingText = (text: string) => text.replace(/^#{1,6}\s+/u, "").trim();

type Chapter = Pick<WikiDraftChapter, "id" | "title" | "body">;

function rehomeStorageComparisons<T extends Chapter>(chapters: T[], zh: boolean,
  move: (source: T, target: T, start: number, end: number, topic: string) => boolean) {
  const storage = chapters.filter(chapter => STORAGE_CHAPTER.test(chapter.title));
  if (storage.length !== 1) return 0;
  const [target] = storage;
  let moved = 0;
  for (const source of chapters.filter(chapter => chapter !== target)) {
    const blocks = wikiDocumentBlocks(source.body), attachments = wikiSupplementRanges(source.body);
    let historyDepth = 0;
    const transfers = blocks.flatMap((block, index) => {
      if (block.kind === "heading") {
        const depth = block.text.match(/^#+/u)?.[0].length ?? 1;
        if (historyDepth >= depth) historyDepth = 0;
        if (wikiHistoricalHeading(block.text)) historyDepth = depth;
      }
      if (historyDepth || block.kind !== "table" || !comparisonTable(block.text)
        || attachments.some(([start, end]) => start <= block.start && block.end <= end)) return [];
      let at = index;
      const previous = blocks[at - 1];
      if (previous?.kind === "paragraph" && (isWikiTableIntroduction(previous.text) || sourceCaption.test(previous.text))) at--;
      if (blocks[at - 1]?.kind === "paragraph" && comparisonLead(blocks[at - 1].text)) at--;
      const heading = blocks[at - 1];
      const locator = blocks[index + 1];
      const last = locator?.kind === "paragraph" && sourceLocator.test(locator.text) ? index + 1 : index;
      const next = blocks[last + 1];
      if (heading?.kind === "heading" && STORAGE_TOPIC.test(headingText(heading.text))
        && (!next || next.kind === "heading" || next.kind === "thematicBreak")) at--;
      return [{ start: blocks[at].start, end: blocks[last].end, table: block.text }];
    });
    for (const { start, end, table } of transfers.reverse()) {
      if (wikiDocumentBlocks(target.body).some(block => block.kind === "table" && wikiTableKey(block.text) === wikiTableKey(table))) continue;
      const topic = wikiDocumentBlocks(target.body).find(block => block.kind === "heading" && STORAGE_TOPIC.test(headingText(block.text)));
      const title = topic ? headingText(topic.text) : zh ? "存储方案对比" : "Storage comparison";
      const raw = source.body.slice(start, end);
      const text = raw.replace(/^#{1,6}\s+[^\n]+\n+/u, "");
      const body = [source.body.slice(0, start).trimEnd(), source.body.slice(end).trimStart()].filter(Boolean).join("\n\n");
      const destination = putUnderWikiDecisionTopic(target.body, title, text, true);
      if (!destination || !wikiDocumentBlocks(body).some(block => block.kind !== "heading") || !move(source, target, start, end, title)) continue;
      source.body = body;
      target.body = destination;
      moved++;
    }
  }
  return moved;
}

export function rehomeWikiDraftStorageComparisons(chapters: WikiDraftChapter[], zh: boolean) {
  return rehomeStorageComparisons(chapters, zh, (source, target, start, end, subtopic) => {
    const moved = new Set<WikiDraftChapter["paragraphs"][number]>();
    for (const paragraph of source.paragraphs) {
      const text = paragraph.text.trim();
      if (!text) continue;
      const from = source.body.indexOf(text), to = from + text.length;
      if (from < 0 || to <= start || from >= end) continue;
      if (from < start || to > end || from !== source.body.lastIndexOf(text)) return false;
      moved.add(paragraph);
    }
    source.paragraphs = source.paragraphs.filter(paragraph => !moved.has(paragraph));
    target.paragraphs = [...target.paragraphs, ...[...moved].map(paragraph => ({ ...paragraph, subtopic }))];
    return true;
  });
}

export function projectWikiStorageComparisons(sections: FocusSection[], selected: ReadonlySet<string>, zh: boolean) {
  const copies = sections.filter(section => selected.has(section.id) && !section.userEdited && !section.origin && !section.continuationLoose)
    .map(section => ({ ...section }));
  const moved = rehomeStorageComparisons(copies, zh, (source, target, start, end) => {
    const text = source.body.slice(start, end);
    const visibleIn = (body: string, claim: NonNullable<FocusSection["claims"]>[number]) =>
      [claim.text, ...claim.formulations ?? []].some(form => form && body.replace(/\*\*|__/gu, "").includes(form.replace(/\*\*|__/gu, "")));
    const claims = source.claims?.filter(claim => visibleIn(text, claim)) ?? [];
    if (claims.some(claim => claim.checked)) return false;
    const remaining = source.body.slice(0, start) + source.body.slice(end);
    source.claims = source.claims?.filter(claim => !claims.includes(claim) || visibleIn(remaining, claim));
    target.claims = [...target.claims ?? [], ...claims.filter(claim => !target.claims?.includes(claim))];
    target.evidenceIds = [...new Set([...target.evidenceIds, ...claims.flatMap(claim => claim.evidenceIds)])];
    return true;
  });
  if (!moved) return sections;
  const byId = new Map(copies.map(section => [section.id, section]));
  return sections.map(section => byId.get(section.id) ?? section);
}
