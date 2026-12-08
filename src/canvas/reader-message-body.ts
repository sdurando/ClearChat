import { conversationPlatformGroup } from "../shared/platforms";
import type { ConversationMessage } from "../shared/types";

const userLabel = /^(?:你说|you said)[ \t]*[:：]?[ \t]*/iu;
const geminiLabel = /^gemini[ \t]*(?:说|said)[ \t]*[:：]?$/iu;
const unbold = (text: string) => text.replace(/^(\*\*|__)(.+?)\1(?=[ \t:：]|$)/u, "$2");
const comparableLine = (text: string) => unbold(text.trim()).normalize("NFKC").replace(/\s+/gu, " ");

/** Old Gemini messages may include the page's speaker heading. Return a display
 * offset so the saved message, attachments and source coordinates stay usable. */
export function readerMessageBodyStart(message: Pick<ConversationMessage, "content" | "conversationId" | "role">, platform?: string): number {
  if (conversationPlatformGroup(platform ?? message.conversationId.split(":")[0]) !== "gemini") return 0;
  const first = /^(?:[ \t]*\r?\n)*([^\r\n]+)\r?\n/u.exec(message.content);
  if (!first || /^(?: {4}|\t)/u.test(first[1])) return 0;
  const raw = first[1].trim();
  const heading = unbold(raw.replace(/^#{1,6}[ \t]+/u, "")).trim();
  const start = first[0].length;
  const nextLine = message.content.slice(start).trimStart().split(/\r?\n/u, 1)[0];
  if (!nextLine) return 0;
  if (message.role === "assistant") return geminiLabel.test(heading) ? start : 0;
  if (message.role !== "user" || !userLabel.test(heading)) return 0;
  const repeated = comparableLine(heading.replace(userLabel, ""));
  if (repeated) {
    const body = comparableLine(nextLine);
    if (repeated === body) return start;
    // Some old captures stored a shortened preview of a long question in the speaker heading.
    const prefix = repeated.replace(/\.{3,}$/u, "").trimEnd();
    return raw !== heading && prefix !== repeated && prefix.length >= 24 && body.startsWith(prefix) ? start : 0;
  }
  return raw !== heading ? start : 0;
}
