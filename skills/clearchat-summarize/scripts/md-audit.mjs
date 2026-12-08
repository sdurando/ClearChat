import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const LONG_ASSISTANT_CHARS = 1500;
const GAP_MIN_EXCHANGES = 5;
const LONG_PARAGRAPH_CHARS = 350;
const DEFAULT_DOC = "项目进展.md";

const markdownImageRe = /!\[(?:\\.|[^\]\\])*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\s*\)/g;
const convCiteRe = /\]\(\s*(?:<)?conversations\/([^)#\s>]+)#(m\d{4,12})(?:>)?\s*(?:"[^"\n]*")?\)/g;

function fail(message) {
  throw new Error(message);
}

function requireValue(ok, message) {
  if (!ok) fail(message);
}

function stripPrivateTokens(text) {
  return String(text ?? "")
    .replace(/\uE200[a-z]+(?:\uE202[^\uE200\uE201\n]*)?\uE201/gi, "")
    .replace(/[\uE200-\uE203]/g, "");
}

function cleanLinePreview(body, images) {
  const lines = stripPrivateTokens(body).split("\n");
  let inFence = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;
    const withoutImg = line.replace(markdownImageRe, "").trim();
    if (!withoutImg) continue;
    const plain = withoutImg
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*`]/g, "")
      .trim();
    if (plain) {
      const units = Array.from(plain);
      return units.length > 96 ? units.slice(0, 95).join("") + "…" : plain;
    }
  }
  return images.length ? "(仅图片，无文字)" : "";
}

function analyzeTurnBody(body) {
  const images = [...body.matchAll(markdownImageRe)].map(m => m[1] ?? m[2]).filter(Boolean);
  const headings = [];
  let tableCount = 0;
  let urlCount = 0;
  let inFence = false;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = /^(#{1,3})\s+(.+?)(?:\s+#+)?$/.exec(line);
    if (h) {
      const title = stripPrivateTokens(h[2]).replace(/[*`]/g, "").trim();
      if (title && headings.length < 8) headings.push(title);
    }
    if (/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line)) tableCount++;
    const urls = line.match(/https?:\/\/[^\s<>)]+/gi);
    if (urls) urlCount += urls.length;
  }
  const chars = stripPrivateTokens(body).trim().length;
  const preview = cleanLinePreview(body, images);
  return { chars, images, headings, tableCount, urlCount, preview };
}

async function loadWorkspace() {
  const rawState = await readFile("state.json", "utf8");
  const state = JSON.parse(rawState.replace(/^\uFEFF/, ""));
  requireValue(typeof state?.projectId === "string" && state.projectId.trim(), "Missing projectId in state.json");
  requireValue(/^<!-- chatatlas-handoff:v1 [\w-]{1,80} -->$/u.test(state.handoffMarker ?? ""), "Invalid handoffMarker in state.json");
  requireValue(Array.isArray(state.conversations), "Missing conversations list in state.json");

  const conversations = [];
  const aliasIndex = new Map();

  for (const entry of state.conversations) {
    const filename = entry?.filename;
    requireValue(typeof filename === "string" && !/[\\/:]/.test(filename) && filename.endsWith(".md"),
      "Invalid conversation filename: " + String(filename));
    const added = new Set(Array.isArray(entry.added) ? entry.added : []);
    const edited = new Set(Array.isArray(entry.edited) ? entry.edited : []);
    const raw = await readFile(path.join("conversations", filename), "utf8");
    const parts = raw.replace(/\r\n/g, "\n").split(/^### (m\d{4,12})\n\n/gm);
    const turns = [];
    for (let i = 1; i < parts.length; i += 2) {
      const alias = parts[i];
      const [roleLine, ...lines] = parts[i + 1].trimEnd().split("\n");
      const role = (roleLine || "").trim();
      const body = lines.filter(line => line.startsWith("> ")).map(line => line.slice(2)).join("\n");
      const stats = analyzeTurnBody(body);
      const turn = {
        alias,
        role,
        ...stats,
        added: added.has(alias),
        edited: edited.has(alias),
      };
      turns.push(turn);
      aliasIndex.set(`${filename}#${alias}`, turn);
    }

    // Group chronological turns into Q&A exchanges anchored on each user turn.
    const exchanges = [];
    let current = null;
    for (const turn of turns) {
      if (turn.role === "user") {
        current = { user: turn, turns: [turn] };
        exchanges.push(current);
      } else if (current) {
        current.turns.push(turn);
      } else {
        current = { user: null, turns: [turn] };
        exchanges.push(current);
      }
    }

    conversations.push({
      filename,
      turns,
      exchanges,
      addedCount: added.size,
      editedCount: edited.size,
    });
  }

  return { state, conversations, aliasIndex };
}

function buildScanReport(state, conversations) {
  let totalTurns = 0;
  let userTurns = 0;
  let imageTurns = 0;
  let added = 0;
  let edited = 0;

  const convReports = conversations.map(conv => {
    totalTurns += conv.turns.length;
    added += conv.addedCount;
    edited += conv.editedCount;
    const uCount = conv.turns.filter(t => t.role === "user").length;
    const imgCount = conv.turns.filter(t => t.images.length > 0).length;
    userTurns += uCount;
    imageTurns += imgCount;

    const entries = [];
    for (const turn of conv.turns) {
      const include = turn.role === "user"
        || turn.images.length > 0
        || (turn.role === "assistant" && (turn.chars >= LONG_ASSISTANT_CHARS || turn.tableCount > 0 || turn.edited));
      if (!include) continue;
      entries.push({
        alias: turn.alias,
        role: turn.role,
        chars: turn.chars,
        delta: turn.edited ? "edited" : turn.added ? "added" : null,
        images: turn.images,
        headings: turn.role === "assistant" ? turn.headings : [],
        tableCount: turn.tableCount,
        urlCount: turn.urlCount,
        preview: turn.preview,
      });
    }

    return {
      filename: conv.filename,
      totalTurns: conv.turns.length,
      userTurns: uCount,
      imageTurns: imgCount,
      addedCount: conv.addedCount,
      editedCount: conv.editedCount,
      entries,
    };
  });

  return {
    ok: true,
    mode: "scan",
    projectId: state.projectId,
    title: state.title || "",
    totalTurns,
    userTurns,
    imageTurns,
    delta: { added, edited },
    conversations: convReports,
  };
}

function formatScanText(report) {
  const lines = [];
  lines.push(`# ClearChat Scan${report.title ? " · " + report.title : ""}`);
  lines.push(
    `Conversations: ${report.conversations.length} | Turns: ${report.totalTurns} | ` +
    `User: ${report.userTurns} | Images: ${report.imageTurns} | ` +
    `Delta: +${report.delta.added} added, ${report.delta.edited} edited`,
  );
  for (const conv of report.conversations) {
    lines.push("");
    lines.push(`## ${conv.filename} (${conv.totalTurns} turns, ${conv.userTurns} user, ${conv.imageTurns} with images)`);
    for (const e of conv.entries) {
      const tags = [];
      if (e.delta === "added") tags.push("NEW");
      if (e.delta === "edited") tags.push("EDITED");
      if (e.images.length) tags.push(`IMG:${e.images.length}`);
      if (e.tableCount) tags.push(`TBL:${e.tableCount}`);
      if (e.urlCount) tags.push(`URL:${e.urlCount}`);
      const tagStr = tags.length ? ` [${tags.join(" ")}]` : "";
      const prefix = e.role === "user" ? "-" : "  ->";
      const detail = e.role === "assistant" && e.headings.length
        ? `headings: ${e.headings.join(" | ")}`
        : e.preview;
      lines.push(`${prefix} ${e.alias} [${e.role}] (${e.chars}c)${tagStr} ${detail}`);
      if (e.images.length) {
        lines.push(`     images: ${e.images.join(", ")}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

function proseLength(line) {
  // Strip citation links and markdown wrappers so citation URLs do not inflate readable length.
  return line
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*`~]/g, "")
    .trim().length;
}

function detectLongParagraphs(rawDoc) {
  const lines = rawDoc.replace(/\r\n?/g, "\n").split("\n");
  const hits = [];
  let inFence = false;
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;
    if (/^#{1,6}\s/.test(trimmed) || /^\|/.test(trimmed)) continue;
    const len = proseLength(trimmed);
    if (len > LONG_PARAGRAPH_CHARS) {
      hits.push({ line: idx + 1, chars: len });
    }
  }
  return hits;
}

async function runCheck(state, conversations, aliasIndex, targetFile) {
  requireValue(typeof targetFile === "string" && targetFile.trim() && !/[\\/:]/.test(targetFile) && targetFile.endsWith(".md"),
    "Invalid Markdown target filename: " + String(targetFile));
  const raw = await readFile(targetFile, "utf8");
  const normalized = raw.replace(/\r\n?/g, "\n");
  const errors = [];
  const warnings = [];

  // 1. Validate handoffMarker presence, uniqueness, and final non-empty line position
  const marker = state.handoffMarker;
  const occurrences = normalized.split(marker).length - 1;
  const nonEmptyLines = normalized.split("\n").map(l => l.trim()).filter(Boolean);
  if (occurrences === 0) {
    errors.push("Missing state.json handoffMarker at the end of " + targetFile);
  } else if (occurrences > 1) {
    errors.push(`Duplicate handoffMarker found (${occurrences} times) in ${targetFile}`);
  } else if (nonEmptyLines.at(-1) !== marker) {
    errors.push("handoffMarker must be placed alone on the final non-empty line");
  }
  const contentWithoutMarker = normalized.replaceAll(marker, "").trim();
  if (!contentWithoutMarker) {
    errors.push("Document has no content beyond handoffMarker");
  }

  // 2. Extract and validate all conversation citations
  const citedKeys = new Set();
  let citationCount = 0;
  const brokenCitations = [];
  for (const match of normalized.matchAll(convCiteRe)) {
    citationCount++;
    let decodedFile = match[1];
    try { decodedFile = decodeURIComponent(match[1]); } catch { /* keep raw */ }
    const alias = match[2];
    const key = `${decodedFile}#${alias}`;
    if (!aliasIndex.has(key)) {
      brokenCitations.push(`conversations/${decodedFile}#${alias}`);
    } else {
      citedKeys.add(key);
    }
  }
  if (brokenCitations.length) {
    const uniqueBroken = [...new Set(brokenCitations)];
    errors.push(`Broken citation(s) (${uniqueBroken.length}): ${uniqueBroken.slice(0, 8).join(", ")}`);
  }
  if (citationCount === 0 && contentWithoutMarker) {
    warnings.push("Document has no conversation citations (conversations/<file>.md#mXXXX)");
  }

  // 3. Exchange-level coverage gaps & uncovered images & uncovered deltas
  let totalExchanges = 0;
  let coveredExchanges = 0;
  let totalDeltaExchanges = 0;
  let uncoveredDeltaExchanges = 0;
  const coverageGaps = [];
  const uncoveredImages = [];
  const uncoveredDeltaSamples = [];

  for (const conv of conversations) {
    let run = [];
    const flushGap = () => {
      if (run.length >= GAP_MIN_EXCHANGES) {
        const first = run[0].user?.alias || run[0].turns[0].alias;
        const last = run.at(-1).user?.alias || run.at(-1).turns[0].alias;
        coverageGaps.push({
          filename: conv.filename,
          from: first,
          to: last,
          count: run.length,
          samples: run.slice(0, 3).map(ex => ({
            alias: ex.user?.alias || ex.turns[0].alias,
            preview: ex.user?.preview || ex.turns[0].preview,
          })),
        });
      }
      run = [];
    };

    for (const ex of conv.exchanges) {
      totalExchanges++;
      const isCovered = ex.turns.some(t => citedKeys.has(`${conv.filename}#${t.alias}`));
      const hasDelta = ex.turns.some(t => t.added || t.edited);
      if (hasDelta) totalDeltaExchanges++;
      if (isCovered) {
        coveredExchanges++;
        flushGap();
      } else {
        if (ex.user) run.push(ex);
        if (hasDelta) {
          uncoveredDeltaExchanges++;
          if (uncoveredDeltaSamples.length < 6) {
            uncoveredDeltaSamples.push(ex.user?.alias || ex.turns[0].alias);
          }
        }
        for (const t of ex.turns) {
          if (t.images.length) {
            uncoveredImages.push({
              filename: conv.filename,
              alias: t.alias,
              role: t.role,
              imageCount: t.images.length,
              preview: t.preview,
            });
          }
        }
      }
    }
    flushGap();
  }

  for (const gap of coverageGaps) {
    const sampleText = gap.samples.map(s => `${s.alias}「${s.preview.slice(0, 28)}」`).join(" / ");
    warnings.push(
      `Uncovered discussion span in ${gap.filename}: ${gap.from}-${gap.to} ` +
      `(${gap.count} consecutive user turns uncited: ${sampleText})`,
    );
  }
  if (uncoveredImages.length) {
    const list = uncoveredImages.slice(0, 8).map(x => `${x.alias}(${x.imageCount}图)`).join(", ");
    warnings.push(`Uncovered image turn(s) (${uncoveredImages.length}): ${list}`);
  }
  if (totalDeltaExchanges > 0 && uncoveredDeltaExchanges > 0 && (uncoveredDeltaExchanges >= 3 || uncoveredDeltaExchanges / totalDeltaExchanges > 0.5)) {
    warnings.push(
      `Uncovered delta exchanges (${uncoveredDeltaExchanges}/${totalDeltaExchanges}): ${uncoveredDeltaSamples.join(", ")}`,
    );
  }

  // 4. Readability wall-of-text check
  const longParagraphs = detectLongParagraphs(normalized);
  if (longParagraphs.length) {
    const detail = longParagraphs.slice(0, 6).map(p => `L${p.line}(${p.chars}字)`).join(", ");
    warnings.push(`Long text block(s) > ${LONG_PARAGRAPH_CHARS} chars without break: ${detail}`);
  }

  return {
    ok: errors.length === 0,
    mode: "check",
    file: targetFile,
    citations: citationCount,
    uniqueAliases: citedKeys.size,
    coveredExchanges,
    totalExchanges,
    coverageGaps,
    uncoveredImages,
    longParagraphs,
    errors,
    warnings,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const wantScan = args.includes("--scan");
  const wantCheck = args.includes("--check");
  const wantJson = args.includes("--json");
  const positional = args.filter(arg => !arg.startsWith("--"));

  if ((wantScan && wantCheck) || (!wantScan && !wantCheck)) {
    fail("Usage (from project directory): node md-audit.mjs --scan [--json] | --check [项目进展.md]");
  }

  const { state, conversations, aliasIndex } = await loadWorkspace();

  if (wantScan) {
    const report = buildScanReport(state, conversations);
    process.stdout.write(wantJson ? JSON.stringify(report, null, 2) + "\n" : formatScanText(report));
    return;
  }

  const targetFile = positional[0] || DEFAULT_DOC;
  const report = await runCheck(state, conversations, aliasIndex, targetFile);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.ok) process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write((error?.message || String(error)) + "\n");
  process.exitCode = 1;
});
