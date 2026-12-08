export interface QuestionText { head: string; body: string }
export interface QuestionMatch { id: string; inQuestion: boolean; snippet?: string }

const fold = (text: string) => text.toLocaleLowerCase().normalize("NFKC");

export function questionSearchTerms(query: string): string[] {
  return [...new Set(fold(query).split(/\s+/u).filter(Boolean))];
}

export function matchesTerms(text: string, terms: readonly string[]): boolean {
  const folded = fold(text);
  return terms.every(term => folded.includes(term));
}

function snippetOf(body: string, terms: readonly string[]): string | undefined {
  const plain = body.replace(/```[^\n]*\n?/gu, " ").replace(/[*_#>`|]+/gu, " ").replace(/\s+/gu, " ").trim();
  const folded = fold(plain);
  let first = Infinity;
  for (const term of terms) {
    const index = folded.indexOf(term);
    if (index >= 0) first = Math.min(first, index);
  }
  if (!Number.isFinite(first)) return undefined;
  const start = Math.max(0, first - 14);
  const end = Math.min(plain.length, start + 48);
  return `${start ? "…" : ""}${plain.slice(start, end).trim()}${end < plain.length ? "…" : ""}`;
}

function countHits(text: string, terms: readonly string[]): number {
  let count = 0;
  for (const term of terms) {
    if (!term) continue;
    for (let index = text.indexOf(term); index !== -1; index = text.indexOf(term, index + term.length)) {
      count++;
    }
  }
  return count;
}

/** Question matches stay in reading order. Answer matches rank by mention count. */
export function rankQuestionMatches(
  ids: readonly string[],
  texts: ReadonlyMap<string, QuestionText>,
  query: string | readonly string[],
): QuestionMatch[] {
  const terms = typeof query === "string" ? questionSearchTerms(query) : query;
  if (!terms.length) return ids.map(id => ({ id, inQuestion: true }));

  const asked: QuestionMatch[] = [];
  const answered: Array<{ match: QuestionMatch; score: number }> = [];

  for (const id of ids) {
    const text = texts.get(id);
    if (!text) continue;
    const head = fold(text.head);
    const missing = terms.filter(term => !head.includes(term));
    if (!missing.length) {
      asked.push({ id, inQuestion: true });
      continue;
    }
    const body = fold(text.body);
    if (!missing.every(term => body.includes(term))) continue;

    answered.push({
      match: { id, inQuestion: false, snippet: snippetOf(text.body, missing) },
      score: countHits(body, terms),
    });
  }

  answered.sort((a, b) => b.score - a.score);
  return [...asked, ...answered.map(({ match }) => match)];
}
