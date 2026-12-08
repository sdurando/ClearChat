import type { ConversationMessage } from "../../shared/types";
import { memo } from "react";
import { messagePresentation } from "../../shared/message-ui";
import { readerMessageBodyStart } from "../reader-message-body";
import { ReaderMarkdown } from "./ReaderConversation";
import { ReaderPlatformUI } from "./ReaderPlatformUI";

/** The reader's original-message renderer, also used by previews and evidence. */
export const SourceMessageContent = memo(function SourceMessageContent({ content, message, zh, sourceUrl, locatable = false }: { content?: string; message?: ConversationMessage; zh: boolean; sourceUrl?: string; locatable?: boolean }) {
  const start = message && content === undefined ? readerMessageBodyStart(message) : 0;
  const body = content ?? message?.content.slice(start) ?? "";
  return <div className="source-message-content conversation-answer-markdown">{messagePresentation(body, message?.uiParts, message?.role === "user", true).map((part, index) => part.kind === "text"
    ? <ReaderMarkdown key={index} content={part.text} sourceStart={start + (part.sourceStart ?? 0)} zh={zh} literalWidgets={message?.role === "user"} literalCode={locatable} />
    : <ReaderPlatformUI key={index} raw={part.raw} fallbackText={part.fallbackText} truncated={part.truncated} sourceUrl={sourceUrl} zh={zh} />)}</div>;
});
