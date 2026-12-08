import type { FocusEvidence,FocusSection,FocusSession } from "../shared/focus-session";
import { factTextKey } from "../shared/project-fact-state";
import { wikiDocumentBlocks } from "../shared/wiki-document-blocks";

export interface SectionChangeSummary {
  kind: "added" | "substantive" | "polish";
  addedClaims: number;
  removedClaims: number;
  lengthDelta: number;
}

const sameText = (left: FocusSection, right: FocusSection) => left.title === right.title && left.body === right.body && left.kind === right.kind;

const editorialWords = (text: string) => text.replace(/比如|举例来说/gu, "例如")
  .replace(/可以通过/gu, "可通过").replace(/\bfor instance\b/giu, "for example");

const proseKey = (text: string) => wikiDocumentBlocks(text).map(block => {
  if (block.kind === "code") return block.text.replace(/\r\n/gu, "\n");
  return block.text.split(/(\x60+[^\n]*?\x60+)/u).map((part, index) => index % 2 ? part : editorialWords(part.normalize("NFKC"))
    .replace(/^\s*(?:#{1,6}|[-*+]\s|\d+[.)]\s)\s*/gmu, "")
    .replace(/\*\*|__|\s/gu, "")).join("");
}).join("").replace(/([。！？!?])(?=$)/u, "");

const proofIdentity = (ref: FocusEvidence) => JSON.stringify([ref.conversationId, ref.messageId, ref.sourceSignature ?? ref.sourceVersionId, ref.excerpt]);

function sectionFacts(session: FocusSession) {
  const evidence = new Map(session.evidence.map(ref => [ref.id, ref]));
  const bindings = (ids: string[]) => [...new Set(ids.flatMap(id => evidence.has(id) ? [proofIdentity(evidence.get(id)!)] : []))].sort();
  return (section: FocusSection) => ({
    bindings: JSON.stringify(bindings(section.evidenceIds)),
    claims: new Set((section.claims ?? []).filter(claim => !claim.markOnly).map(claim => JSON.stringify([
      factTextKey(editorialWords(claim.text)), claim.holder, Boolean(claim.userDecided), claim.workStatus, claim.scope,
      bindings(claim.evidenceIds), claim.quote.replace(/\s+/gu, " ").trim(),
    ]))),
  });
}

/** Compare saved versions; this does not estimate the executed AI scope. */
export function updatePreview(previous: FocusSession, next: FocusSession) {
  const previousBySection = new Map<string, FocusSession["sections"][number]>(), used = new Set<string>();
  for (const section of next.sections) {
    const candidates = previous.sections.filter(item => !used.has(item.id));
    const byTitle = candidates.filter(item => item.title === section.title && item.kind === section.kind);
    const byText = candidates.filter(item => item.body === section.body && item.kind === section.kind);
    // Generated section-N IDs are ordinals and can shift after a chapter is
    // inserted. Do not compare an unrelated chapter solely by that ID.
    const stable = candidates.find(item => item.id === section.id && (next.wikiContentReview?.basisSessionId === previous.id || !/^section-\d+$/u.test(item.id)));
    const owner = section.wikiOwnerId && candidates.filter(item => item.wikiOwnerId === section.wikiOwnerId);
    const old = stable ?? (owner && owner.length === 1 ? owner[0] : byTitle.length === 1 ? byTitle[0] : byText.length === 1 ? byText[0] : undefined);
    if (old) { used.add(old.id); previousBySection.set(section.id, old); }
  }
  const previousFacts = sectionFacts(previous), nextFacts = sectionFacts(next);
  const changeSummaryBySection = new Map<string, SectionChangeSummary>();
  const changed = next.sections.filter(section => {
    const old = previousBySection.get(section.id), after = nextFacts(section);
    const before = old ? previousFacts(old) : { claims: new Set<string>(), bindings: "" };
    const addedClaims = [...after.claims].filter(claim => !before.claims.has(claim)).length;
    const removedClaims = [...before.claims].filter(claim => !after.claims.has(claim)).length;
    const substantive = addedClaims > 0 || removedClaims > 0 || before.bindings !== after.bindings;
    if (old && sameText(old, section) && !substantive) return false;
    const kind = !old ? "added" : !substantive && old.kind === section.kind
      && proseKey(old.body) === proseKey(section.body) ? "polish" : "substantive";
    changeSummaryBySection.set(section.id, { kind, addedClaims, removedClaims, lengthDelta: section.body.length - (old?.body.length ?? 0) });
    return true;
  });
  const removed = previous.sections.filter(section => !used.has(section.id));
  const unchanged = next.sections.length - changed.length;
  const noteKeys = (session: FocusSession) => [
    ...Object.values(session.sectionNotes ?? {}).filter(note => note.text.trim() && !note.deletedAt).map(note => note.text.trim()),
    ...(session.detachedNotes ?? []).filter(note => !note.deletedAt && note.text.trim()).map(note => note.text.trim()),
    ...(session.notes.trim() ? [session.notes.trim()] : []),
  ];
  // Chapter notes may move into detached notes with a new title after a chapter
  // is replaced. Count the preserved text, including carry-forward wrappers.
  const nextNotes = noteKeys(next);
  const retainedNotes = noteKeys(previous).filter(text => nextNotes.some(nextText => nextText === text || nextText.includes(text))).length;
  const personalCards = (session: FocusSession) => [...session.sections, ...session.sections.flatMap(section => section.understandingPath ?? [])].filter(section => section.origin === "user" || section.userEdited);
  const nextCards = personalCards(next);
  const preservedCards = personalCards(previous).filter(section => nextCards.some(item => item.id === section.id && sameText(item, section))).length;
  return { changed, removed, unchanged, retainedNotes, preservedCards, previousBySection, changeSummaryBySection };
}
