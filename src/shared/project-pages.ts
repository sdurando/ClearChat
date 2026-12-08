import type { AgentDraftMetrics, AgentDraftWarning, AgentFailure, AgentSourceSnapshot, AgentUpdateProgress, LocalAgent } from "./agent-update";
import type { FocusEvidence } from "./focus-session";

export const PROJECT_PAGE_SIGNAL = "specleaf-project-page-changed";
export const PROJECT_PAGE_KINDS = ["auto", "study", "architecture", "comparison", "timeline", "gallery"] as const;
export const PROJECT_PAGE_DEMO_LIMIT = 24_000;
export const PROJECT_PAGE_PREVIEW_LIMIT = 400_000;
export type ProjectPageKind = typeof PROJECT_PAGE_KINDS[number];

type Cited = { cite?: string[] };
type Section = { id: string; heading: string };
export type ProjectPageSection = Section & (
  | { type: "steps"; intro?: string; steps: Array<Cited & { title: string; body: string; hint?: string }> }
  | { type: "cards"; items: Array<Cited & { title: string; badge?: string; body: string; details?: string }> }
  | { type: "table"; columns: string[]; rows: Array<Cited & { cells: string[]; highlight?: boolean }> }
  | { type: "quiz"; questions: Array<Cited & { prompt: string; options?: string[]; answer: string; explanation: string }> }
  | { type: "timeline"; items: Array<Cited & { stage: string; title: string; body: string; status?: "done" | "active" | "todo" }> }
  | (Cited & { type: "prose"; body: string })
);

export interface ProjectPageSpec {
  version: 1;
  kind: Exclude<ProjectPageKind, "auto">;
  title: string;
  subtitle: string;
  summary: string;
  sections: ProjectPageSection[];
  interactiveDemo?: { title: string; caption?: string; html: string; script?: string };
}

export interface ProjectPage {
  id: string;
  projectId: string;
  title: string;
  kind: ProjectPageSpec["kind"] | "custom";
  version: number;
  previousId?: string;
  spec?: ProjectPageSpec;
  /** Original workspace HTML, or the compiled offline version of a legacy page. */
  html: string;
  origin?: "workspace" | "legacy";
  filename?: string;
  sourceMtime?: number;
  contentHash?: string;
  sourceMode: "project_doc" | "conversations";
  sourceIds: string[];
  covered: AgentSourceSnapshot[];
  handoffId?: string;
  /** IDs are aliases in this page's version history. Source versions pin the quoted text. */
  evidence: FocusEvidence[];
  warnings?: AgentDraftWarning[];
  agent?: LocalAgent;
  metrics?: AgentDraftMetrics;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectPageRun {
  id: string;
  pageId?: string;
  mode: "create" | "update" | "refine";
  agent: LocalAgent;
  status: "running" | "failed" | "idle";
  progress?: AgentUpdateProgress;
  failure?: AgentFailure;
  failureDetail?: string;
  updatedAt: number;
}

export type ProjectPageMessage =
  | { type: "ATLAS_PAGE_GENERATE"; projectId: string; agent: LocalAgent; sourceMode: ProjectPage["sourceMode"]; sourceIds: string[]; kind?: ProjectPageKind; instruction?: string }
  | { type: "ATLAS_PAGE_UPDATE"; projectId: string; pageId: string; agent: LocalAgent; mode: "incremental" | "refine"; instruction?: string }
  | { type: "ATLAS_PAGE_CANCEL"; projectId: string }
  | { type: "ATLAS_PAGE_DELETE"; projectId: string; pageId: string };

export type ProjectPageReply = { ok: true } | {
  ok: false; code: "invalid_request" | "project_missing" | "page_missing" | "source_scope" | "busy";
};

export type ProjectPagePreviewEvent =
  | { type: "specleaf-cite"; alias: string }
  | { type: "specleaf-page-error"; message: string };
export type ProjectPageThemeMessage = { type: "specleaf-theme"; theme: "light" | "dark" };
export interface ProjectPageSignal { projectId: string; updatedAt: number; nonce: string }

export function projectPageCitedItems(section: ProjectPageSection): Cited[] {
  switch (section.type) {
    case "steps": return section.steps;
    case "cards":
    case "timeline": return section.items;
    case "table": return section.rows;
    case "quiz": return section.questions;
    case "prose": return [section];
  }
}

type Fields = Record<string, unknown>;
type Checks = Record<string, (value: unknown) => boolean>;
const record = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string";
const named = (value: unknown): value is string => text(value) && !!value.trim();
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const optional = (check: (value: unknown) => boolean) => (value: unknown) => value === undefined || check(value);
const list = (check: (value: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(check);
const fields = (value: unknown, checks: Checks) => record(value) &&
  Object.keys(value).every(key => Object.hasOwn(checks, key)) &&
  Object.entries(checks).every(([key, check]) => check(Object.hasOwn(value, key) ? value[key] : undefined));
const cited = { cite: optional(value => Array.isArray(value) && value.every(alias => typeof alias === "string" && /^m\d{4,12}$/u.test(alias))) };
const entry = (checks: Checks) => list(value => fields(value, { ...cited, ...checks }));

function isProjectPageSection(value: unknown) {
  if (!record(value)) return false;
  const common = { id: named, heading: named, type: () => true };
  switch (value.type) {
    case "steps": return fields(value, { ...common, intro: optional(text), steps: entry({ title: named, body: text, hint: optional(text) }) });
    case "cards": return fields(value, { ...common, items: entry({ title: named, body: text, badge: optional(text), details: optional(text) }) });
    case "timeline": return fields(value, { ...common, items: entry({ title: named, body: text, stage: named,
      status: optional(status => status === "done" || status === "active" || status === "todo") }) });
    case "table": {
      const columns = value.columns;
      return Array.isArray(columns) && fields(value, { ...common, columns: list(named),
        rows: entry({ cells: cells => strings(cells) && cells.length === columns.length, highlight: optional(flag => typeof flag === "boolean") }) });
    }
    case "quiz": return fields(value, { ...common, questions: list(question => fields(question, {
      ...cited, prompt: named, answer: named, explanation: text, options: optional(list(named)),
    }) && record(question) && (!Array.isArray(question.options) ||
      new Set(question.options).size === question.options.length && question.options.includes(question.answer))) });
    case "prose": return fields(value, { ...common, ...cited, body: text });
    default: return false;
  }
}

function isProjectPageDemo(value: unknown) {
  return fields(value, { title: named, caption: optional(text), html: named, script: optional(text) }) &&
    record(value) && [value.title, value.caption, value.html, value.script].reduce<number>((length, part) =>
      length + (typeof part === "string" ? part.length : 0), 0) <= PROJECT_PAGE_DEMO_LIMIT;
}

export function parseProjectPageSpec(output: string): ProjectPageSpec | undefined {
  const trimmed = output.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  try {
    const value: unknown = JSON.parse(fenced?.[1] ?? trimmed);
    if (!fields(value, {
      version: version => version === 1,
      kind: kind => PROJECT_PAGE_KINDS.some(candidate => candidate !== "auto" && candidate === kind),
      title: named, subtitle: text, summary: text, sections: list(isProjectPageSection), interactiveDemo: optional(isProjectPageDemo),
    })) return;
    const spec = value as ProjectPageSpec;
    if (new Set(spec.sections.map(section => section.id)).size === spec.sections.length) return spec;
  } catch { /* Invalid JSON is handled as an unsuccessful draft. */ }
}
