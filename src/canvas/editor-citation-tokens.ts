import { WIKI_EVIDENCE_LINK, wikiEvidenceTarget } from "../shared/wiki-evidence-link";

export interface FoldedEditorCitations {
  text: string;
  tokens: ReadonlyMap<string, string>;
  /** Total citation links folded into short tokens. */
  count: number;
}

const escapedPrefix = WIKI_EVIDENCE_LINK.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const evidenceLinkPattern = new RegExp(`(\\]\\()(<)?(${escapedPrefix}[^)\\s>]+)(>?)(\\))`, "gu");
const existingTokenPattern = /\]\((@[a-z0-9_-]+)\)/giu;
const restoreTokenPattern = /(\]\()(@[a-z0-9_-]+)(\))/giu;

function baseTokenForHref(href: string, refCounter: { value: number }): string {
  const target = wikiEvidenceTarget(href);
  if (target) {
    const aliasMatch = /(?:^|:)(m\d+|c\d+m\d+)$/iu.exec(target.id);
    if (aliasMatch) {
      return `@${aliasMatch[1].toLowerCase()}`;
    }
  }
  const index = refCounter.value++;
  return `@ref-${index}`;
}

/**
 * Replaces verbose internal citation links (`#atlas-original-...`) with compact,
 * readable tokens (`@m0059`, `@ref-1`) for distraction-free Markdown editing.
 * Every token maps back 1-to-1 to its exact original link target via `tokens`.
 */
export function foldEditorCitations(markdown: string): FoldedEditorCitations {
  if (!markdown.includes(WIKI_EVIDENCE_LINK)) {
    return { text: markdown, tokens: new Map(), count: 0 };
  }

  const reserved = new Set<string>();
  for (const match of markdown.matchAll(existingTokenPattern)) {
    reserved.add(match[1].toLowerCase());
  }

  const rawToToken = new Map<string, string>();
  const tokenToRaw = new Map<string, string>();
  const refCounter = { value: 1 };
  let count = 0;

  const text = markdown.replace(
    evidenceLinkPattern,
    (_full, open: string, lt: string | undefined, href: string, gt: string | undefined, close: string) => {
      const rawTarget = `${lt ?? ""}${href}${gt ?? ""}`;
      count += 1;
      const existing = rawToToken.get(rawTarget);
      if (existing) {
        return `${open}${existing}${close}`;
      }

      const base = baseTokenForHref(href, refCounter);
      let candidate = base;
      let suffix = 2;
      while (reserved.has(candidate.toLowerCase()) || tokenToRaw.has(candidate)) {
        candidate = `${base}-${suffix++}`;
      }
      rawToToken.set(rawTarget, candidate);
      tokenToRaw.set(candidate, rawTarget);
      return `${open}${candidate}${close}`;
    },
  );

  return { text, tokens: tokenToRaw, count };
}

/**
 * Losslessly restores folded citation tokens (`@m0059`, `@ref-1`) back to their
 * full internal `#atlas-original-...` hrefs before previewing or saving.
 */
export function restoreEditorCitations(markdown: string, tokens: ReadonlyMap<string, string>): string {
  if (!tokens.size || !markdown.includes("](@")) {
    return markdown;
  }
  return markdown.replace(restoreTokenPattern, (full, open: string, token: string, close: string) => {
    const rawTarget = tokens.get(token) ?? tokens.get(token.toLowerCase());
    return rawTarget ? `${open}${rawTarget}${close}` : full;
  });
}
