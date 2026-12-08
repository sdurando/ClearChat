import { ArrowUp, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Quote, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { evidenceVersion } from "../../shared/evidence-identity";
import type { FocusEvidence, FocusSession } from "../../shared/focus-session";
import { pastedMaterial } from "../../shared/source-text-display";
import type { ConversationMessage } from "../../shared/types";
import { readSessionSource } from "../../storage/source-versions";
import { meaningTerms } from "../claim-highlight";
import { evidenceTextRange } from "../evidence-highlight";
import type { EvidencePoint } from "../workspace-evidence-context";
import { SourceMessageContent } from "./SourceMessageContent";
import { WorkspacePaneResize } from "./WorkspacePaneResize";
import "../markdown-evidence-drawer.css";

const PROOF_HIGHLIGHT = "atlas-original-proof";
const MAX_CACHE_ENTRIES = 12;

function extractSalientTokens(text: string): string[] {
  const matches = text.match(/[A-Za-z][A-Za-z0-9._-]{1,}|\d+(?:\.\d+)?(?:[%℃°]|KiB|MiB|ms|px)?/gu) ?? [];
  return [...new Set(matches.map(token => token.toLowerCase()))];
}

function scoreMatchedBlocks(root: HTMLElement, claim: string, label: string): HTMLElement[] {
  const claimTerms = meaningTerms(claim);
  const labelTerms = meaningTerms(label);
  const salient = extractSalientTokens(`${claim} ${label}`);
  const cleanLabel = label.trim().toLowerCase();
  if (!claimTerms.size && !labelTerms.size && !salient.length) return [];

  const candidates = Array.from(root.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, h4, tr, blockquote")).filter(el => {
    const text = el.textContent?.trim() ?? "";
    if (text.length < 4) return false;
    // Prefer atomic leaf blocks rather than wrapping list items/blockquotes that contain sub-paragraphs.
    if (el.tagName === "BLOCKQUOTE" && el.querySelector("p, li")) return false;
    if (el.tagName === "LI" && el.querySelector("li")) return false;
    return true;
  });

  const scored: Array<{ el: HTMLElement; score: number; hits: number; labelHit: boolean }> = [];
  for (const el of candidates) {
    const raw = el.textContent ?? "";
    const lower = raw.toLowerCase();
    const blockTerms = meaningTerms(raw);
    if (!blockTerms.size) continue;

    let weighted = 0;
    let hits = 0;
    for (const term of labelTerms) {
      if (blockTerms.has(term)) {
        weighted += 2.2;
        hits++;
      }
    }
    for (const term of claimTerms) {
      if (!labelTerms.has(term) && blockTerms.has(term)) {
        weighted += 1.0;
        hits++;
      }
    }
    for (const token of salient) {
      if (lower.includes(token)) {
        weighted += 1.8;
        hits++;
      }
    }
    const labelHit = cleanLabel.length >= 2 && lower.includes(cleanLabel);
    if (labelHit) weighted += 3.5;

    if (hits >= 2 || labelHit) {
      const score = weighted / Math.sqrt(blockTerms.size + 4);
      scored.push({ el, score, hits, labelHit });
    }
  }

  if (!scored.length) return [];
  scored.sort((a, b) => b.score - a.score || b.hits - a.hits);
  const best = scored[0];
  if (!best.labelHit && best.score < 0.42) return [];
  const chosen = [best.el];
  const second = scored[1];
  if (second && second.score >= best.score * 0.72 && (second.labelHit || second.hits >= 3) && !best.el.contains(second.el) && !second.el.contains(best.el)) {
    chosen.push(second.el);
  }
  return chosen;
}

function roleLabel(message: ConversationMessage, zh: boolean): string {
  if (message.role === "user") {
    return pastedMaterial(message.content) ? (zh ? "粘贴资料" : "Pasted") : (zh ? "你" : "You");
  }
  if (message.role === "assistant") return "AI";
  if (message.role === "system") return zh ? "系统" : "System";
  return zh ? "工具" : "Tool";
}

function initialWindow(messages: ConversationMessage[], matchIndex: number): { start: number; end: number } {
  if (matchIndex < 0 || !messages.length) return { start: 0, end: -1 };
  const target = messages[matchIndex];
  if (target.role === "assistant" && matchIndex > 0 && messages[matchIndex - 1].role === "user") {
    return { start: matchIndex - 1, end: matchIndex };
  }
  if (target.role === "user" && matchIndex + 1 < messages.length && messages[matchIndex + 1].role === "assistant") {
    return { start: matchIndex, end: matchIndex + 1 };
  }
  return {
    start: Math.max(0, matchIndex - 1),
    end: Math.min(messages.length - 1, matchIndex + 1),
  };
}

export function MarkdownEvidenceDrawer({
  session,
  reference,
  conversationTitle,
  points,
  pointIndex,
  claim,
  zh,
  onPoint,
  onClose,
  onReader,
  readSource = readSessionSource,
}: {
  session: FocusSession;
  reference: FocusEvidence;
  conversationTitle?: string;
  points?: EvidencePoint[];
  pointIndex?: number;
  claim?: string;
  zh: boolean;
  onPoint?: (index: number) => void;
  onClose: () => void;
  onReader?: () => void;
  readSource?: typeof readSessionSource;
}) {
  const point = points && pointIndex !== undefined ? points[pointIndex] : undefined;
  const activeClaim = (point?.claim ?? claim ?? "").trim();
  const activeLabel = point?.citationLabel?.trim() || conversationTitle || reference.title;
  const totalPoints = points?.length ?? 0;

  const siblingPoints = useMemo(() => {
    if (!points || pointIndex === undefined || !point?.blockGroup) return [];
    const siblings = points
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.blockGroup === point.blockGroup);
    return siblings.length > 1 ? siblings : [];
  }, [points, pointIndex, point?.blockGroup]);

  const version = evidenceVersion(session, reference);
  const cacheKey = `${session.id}::${reference.conversationId}::${version ?? "live"}`;
  const sourceCache = useRef(new Map<string, ConversationMessage[]>());

  const [messages, setMessages] = useState<ConversationMessage[]>(() => sourceCache.current.get(cacheKey) ?? []);
  const [loading, setLoading] = useState(() => !sourceCache.current.has(cacheKey));
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [claimExpanded, setClaimExpanded] = useState(false);
  const [windowRange, setWindowRange] = useState<{ key: string; start: number; end: number }>({ key: "", start: 0, end: -1 });
  const [scrolledAway, setScrolledAway] = useState(false);
  const [overlay, setOverlay] = useState(() => window.matchMedia?.("(max-width:940px)").matches ?? false);

  const panelRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const targetCardRef = useRef<HTMLElement>(null);
  const targetBodyRef = useRef<HTMLDivElement>(null);
  const prependedAnchor = useRef<{ element: HTMLElement; top: number } | undefined>();
  const registeredHighlight = useRef<Highlight | undefined>();

  useEffect(() => {
    const workspace = panelRef.current?.closest(".focus-workspace, .focus-preview");
    if (!workspace) return;
    const sync = () => setOverlay(workspace.getBoundingClientRect().width < 940);
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setClaimExpanded(false);
    setScrolledAway(false);
  }, [point?.key, reference.id]);

  useEffect(() => {
    let alive = true;
    setError("");
    const cached = sourceCache.current.get(cacheKey);
    if (cached) {
      setMessages(cached);
      setLoading(false);
      return;
    }
    setLoading(true);
    void readSource(session, reference.conversationId, reference.messageId, version)
      .then(result => {
        if (!alive) return;
        const ordered = [...result].sort((a, b) => a.messageIndex - b.messageIndex);
        sourceCache.current.set(cacheKey, ordered);
        while (sourceCache.current.size > MAX_CACHE_ENTRIES) {
          sourceCache.current.delete(sourceCache.current.keys().next().value!);
        }
        setMessages(ordered);
      })
      .catch(() => {
        if (alive) setError(zh ? "原文读取失败，请重试。" : "Could not load the original conversation.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [cacheKey, session, reference.conversationId, reference.messageId, version, zh, retryCount, readSource]);

  const matchIndex = useMemo(
    () => messages.findIndex(item => item.id === reference.messageId || item.platformMessageId === reference.messageId),
    [messages, reference.messageId],
  );
  const targetMessage = matchIndex >= 0 ? messages[matchIndex] : undefined;
  const windowKey = `${cacheKey}::${reference.messageId}::${point?.key ?? ""}`;

  const effectiveWindow = useMemo(() => {
    if (windowRange.key === windowKey && windowRange.end >= windowRange.start) {
      return { start: windowRange.start, end: windowRange.end };
    }
    return initialWindow(messages, matchIndex);
  }, [windowRange, windowKey, messages, matchIndex]);

  const visibleMessages = useMemo(
    () => (effectiveWindow.end >= effectiveWindow.start ? messages.slice(effectiveWindow.start, effectiveWindow.end + 1) : []),
    [messages, effectiveWindow],
  );

  // Preserve scroll position when prepending earlier messages.
  useLayoutEffect(() => {
    const anchor = prependedAnchor.current;
    if (anchor && bodyRef.current && anchor.element.isConnected) {
      bodyRef.current.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top;
    }
    prependedAnchor.current = undefined;
  }, [effectiveWindow.start]);

  const clearHighlight = () => {
    if (typeof Highlight !== "undefined" && globalThis.CSS?.highlights && registeredHighlight.current) {
      if (CSS.highlights.get(PROOF_HIGHLIGHT) === registeredHighlight.current) {
        CSS.highlights.delete(PROOF_HIGHLIGHT);
      }
      registeredHighlight.current = undefined;
    }
  };

  useEffect(() => clearHighlight, []);

  // Highlight matching text / passages inside the cited message and scroll smoothly to it.
  useEffect(() => {
    const host = bodyRef.current;
    const root = targetBodyRef.current;
    clearHighlight();
    if (root) {
      for (const el of root.querySelectorAll<HTMLElement>("[data-md-ev-hit]")) {
        el.removeAttribute("data-md-ev-hit");
      }
    }
    if (loading || !host || !root || !targetMessage) return;

    const ranges: Range[] = [];
    let scrollTarget: HTMLElement | Range | undefined;
    const leafBlocks = root.querySelectorAll("p, li, tr, blockquote, h1, h2, h3, h4").length;
    const needsPassageHighlight = targetMessage.content.length > 180 || leafBlocks > 1;

    // Tier 1: Exact claim or explicit quote match in the cited message.
    // For short single-paragraph messages, the cited card itself already frames the whole message cleanly.
    const exactCandidates = (activeClaim || activeLabel ? [activeClaim, point?.quote] : [point?.quote, reference.excerpt])
      .filter((value): value is string => Boolean(value && value.trim().length >= 4));
    if (needsPassageHighlight) {
      for (const candidate of exactCandidates) {
        const range = evidenceTextRange(root, candidate.trim());
        if (range) {
          ranges.push(range);
          scrollTarget = range;
          const container = range.startContainer.parentElement?.closest<HTMLElement>("p, li, tr, blockquote, h1, h2, h3, h4");
          if (container && root.contains(container)) container.setAttribute("data-md-ev-hit", "true");
          break;
        }
      }

      // Tier 2: Semantic / lexical passage match for summarized MD bullets in long or multi-paragraph replies.
      if (!ranges.length && (activeClaim || activeLabel)) {
        const matchedBlocks = scoreMatchedBlocks(root, activeClaim, activeLabel);
        for (const block of matchedBlocks) {
          block.setAttribute("data-md-ev-hit", "true");
          const range = root.ownerDocument.createRange();
          range.selectNodeContents(block);
          ranges.push(range);
        }
        if (matchedBlocks[0]) scrollTarget = matchedBlocks[0];
      }
    }

    if (ranges.length && typeof Highlight !== "undefined" && globalThis.CSS?.highlights) {
      const highlight = new Highlight(...ranges);
      CSS.highlights.set(PROOF_HIGHLIGHT, highlight);
      registeredHighlight.current = highlight;
    }

    let userMoved = false;
    const stopAutoScroll = () => { userMoved = true; };
    for (const evt of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      host.addEventListener(evt, stopAutoScroll, { passive: true });
    }

    const scrollToMatch = () => {
      if (userMoved) return;
      const anchor = scrollTarget ?? targetCardRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect?.();
      const hostRect = host.getBoundingClientRect?.();
      if (!rect?.height || !hostRect?.height) return;
      const lead = scrollTarget ? Math.round(hostRect.height * 0.22) : 14;
      host.scrollTop = Math.max(0, host.scrollTop + rect.top - hostRect.top - lead);
    };

    scrollToMatch();
    const frame = requestAnimationFrame(scrollToMatch);

    return () => {
      cancelAnimationFrame(frame);
      for (const evt of ["wheel", "touchstart", "pointerdown", "keydown"]) {
        host.removeEventListener(evt, stopAutoScroll);
      }
      if (root) {
        for (const el of root.querySelectorAll<HTMLElement>("[data-md-ev-hit]")) {
          el.removeAttribute("data-md-ev-hit");
        }
      }
      clearHighlight();
    };
  }, [loading, targetMessage, activeClaim, activeLabel, point?.quote, reference.excerpt, windowKey]);

  const expandBefore = () => {
    if (effectiveWindow.start <= 0) return;
    const firstMsg = bodyRef.current?.querySelector<HTMLElement>("[data-md-msg-id]");
    if (firstMsg) prependedAnchor.current = { element: firstMsg, top: firstMsg.getBoundingClientRect().top };
    setWindowRange({
      key: windowKey,
      start: Math.max(0, effectiveWindow.start - 3),
      end: effectiveWindow.end,
    });
  };

  const expandAfter = () => {
    if (effectiveWindow.end >= messages.length - 1) return;
    setWindowRange({
      key: windowKey,
      start: effectiveWindow.start,
      end: Math.min(messages.length - 1, effectiveWindow.end + 3),
    });
  };

  const jumpBackToHit = () => {
    const host = bodyRef.current;
    const hitEl = targetBodyRef.current?.querySelector<HTMLElement>("[data-md-ev-hit]") ?? targetCardRef.current;
    if (!host || !hitEl) return;
    const rect = hitEl.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    host.scrollTo?.({ top: Math.max(0, host.scrollTop + rect.top - hostRect.top - 24), behavior: "smooth" });
    setScrolledAway(false);
  };

  const positionLabel = point && totalPoints > 1 && pointIndex !== undefined
    ? (zh ? `${pointIndex + 1} / ${totalPoints}` : `${pointIndex + 1} of ${totalPoints}`)
    : (zh ? "原文依据" : "Source");

  const hasEarlier = matchIndex >= 0 && effectiveWindow.start > 0;
  const hasLater = matchIndex >= 0 && effectiveWindow.end >= 0 && effectiveWindow.end < messages.length - 1;

  return (
    <aside
      ref={panelRef}
      className={`md-evidence-drawer${overlay ? " is-overlay" : ""}`}
      role={overlay ? "dialog" : "complementary"}
      aria-modal={overlay || undefined}
      aria-label={zh ? "原文依据" : "Original evidence"}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.altKey && onPoint && pointIndex !== undefined && totalPoints > 1) {
          if (event.key === "ArrowLeft" && pointIndex > 0) {
            event.preventDefault();
            onPoint(pointIndex - 1);
          } else if (event.key === "ArrowRight" && pointIndex < totalPoints - 1) {
            event.preventDefault();
            onPoint(pointIndex + 1);
          }
        }
      }}
    >
      <WorkspacePaneResize enabled={!overlay} zh={zh} />

      <header className="md-ev-head" role="banner">
        <div className="md-ev-head-title">
          <Quote size={14} className="md-ev-head-icon" aria-hidden="true" />
          <strong title={activeLabel}>{activeLabel}</strong>
          <span className="workspace-source-position md-ev-counter" aria-live="polite">{positionLabel}</span>
        </div>
        <div className="md-ev-head-tools">
          {onPoint && pointIndex !== undefined && totalPoints > 1 ? (
            <nav className="md-ev-nav" aria-label={zh ? "结论导航" : "Claim navigation"}>
              <button
                type="button"
                className="md-ev-icon-btn"
                disabled={pointIndex <= 0}
                aria-label={zh ? "上一处依据" : "Previous claim"}
                title={zh ? "上一处依据 (Alt+←)" : "Previous claim (Alt+Left)"}
                onClick={() => onPoint(pointIndex - 1)}
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="md-ev-icon-btn"
                disabled={pointIndex >= totalPoints - 1}
                aria-label={zh ? "下一处依据" : "Next claim"}
                title={zh ? "下一处依据 (Alt+→)" : "Next claim (Alt+Right)"}
                onClick={() => onPoint(pointIndex + 1)}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </nav>
          ) : null}
          {onReader ? (
            <button
              type="button"
              className="md-ev-icon-btn"
              disabled={loading || !targetMessage}
              aria-label={zh ? "在阅读器中打开整段对话" : "Open full conversation in reader"}
              title={zh ? "在阅读器中打开整段对话" : "Open full conversation in reader"}
              onClick={onReader}
            >
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="md-ev-icon-btn"
            aria-label={zh ? "关闭原文面板" : "Close original evidence"}
            title={zh ? "关闭 (Esc)" : "Close (Esc)"}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {activeClaim || siblingPoints.length > 0 ? (
        <div className="md-ev-claim-bar">
          {activeClaim ? (
            <button
              type="button"
              className={`workspace-source-claim-anchor md-ev-claim-btn${claimExpanded ? " is-expanded" : ""}`}
              onClick={() => setClaimExpanded(v => !v)}
              title={claimExpanded ? (zh ? "点击收起" : "Collapse") : (zh ? "点击展开完整正文句" : "Expand full claim")}
            >
              <small>{zh ? "对应正文" : "Document claim"}</small>
              <span>{activeClaim}</span>
            </button>
          ) : null}
          {siblingPoints.length > 0 && onPoint ? (
            <div className="md-ev-siblings" role="group" aria-label={zh ? "同句其他引用" : "Other citations on this claim"}>
              {siblingPoints.map(({ item, idx }) => (
                <button
                  key={item.key}
                  type="button"
                  className="md-ev-sibling-pill"
                  aria-pressed={idx === pointIndex}
                  onClick={() => onPoint(idx)}
                >
                  {item.citationLabel || `${idx + 1}`}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        ref={bodyRef}
        className="md-ev-body"
        tabIndex={0}
        aria-busy={loading}
        onScroll={() => {
          const host = bodyRef.current;
          const card = targetCardRef.current;
          if (!host || !card) return;
          const hostRect = host.getBoundingClientRect();
          const cardRect = card.getBoundingClientRect();
          const away = cardRect.bottom < hostRect.top + 28 || cardRect.top > hostRect.bottom - 28;
          if (away !== scrolledAway) setScrolledAway(away);
        }}
      >
        {loading && !messages.length ? (
          <p className="md-ev-state" role="status">{zh ? "正在读取原对话…" : "Loading original messages…"}</p>
        ) : error ? (
          <div className="md-ev-state is-error" role="alert">
            <p>{error}</p>
            <button type="button" className="md-ev-retry-btn" onClick={() => { sourceCache.current.delete(cacheKey); setRetryCount(c => c + 1); }}>
              {zh ? "重新读取" : "Retry"}
            </button>
          </div>
        ) : !targetMessage ? (
          <div className="md-ev-thread">
            <article className="md-ev-msg is-hit">
              <div className="md-ev-msg-meta">
                <span className="md-ev-hit-badge">{zh ? "历史摘录" : "Saved excerpt"}</span>
                <small>{zh ? "原消息暂不可读取" : "Original message unavailable"}</small>
              </div>
              <div className="md-ev-msg-content">
                <SourceMessageContent content={reference.excerpt} zh={zh} />
              </div>
            </article>
          </div>
        ) : (
          <div className="md-ev-thread">
            {hasEarlier ? (
              <button type="button" className="md-ev-more-btn" onClick={expandBefore}>
                <ChevronUp size={13} aria-hidden="true" />
                <span>{zh ? `展开前文（还有 ${effectiveWindow.start} 条）` : `Show earlier (${effectiveWindow.start} more)`}</span>
              </button>
            ) : null}

            {visibleMessages.map((msg, offset) => {
              const realIdx = effectiveWindow.start + offset;
              const isHit = realIdx === matchIndex;
              const isUser = msg.role === "user";
              return (
                <article
                  key={msg.id}
                  ref={isHit ? targetCardRef : undefined}
                  data-md-msg-id={msg.id}
                  className={`md-ev-msg${isUser ? " is-user" : " is-assistant"}${isHit ? " is-hit" : ""}`}
                  aria-current={isHit ? "location" : undefined}
                >
                  <div className="md-ev-msg-meta">
                    <span className="md-ev-role">{roleLabel(msg, zh)}</span>
                    <span className="md-ev-turn-num">#{realIdx + 1}</span>
                    {isHit ? (
                      <span className="md-ev-hit-badge">{zh ? "当前引用" : "Cited"}</span>
                    ) : (
                      <small>{realIdx < matchIndex ? (zh ? "上文" : "Before") : (zh ? "下文" : "After")}</small>
                    )}
                  </div>
                  <div
                    ref={isHit ? targetBodyRef : undefined}
                    className="md-ev-msg-content"
                    data-source-content={msg.id}
                  >
                    <SourceMessageContent locatable message={msg} zh={zh} />
                  </div>
                </article>
              );
            })}

            {hasLater ? (
              <button type="button" className="md-ev-more-btn" onClick={expandAfter}>
                <ChevronDown size={13} aria-hidden="true" />
                <span>{zh ? `展开后文（还有 ${messages.length - 1 - effectiveWindow.end} 条）` : `Show later (${messages.length - 1 - effectiveWindow.end} more)`}</span>
              </button>
            ) : null}
          </div>
        )}

        {scrolledAway ? (
          <button type="button" className="md-ev-back-hit" onClick={jumpBackToHit}>
            <ArrowUp size={13} aria-hidden="true" />
            <span>{zh ? "回到引用处" : "Back to cited"}</span>
          </button>
        ) : null}
      </div>

      {onReader && targetMessage ? (
        <footer className="md-ev-footer">
          <button type="button" className="md-ev-reader-btn" onClick={onReader}>
            <ArrowUpRight size={14} aria-hidden="true" />
            <span>{zh ? "在阅读器中打开完整对话" : "Open full conversation in reader"}</span>
          </button>
        </footer>
      ) : null}
    </aside>
  );
}
