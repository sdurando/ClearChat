import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const stdioPrompt = "Follow the request supplied on standard input.";
const attachedPrompt = "Complete the request in the attached text file.";
const text = (args, { prompt }) => ({ args, input: prompt });
const assistantText = event => Array.isArray(event.message?.content)
  ? event.message.content.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n\n") : undefined;

async function claudeSummary(context) {
  const path = join(context.scratch, "mcp.json");
  await writeFile(path, '{"mcpServers":{}}', { mode: 0o600 });
  const stream = context.progress;
  return { ...text(["-p", "--safe-mode", "--no-chrome", "--tools", "", "--disallowedTools", "mcp__*", "--strict-mcp-config", "--mcp-config", path,
    "--no-session-persistence", "--output-format", stream ? "stream-json" : "text", ...(stream ? ["--verbose", "--include-partial-messages"] : [])], context),
    stream, expectFinal: stream };
}

async function geminiLaunch(context, code) {
  const original = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? (process.platform === "win32"
    ? join(process.env.ProgramData ?? "C:\\ProgramData", "gemini-cli", "settings.json")
    : process.platform === "darwin" ? "/Library/Application Support/GeminiCli/settings.json" : "/etc/gemini-cli/settings.json");
  const existing = await (async () => {
    const info = await stat(original);
    if (!info.isFile() || info.size > 1024 * 1024) throw Error("agent_failed");
    return JSON.parse((await readFile(original, "utf8")).replace(/^\uFEFF/u, ""));
  })().catch(error => { if (error.code === "ENOENT") return {}; throw error; });
  const path = join(context.scratch, "gemini-settings.json");
  const readTools = ["read_file", "list_directory", "glob", "grep_search"];
  const editingTools = ["replace", "write_file"];
  const excluded = ["run_shell_command", "web_fetch", "google_web_search", "activate_skill", "delegate_to_agent", "save_memory", "write_todos", "ask_user", "get_internal_docs"];
  await writeFile(path, JSON.stringify({ ...existing,
    tools: { ...existing.tools, discoveryCommand: "", callCommand: "", core: code ? [...readTools, ...editingTools] : ["specleaf_no_tools"],
      exclude: [...new Set([...(existing.tools?.exclude ?? []), ...excluded, ...(code ? [] : [...readTools, ...editingTools])])] },
    hooksConfig: { ...existing.hooksConfig, enabled: false }, skills: { ...existing.skills, enabled: false },
    admin: { ...existing.admin, extensions: { ...existing.admin?.extensions, enabled: false }, mcp: { ...existing.admin?.mcp, enabled: false } },
  }), { mode: 0o600 });
  const stream = code || context.progress;
  return { args: ["-p", stdioPrompt, "--approval-mode", code ? "auto_edit" : "plan", "--output-format", stream ? "stream-json" : "json"],
    input: context.prompt, env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: path }, stream, expectFinal: !code && stream };
}

async function opencodeLaunch(context, code) {
  const { command, prefix } = context.program;
  const version = await exec(command, [...prefix, "--version"], { cwd: context.scratch, timeout: 2500, maxBuffer: 8192, windowsHide: true });
  const major = Number(/(?:^|\s)v?(\d+)\.\d+\.\d+/u.exec(version.stdout)?.[1]);
  if (major !== 1 && major !== 2) throw Error("agent_failed");
  const path = join(context.scratch, "prompt.txt");
  await writeFile(path, context.prompt, { mode: 0o600 });
  const allowed = code ? ["read", "edit", "glob", "grep", "list"] : [];
  const permissions = [{ action: "*", resource: "*", effect: "deny" },
    ...allowed.map(action => ({ action, resource: "*", effect: "allow" })), { action: "external_directory", resource: "*", effect: "deny" }];
  const permission = { "*": "deny", ...Object.fromEntries(allowed.map(tool => [tool, "allow"])), external_directory: "deny" };
  const agent = major === 1 ? "specleaf" : `specleaf-${randomUUID()}`;
  const config = major === 1
    ? { share: "disabled", autoupdate: false, permission, agent: { [agent]: { mode: "primary", permission } } }
    : { automations: false, permissions, agents: { [agent]: { mode: "primary", permissions } } };
  // OpenCode 2 reads its server policy from the config directory, not the V1 inline override.
  if (major === 2) await writeFile(join(context.scratch, "opencode.json"), JSON.stringify(config), { mode: 0o600 });
  const configEnv = major === 1 ? { OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_PERMISSION: JSON.stringify(permission) }
    : { OPENCODE_CONFIG_DIR: context.scratch, OPENCODE_CONFIG_CONTENT: "", OPENCODE_PERMISSION: "" };
  return { args: ["run", ...(major === 1 ? ["--pure"] : []), "--format", "json", "--agent", agent, "--file", path, "--", attachedPrompt], stream: true,
    env: { PWD: context.cwd, ...configEnv,
      OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_DISABLE_PLUGINS: "true", OPENCODE_DISABLE_EXTERNAL_SKILLS: "true", OPENCODE_AUTO_SHARE: "false" } };
}

async function cursorCapabilities(program) {
  let help = "";
  try {
    const result = await exec(program.command, [...program.prefix, "--help"], { timeout: 1800, maxBuffer: 64 * 1024, windowsHide: true });
    help = result.stdout + result.stderr;
  } catch { /* A launcher may exist without a working headless command. */ }
  const headless = ["--print", "--workspace", "--sandbox", "--output-format"].every(flag => help.includes(flag));
  return { supportsSummarize: headless && help.includes("--mode") && help.includes("json"), supportsCodeTask: headless && help.includes("stream-json") };
}

async function cursorLaunch(context, code) {
  const profile = { version: 1, editor: { vimMode: false }, sandbox: { readBoundary: "workspace" },
    permissions: { allow: [], deny: ["Shell(*)", "Mcp(*:*)", "WebFetch(*)", ...(code ? [] : ["Write(**)"])] } };
  await writeFile(join(context.scratch, "cli-config.json"), JSON.stringify(profile), { mode: 0o600 });
  const path = code ? join(context.cwd, `.sl-${randomUUID().slice(0, 8)}.txt`) : join(context.scratch, "prompt.txt");
  await writeFile(path, context.prompt, { flag: "wx", mode: 0o600 });
  const stream = code || context.progress && context.capabilities?.supportsCodeTask;
  return { args: ["--print", "--sandbox", "enabled", "--workspace", context.cwd, ...(code ? [] : ["--mode", "ask"]),
    "--output-format", stream ? "stream-json" : "json", "--", `Read ${basename(path)} and complete the request in it.`],
    stream, expectFinal: !code && stream, env: { CURSOR_CONFIG_DIR: context.scratch }, ...(code && { cleanup: () => unlink(path).catch(() => undefined) }) };
}

function cursorEvent(event) {
  if (event.type === "system" && event.subtype === "init") return { threadId: event.session_id, step: "working" };
  if (event.type === "tool_call") return { step: event.tool_call?.writeToolCall || event.tool_call?.editToolCall ? "editing" : "reading" };
  if (event.type === "result") return event.is_error || event.error ? { error: JSON.stringify(event.result ?? event.error ?? "") } : { text: event.result, done: true };
}

export const agentRegistry = {
  codex: { commands: ["codex"], packages: [["@openai/codex", "bin/codex.js"]],
    summarize: context => ({ ...text(["-a", "never", "exec", "--sandbox", "read-only", "--ephemeral", "--ignore-user-config", "--ignore-rules",
      "--disable", "shell_tool", "--disable", "hooks", "-c", 'web_search="disabled"', "--skip-git-repo-check", "--json", "-o", join(context.scratch, "result.md"), "-"], context),
    stream: true, output: join(context.scratch, "result.md") }),
    parseSummaryEvent: event => {
      if ((event.type === "item.updated" || event.type === "item.completed") && event.item?.type === "agent_message") return { text: event.item.text };
      if (event.type === "turn.failed") return { error: event.error?.message ?? "" };
    },
    codeTask: context => text(["-a", "never", "exec", "--ignore-user-config", "--sandbox", "workspace-write", "--disable", "hooks",
      "-c", 'web_search="disabled"', "--json", "--color", "never", "-"], context) },
  claude: { commands: ["claude"], packages: [["@anthropic-ai/claude-code", "cli.js"]], summarize: claudeSummary,
    parseSummaryEvent: event => {
      if (event.type === "assistant") return { text: assistantText(event) };
      if (event.type === "stream_event" && event.event?.type === "content_block_delta" && event.event.delta?.type === "text_delta")
        return { text: event.event.delta.text, append: true };
      if (event.type === "result") return event.is_error || event.subtype !== "success"
        ? { error: JSON.stringify(event.result ?? event.errors ?? "") } : { text: event.result, done: true };
    },
    codeTask: context => text(["-p", "--safe-mode", "--restricted", "--permission-mode", "acceptEdits", "--tools", "Read,Edit,Write,Glob,Grep",
      "--disallowedTools", "mcp__*", "--no-chrome", "--no-session-persistence", "--settings", '{"disableAllHooks":true}', "--output-format", "stream-json", "--verbose"], context) },
  gemini: { commands: ["gemini"], packages: [["@google/gemini-cli", "dist/index.js"]],
    summarize: context => geminiLaunch(context, false), codeTask: context => geminiLaunch(context, true),
    parseSummary: output => {
      const data = JSON.parse(output);
      return data.error ? { error: JSON.stringify(data.error).slice(0, 8192) } : { text: data.response };
    },
    parseEvent: event => {
      if (event.type === "init") return { threadId: event.session_id, step: "working" };
      if (event.type === "message" && event.role === "assistant") return { text: event.content, append: event.delta === true };
      if (event.type === "tool_use") return { step: ["replace", "write_file"].includes(event.tool_name) ? "editing" : "reading" };
      if (event.type === "result") return event.status === "success" ? { done: true } : { error: JSON.stringify(event.error ?? event.status ?? "") };
    } },
  opencode: { commands: ["opencode"], packages: [["opencode-ai", "bin/opencode"], ["@opencode/cli", "bin/opencode"]],
    summarize: context => opencodeLaunch(context, false), codeTask: context => opencodeLaunch(context, true),
    parseEvent: event => {
      const threadId = event.sessionID ?? event.sessionId;
      if (event.type === "error") return { error: JSON.stringify(event.error ?? "") };
      if (event.type === "text") return { threadId, text: event.part?.text ?? event.text, append: true };
      if (event.type === "tool_use") return { threadId, step: ["write", "edit", "apply_patch"].includes(event.part?.tool) ? "editing" : "reading" };
      if (event.type === "step_start") return { threadId, step: "working" };
    } },
  cursor: { commands: ["cursor-agent"], summarize: context => cursorLaunch(context, false), codeTask: context => cursorLaunch(context, true), probe: cursorCapabilities,
    parseSummary: output => {
      const data = JSON.parse(output);
      return data.is_error || data.error ? { error: JSON.stringify(data.error ?? data.result ?? "").slice(0, 8192) } : { text: data.result };
    },
    parseEvent: cursorEvent,
    parseSummaryEvent: event => event.type === "assistant" ? { text: assistantText(event) } : cursorEvent(event) },
};
