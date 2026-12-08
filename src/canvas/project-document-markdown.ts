import { AGENT_DOCUMENT_ID_PREFIX } from "../shared/agent-markdown";
import type { FocusSession } from "../shared/focus-session";

export function projectDocumentBlocks(session: FocusSession) {
  const ranks = new Map((session.wikiOrder ?? []).map((id, index) => [id, index]));
  return [...session.sections].sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity)).map(section => {
    const title = (section.wikiDisplayTitle || section.title).replace(/\s+/gu, " ").trim();
    const body = section.id.startsWith(AGENT_DOCUMENT_ID_PREFIX) ? section.body : [`## ${title}`, section.body].join("\n\n");
    return { section, body };
  });
}
