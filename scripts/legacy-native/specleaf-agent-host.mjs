import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { agentRegistry } from "./specleaf-agent-adapters.mjs";
import { createAgentDiscovery } from "./specleaf-agent-discovery.mjs";

const folder = dirname(fileURLToPath(import.meta.url));
const maxInput = 16 * 1024 * 1024;
const maxOutput = 1024 * 1024 - 4096;
const maxStderr = 8 * 1024;
const updateTimeout = 300_000;
const exec = promisify(execFile);
const taskHome = process.platform === "win32" ? process.env.LOCALAPPDATA || homedir() : homedir();
const { findAgent, listAgents, setPath } = createAgentDiscovery(agentRegistry, join(taskHome, "ClearChat", "AgentBridge", "agent-paths.json"), {
  legacySettings: join(folder, "agent-paths.json"),
});
const taskTimeout = 30 * 60_000;
const taskIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const objectIdPattern = /^(?:[\da-f]{40}|[\da-f]{64})$/iu;

function writePacket(message) {
  let payload = Buffer.from(JSON.stringify(message), "utf8");
  if (payload.length > maxOutput) payload = Buffer.from(JSON.stringify(updateFailure("too_large")));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  process.stdout.write(Buffer.concat([header, payload]));
}

async function git(directory, args, timeout = 45_000) {
  return (await exec("git", [...(directory ? ["-C", directory] : []), "--no-pager", "-c", "core.fsmonitor=false", ...args],
    { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 })).stdout;
}

async function taskRepository(path, timeout) {
  if (typeof path !== "string" || path.length > 4096 || !isAbsolute(path) || /[\r\n\0]/u.test(path)) throw new Error("repository");
  try {
    const top = (await git(await realpath(path), ["rev-parse", "--show-toplevel"], timeout)).trimEnd();
    const repository = await realpath(top);
    await git(repository, ["rev-parse", "--verify", "HEAD"], timeout);
    return repository;
  } catch { throw new Error("repository"); }
}

function savedCodexWorkspaces(state) {
  const projects = state["local-projects"];
  if (projects && typeof projects === "object") {
    const order = Array.isArray(state["project-order"]) ? state["project-order"] : [];
    const entries = new Set([...order.map(id => typeof id === "string" && Object.hasOwn(projects, id) ? projects[id] : undefined), ...Object.values(projects)]);
    return [...entries].flatMap(project => Array.isArray(project?.rootPaths)
      ? project.rootPaths.map(path => ({ path, name: project.name })) : []);
  }
  const roots = state["electron-saved-workspace-roots"];
  if (Array.isArray(roots)) return roots.map(path => ({ path }));
  const ownedRoots = Object.entries(state).filter(([key, value]) => key.startsWith("electron-owner-value:electron-saved-workspace-roots:") && Array.isArray(value));
  return ownedRoots.length === 1 ? ownedRoots[0][1].map(path => ({ path })) : [];
}

async function listCodexRepositories() {
  const root = process.env.CODEX_HOME || join(homedir(), ".codex");
  if (!isAbsolute(root)) return [];
  const statePath = join(root, ".codex-global-state.json");
  const state = await (async () => {
    const info = await stat(statePath);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) return {};
    return JSON.parse((await readFile(statePath, "utf8")).replace(/^\uFEFF/u, ""));
  })().catch(() => ({}));
  if (!state || typeof state !== "object") return [];

  const windows = process.platform === "win32";
  const key = path => windows ? path.toLowerCase() : path;
  const seen = new Set(), candidates = [];
  for (const { path, name } of savedCodexWorkspaces(state)) {
    if (typeof path !== "string" || !isAbsolute(path) || windows && !/^[a-z]:[\\/]/iu.test(path) || seen.has(key(path))) continue;
    seen.add(key(path));
    candidates.push({ path, name });
    if (candidates.length === 24) break;
  }
  const repositories = new Map();
  for (let start = 0; start < candidates.length; start += 8) {
    const verified = await Promise.all(candidates.slice(start, start + 8).map(async ({ path, name }) => {
      const repository = await taskRepository(path, 1200).catch(() => undefined);
      if (!repository || windows && !/^[a-z]:[\\/]/iu.test(repository)) return;
      const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : basename(repository);
      return { repository, name: label };
    }));
    for (const entry of verified) if (entry && !repositories.has(key(entry.repository))) repositories.set(key(entry.repository), entry);
  }
  return [...repositories.values()];
}

const checkCommand = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|lint|typecheck|build)\b|(?:npx\s+)?(?:vitest|jest|pytest|playwright\s+test)\b|(?:cargo|go|dotnet)\s+(?:test|check)\b|(?:python\S*\s+-m\s+unittest|mvn\s+test|gradle\s+test)\b)/iu;
const shellCommand = /^(?:"[^"]+"|'[^']+'|\S+)\s+(?:-[\w-]+\s+)*(?:-c|-lc|-Command|\/c)\s+([\s\S]+)$/iu;

function verificationCommand(command) {
  const raw = command.trim();
  const wrapped = shellCommand.exec(raw)?.[1];
  const script = wrapped ? wrapped.replace(/^(['"])([\s\S]*)\1$/u, "$2").trim() : raw;
  // An exit code for a compound command can hide a failed or unexecuted check.
  return checkCommand.test(script) && !/[\r\n;&|`<>]/u.test(script) ? script.slice(0, 500) : undefined;
}

function onJsonLines(stream, receive) {
  const decoder = new StringDecoder("utf8");
  let line = "", overflow = false;
  const flush = () => {
    if (overflow || !line) return;
    let value;
    try { value = JSON.parse(line); } catch { return; }
    if (value && typeof value === "object") receive(value);
  };
  const consume = text => {
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (!overflow && line.length + parts[i].length <= 2_000_000) line += parts[i];
      else { overflow = true; line = ""; }
      if (i < parts.length - 1) { flush(); line = ""; overflow = false; }
    }
  };
  stream.on("data", chunk => consume(decoder.write(chunk)));
  stream.on("end", () => { consume(decoder.end()); flush(); });
}

async function stopTaskProcess(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const command = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    await exec(command, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5_000 }).catch(() => child.kill("SIGKILL"));
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  }
}

async function executeCodeTask(agent, program, context, prompt, signal) {
  return withAgentScratch(async scratch => {
    const launch = await agentRegistry[agent].codeTask({ scratch, cwd: context.worktree, program, prompt });
    try { return await executeCodeProcess(agent, program, context, launch, signal); }
    finally { await launch.cleanup?.(); }
  });
}

function executeCodeProcess(agent, program, context, launch, signal) {
  if (signal.aborted) return { failure: "cancelled", checks: [], summary: "" };
  return new Promise(resolve => {
    const child = spawn(program.command, [...program.prefix, ...launch.args], { cwd: context.worktree, windowsHide: true, env: { ...process.env, ...launch.env },
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
    const checks = [];
    let summary = "", stderr = Buffer.alloc(0), failure, stopPending, publishTimer, spawnError;
    const progress = { ...context, startedAt: Date.now(), lastStep: "starting", cancellable: true };
    const publish = () => { clearTimeout(publishTimer); publishTimer = undefined; writePacket({ ok: true, progress }); };
    const step = (delta, immediately = false) => {
      if (!Object.entries(delta).some(([key, value]) => value !== progress[key])) return;
      Object.assign(progress, delta);
      if (immediately) publish();
      else publishTimer ??= setTimeout(publish, 400);
    };
    const stop = code => {
      if (stopPending) return;
      failure = code;
      stopPending = stopTaskProcess(child).finally(() => {
        child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      });
    };
    const cancel = () => stop("cancelled");
    const timer = setTimeout(() => stop("timed_out"), taskTimeout);
    signal.addEventListener("abort", cancel, { once: true });
    publish();
    if (signal.aborted) cancel();
    child.stderr.on("data", chunk => { stderr = Buffer.from(Buffer.concat([stderr, chunk]).subarray(-maxStderr)); });
    onJsonLines(child.stdout, event => {
      if (failure) return;
      const parse = agentRegistry[agent].parseEvent;
      if (parse) {
        const next = parse(event);
        if (!next) return;
        if (typeof next.error === "string") failure = cliFailure(next.error.slice(0, maxStderr)) ?? "agent_failed";
        if (typeof next.text === "string") summary = (next.append ? summary + next.text : next.text).slice(0, 24_000);
        step({ ...(typeof next.threadId === "string" && { threadId: next.threadId.slice(0, 128) }), ...(next.step && { lastStep: next.step }) });
        return;
      }
      if (agent === "claude") {
        if (event.type === "system" && event.subtype === "init" && typeof event.session_id === "string") step({ threadId: event.session_id.slice(0, 128), lastStep: "working" }, true);
        if (event.type === "assistant" && Array.isArray(event.message?.content)) {
          const blocks = event.message.content;
          const tools = blocks.filter(item => item?.type === "tool_use" && typeof item.name === "string");
          const tool = tools.at(-1)?.name;
          if (tool) step({ lastStep: ["Edit", "Write"].includes(tool) ? "editing" : "reading" });
        }
        if (event.type === "result") {
          if (event.is_error || event.subtype !== "success") failure = "agent_failed";
          if (typeof event.result === "string") summary = event.result.slice(0, 24_000);
          if (event.is_error) failure = cliFailure(summary) ?? "agent_failed";
        }
        return;
      }
      if (event.type === "thread.started" && typeof event.thread_id === "string") step({ threadId: event.thread_id.slice(0, 128), lastStep: "working" }, true);
      if (event.type === "turn.failed") failure = "agent_failed";
      if (event.type !== "item.started" && event.type !== "item.completed") return;
      const item = event.item;
      if (item?.type === "file_change") step({ lastStep: "editing" });
      if (item?.type === "agent_message" && event.type === "item.completed" && typeof item.text === "string") summary = item.text.slice(0, 24_000);
      if (item?.type !== "command_execution" || typeof item.command !== "string") return;
      const check = verificationCommand(item.command);
      step({ lastStep: "command", ...(check && { lastCommand: checkCommand.exec(check)?.[0] }) });
      if (event.type === "item.completed" && check && Number.isInteger(item.exit_code)) {
        checks.push({ command: check, exitCode: item.exit_code });
        if (checks.length > 20) checks.shift();
      }
    });
    child.on("error", error => { spawnError = error.code === "ENOENT" ? "agent_missing" : "agent_failed"; });
    child.on("close", async code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      await stopPending;
      if (publishTimer !== undefined) publish();
      if (failure === "agent_failed" || !failure && (code !== 0 || !summary.trim())) {
        failure = spawnError ?? cliFailure(stderr.toString("utf8")) ?? "agent_failed";
      }
      resolve({ failure, checks, summary, threadId: progress.threadId });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(launch.input, "utf8");
  });
}

const samePath = (first, second) => relative(first, second) === "";
const underPath = (root, candidate) => {
  const path = relative(root, candidate);
  return Boolean(path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
};
const pathInfo = path => lstat(path).catch(error => { if (error.code !== "ENOENT") throw error; });

async function taskSubdirectory(parent, name, create) {
  const path = join(parent, name);
  if (create) await mkdir(path).catch(error => { if (error.code !== "EEXIST") throw error; });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(path, await realpath(path))) throw Error("worktree");
  return path;
}

async function taskPaths(id, create = false) {
  const home = await realpath(taskHome);
  const folder = await taskSubdirectory(home, "ClearChat", create);
  const root = await taskSubdirectory(folder, "TaskWorktrees", create);
  return { root, worktree: join(root, id), branch: `specleaf/task-${id}`, record: join(root, `${id}.json`), lock: join(root, `${id}.lock`) };
}

async function withTaskLock(paths, action) {
  try { await writeFile(paths.lock, `${process.pid}`, { flag: "wx" }); }
  catch (error) { return { ok: false, code: error.code === "EEXIST" ? "busy" : "worktree" }; }
  try { return await action(); }
  finally { await unlink(paths.lock).catch(() => undefined); }
}

async function registeredWorktree(repository, { worktree, branch }) {
  const entries = (await git(repository, ["worktree", "list", "--porcelain", "-z"])).split("\0\0").filter(Boolean).map(item => item.split("\0"));
  const row = entries.find(([entry]) => entry.startsWith("worktree ") && isAbsolute(entry.slice(9)) && samePath(entry.slice(9), worktree));
  const info = await pathInfo(worktree);
  if (!row && !info) return false;
  if (!row?.includes(`branch refs/heads/${branch}`) || !info?.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(worktree), worktree)) throw Error("worktree");
  const commonDir = dir => git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).then(path => realpath(path.trimEnd()));
  const [expected, actual] = await Promise.all([commonDir(repository), commonDir(worktree)]);
  if (!samePath(expected, actual)) throw Error("worktree");
  return true;
}

async function readTaskRecord(path) {
  const info = await pathInfo(path);
  if (!info) return;
  if (!info.isFile() || info.isSymbolicLink() || info.size > 20_000) throw Error("worktree");
  return JSON.parse(await readFile(path, "utf8"));
}

async function runCodeTask(message, signal) {
  if (typeof message.id !== "string" || !taskIdPattern.test(message.id) || typeof message.prompt !== "string" || !message.prompt.trim()) return { ok: false, code: "agent_failed" };
  if (message.prompt.length > 1_500_000) return { ok: false, code: "too_large" };
  const agent = message.agent === undefined ? "codex" : message.agent;
  if (!Object.hasOwn(agentRegistry, agent) || !agentRegistry[agent].codeTask) return { ok: false, code: "agent_missing" };
  const [repository, program] = await Promise.all([taskRepository(message.repository), findAgent(agent)]);
  if (!program) return { ok: false, code: "agent_missing" };
  if (agentRegistry[agent].probe && !(await agentRegistry[agent].probe(program)).supportsCodeTask) return { ok: false, code: "agent_missing" };
  if (signal.aborted) return { ok: false, code: "cancelled" };
  try {
    const paths = await taskPaths(message.id, true);
    const { worktree, branch } = paths;
    return await withTaskLock(paths, async () => {
      if (signal.aborted) return { ok: false, code: "cancelled" };
      if (await pathInfo(worktree) || await pathInfo(paths.record)) return { ok: false, code: "worktree" };
      const base = (await git(repository, ["rev-parse", "HEAD"])).trimEnd();
      const emptyHooks = await taskSubdirectory(paths.root, "hooks-disabled", true);
      await git(repository, ["-c", `core.hooksPath=${emptyHooks}`, "worktree", "add", "-b", branch, worktree, base]);
      if (!await registeredWorktree(repository, paths)) return { ok: false, code: "worktree" };
      await writeFile(paths.record, JSON.stringify({ repository, base }), { flag: "wx" });
      const context = { worktree, branch, base };
      const result = signal.aborted ? { failure: "cancelled", checks: [], summary: "" }
        : await executeCodeTask(agent, program, context, message.prompt, signal).catch(error => ({
          failure: error?.message === "too_large" ? "too_large" : "agent_failed", checks: [], summary: "",
        }));
      const [tracked, untracked] = await Promise.all([git(worktree, ["diff", "--name-only", "-z", "--no-renames", base, "--"]), git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"])]);
      const changed = [...new Set((tracked + untracked).split("\0").filter(Boolean))];
      const recorded = { ...context, threadId: result.threadId, files: changed.slice(0, 100).map(path => path.slice(0, 1024)),
        filesOmitted: Math.max(0, changed.length - 100), checks: result.checks, summary: result.summary };
      const failure = signal.aborted ? "cancelled" : result.failure;
      return failure ? { ok: false, code: failure, result: recorded } : { ok: true, result: recorded };
    });
  } catch { return { ok: false, code: signal.aborted ? "cancelled" : "worktree" }; }
}

function gitPreview(directory, args, limit, difference = false) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", directory, "--no-pager", "-c", "core.fsmonitor=false", ...args], {
      windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 8_000,
    });
    const chunks = [];
    let length = 0, truncated = false;
    child.stdout.on("data", chunk => {
      if (truncated) return;
      const available = limit - length;
      chunks.push(chunk.subarray(0, available));
      length += Math.min(chunk.length, available);
      if (chunk.length > available) { truncated = true; child.kill(); }
    });
    child.on("error", reject);
    child.on("close", code => {
      if (truncated || code === 0 || difference && code === 1) resolve({ data: Buffer.concat(chunks), truncated });
      else reject(Error("worktree"));
    });
  });
}

async function taskDiff(worktree, base) {
  const common = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const patchLimit = 64 * 1024;
  const [stat, tracked, files] = await Promise.all([
    gitPreview(worktree, [...common, "--stat", base, "--"], 12 * 1024),
    gitPreview(worktree, [...common, "--unified=2", base, "--"], patchLimit),
    gitPreview(worktree, ["ls-files", "--others", "--exclude-standard", "-z"], 8 * 1024),
  ]);
  const untracked = files.data.toString("utf8").split("\0");
  untracked.pop(); // An incomplete final path cannot be read.
  const patches = [tracked.data];
  let remaining = patchLimit - tracked.data.length;
  let truncated = stat.truncated || tracked.truncated || files.truncated || untracked.length > 8;
  for (const file of untracked.slice(0, 8)) {
    if (!remaining) { truncated = true; break; }
    const candidate = resolvePath(worktree, file);
    if (!underPath(worktree, candidate)) { truncated = true; continue; }
    const info = await pathInfo(candidate);
    if (!info?.isFile() || info.isSymbolicLink() || !underPath(worktree, await realpath(candidate))) { truncated = true; continue; }
    const patch = await gitPreview(worktree, [...common, "--no-index", "--unified=2", "--", "/dev/null", file], Math.min(remaining, 12 * 1024), true);
    patches.push(patch.data);
    remaining -= patch.data.length;
    truncated ||= patch.truncated;
  }
  return { stat: stat.data.toString("utf8"), patch: Buffer.concat(patches).toString("utf8"), untrackedFiles: untracked, truncated };
}

async function cleanupTask(repository, paths, base, registered, recorded, discardChanges) {
  const { branch, worktree, record } = paths;
  const ref = `refs/heads/${branch}`;
  const tip = (await git(repository, ["for-each-ref", "--format=%(objectname) %(refname)", ref])).trimEnd().split(/\r?\n/u)
    .find(line => line.endsWith(` ${ref}`))?.split(" ")[0];
  if (!registered && !tip) { if (recorded) await unlink(record); return { ok: true, cleaned: true }; }
  if (!tip || !registered && !recorded) return { ok: false, code: "worktree" };
  if (!discardChanges) {
    const merged = await git(repository, ["merge-base", "--is-ancestor", tip, "HEAD"]).then(() => true, () => false);
    const changes = registered && await git(worktree, ["status", "--porcelain", "--untracked-files=all", "--ignored=matching"]);
    if (!merged || changes) return { ok: false, code: "dirty" };
  }
  if (registered) {
    if (!recorded) await writeFile(record, JSON.stringify({ repository, base }), { flag: "wx" });
    if (!await registeredWorktree(repository, paths)) return { ok: false, code: "worktree" };
    await git(repository, ["worktree", "remove", ...(discardChanges ? ["--force"] : []), "--", worktree]);
  }
  await git(repository, ["branch", "--delete", ...(discardChanges ? ["--force"] : []), "--", branch]);
  await unlink(record);
  return { ok: true, cleaned: true };
}

async function manageCodeTask(message) {
  if (typeof message.id !== "string" || !taskIdPattern.test(message.id)
    || message.base !== undefined && (typeof message.base !== "string" || !objectIdPattern.test(message.base))
    || message.discardChanges !== undefined && typeof message.discardChanges !== "boolean") return { ok: false, code: "worktree" };
  const repository = await taskRepository(message.repository);
  try {
    const paths = await taskPaths(message.id);
    const manage = async () => {
      const record = await readTaskRecord(paths.record);
      const base = message.base ?? record?.base;
      if (typeof base !== "string" || !objectIdPattern.test(base)) return { ok: false, code: "worktree" };
      if (record && (typeof record.repository !== "string" || !isAbsolute(record.repository) || !samePath(repository, record.repository) || record.base !== base)) return { ok: false, code: "worktree" };
      const exists = await registeredWorktree(repository, paths);
      if (message.type === "task_cleanup") return cleanupTask(repository, paths, base, exists, record, message.discardChanges === true);
      if (!exists) return { ok: false, code: "worktree" };
      return { ok: true, diff: await taskDiff(paths.worktree, base) };
    };
    return await (message.type === "task_cleanup" ? withTaskLock(paths, manage) : manage());
  } catch { return { ok: false, code: "worktree" }; }
}

const failureDetails = {
  cancelled: "The local agent run was cancelled.",
  auth_required: "Sign in to the local agent or refresh its credentials, then retry.",
  rate_limited: "The agent reached a rate or usage limit. Try again later or check its quota.",
  timed_out: "The local agent timed out. Try again.",
  agent_missing: "The local agent CLI could not be found or is no longer available.",
  too_large: "The request or agent output exceeds the size limit.",
  agent_failed: "The local agent failed to produce a Markdown document.",
};

function updateFailure(code) {
  // Only fixed text crosses the bridge. CLI diagnostics may include arbitrary credentials and local paths.
  return { ok: false, code, detail: failureDetails[code] };
}

function cliFailure(output) {
  const text = stripVTControlCharacters(output);
  const status = code => new RegExp(`\\b(?:HTTP(?:/\\d(?:\\.\\d)?)?|status(?:[_ -]?code)?|(?:API )?Error)\\s*[:=]?\\s*${code}\\b`, "iu").test(text);
  if (status(429) || /\b(?:rate[_ -]?limit(?:ed|ing)?|too many requests|usage[_ -]limit|quota exceeded|insufficient[_ -]quota|hit your limit)\b/iu.test(text)) return "rate_limited";
  if (status("(?:401|403)") || /\b(?:unauthori[sz]ed|unauthenticated|not logged in|(?:login|sign[ -]?in|auth(?:entication)?) (?:is )?required|please (?:log in|sign in)|invalid (?:api[ _-]?key|token|credentials)|(?:missing|expired) (?:api[ _-]?key|(?:access )?token|credentials)|(?:api[ _-]?key|(?:access )?token|credentials) (?:is |are )?(?:missing|expired)|authentication (?:failed|error))\b/iu.test(text)) return "auth_required";
  if (status(413) || /\b(?:context[_ -](?:length[_ -]exceeded|window[_ -](?:is[_ -])?(?:exceeded|full))|(?:input|prompt|request|payload) (?:is )?too (?:long|large)|maximum context length)\b/iu.test(text)) return "too_large";
  if (status("(?:408|504)") || /\b(?:timed? out|(?:request|connection|read) timeout|deadline exceeded)\b/iu.test(text)) return "timed_out";
}

function takeOutput(program, launch, cwd, { signal, started, onEvent }) {
  return new Promise(resolve => {
    const child = spawn(program.command, [...program.prefix, ...launch.args], { cwd, windowsHide: true, env: { ...process.env, ...launch.env },
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
    const fragments = [];
    const stderr = Buffer.alloc(maxStderr);
    let stderrLength = 0;
    let length = 0;
    let stopped, stopping;
    const stop = code => {
      if (stopped) return;
      stopped = code;
      stopping = stopTaskProcess(child).finally(() => { child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy(); });
    };
    const cancel = () => stop("cancelled");
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    if (started) child.once("spawn", () => { if (!stopped) started(); });
    const timer = setTimeout(() => stop("timed_out"), updateTimeout);
    child.stdout.on("data", chunk => {
      length += chunk.length;
      if (length > maxOutput) stop("too_large");
      else fragments.push(chunk);
    });
    if (onEvent) onJsonLines(child.stdout, event => { if (!stopped) onEvent(event); });
    child.stderr.on("data", chunk => {
      // Retain the tail, where CLIs usually report the final error, while draining all diagnostics.
      if (chunk.length >= maxStderr) {
        chunk.copy(stderr, 0, chunk.length - maxStderr);
        stderrLength = maxStderr;
      } else {
        const discard = Math.max(0, stderrLength + chunk.length - maxStderr);
        if (discard) stderr.copyWithin(0, discard, stderrLength);
        stderrLength -= discard;
        stderrLength += chunk.copy(stderr, stderrLength);
      }
    });
    child.on("error", error => {
      clearTimeout(timer);
      resolve(updateFailure(stopped ?? (error.code === "ENOENT" ? "agent_missing" : "agent_failed")));
    });
    child.on("close", async code => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      await stopping;
      if (stopped) resolve(updateFailure(stopped));
      else if (code !== 0) {
        const failure = cliFailure(stderr.toString("utf8", 0, stderrLength))
          ?? cliFailure(Buffer.concat(fragments, Math.min(length, maxStderr)).toString("utf8"));
        resolve(updateFailure(failure ?? "agent_failed"));
      } else resolve({ ok: true, markdown: Buffer.concat(fragments).toString("utf8") });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(launch.input, "utf8");
  });
}

async function withAgentScratch(action) {
  const scratch = await mkdtemp(join(tmpdir(), "specleaf-agent-"));
  try {
    return await action(scratch);
  } finally {
    await Promise.all(["result.md", "mcp.json", "gemini-settings.json", "prompt.txt", "opencode.json", "cli-config.json"].map(name => unlink(join(scratch, name)).catch(() => undefined)));
    await rmdir(scratch).catch(() => undefined);
  }
}

function summaryProgress(emit) {
  let lastSent = 0, timer, pending;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    let heading;
    for (const match of pending.matchAll(/^#{1,3}[ \t]+(.+)$/gmu)) heading = match[1];
    const plain = text => stripVTControlCharacters(text).replace(/<!--[\s\S]*?-->|<[^>]*>/gu, "")
      .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/gu, "$1").replace(/^#{1,3}[ \t]+/gmu, "")
      .replace(/\*\*|__|`/gu, "").replace(/\p{Cc}/gu, char => /[\n\t]/u.test(char) ? char : "");
    emit({ phase: "writing", cancellable: true, charsGenerated: pending.length,
      latestHeading: heading ? plain(heading).trim().slice(0, 160) : undefined,
      previewTail: plain(pending.slice(-2_400)).slice(-600).replace(/^[\uDC00-\uDFFF]/u, "") });
    pending = undefined;
    lastSent = Date.now();
  };
  return {
    started() { emit({ phase: "thinking", cancellable: true }); lastSent = Date.now(); },
    writing(markdown) {
      if (!markdown) return;
      pending = markdown;
      if (!timer) timer = setTimeout(flush, Math.max(0, 400 - (Date.now() - lastSent)));
    },
    flush,
    dispose() { clearTimeout(timer); pending = undefined; },
  };
}

async function run(agent, program, prompt, signal, capabilities) {
  const progress = signal && summaryProgress(value => { if (!signal.aborted) writePacket({ ok: true, progress: value }); });
  try {
    return await withAgentScratch(async scratch => {
      const spec = agentRegistry[agent];
      const launch = await spec.summarize({ scratch, cwd: scratch, program, prompt, progress: Boolean(progress), capabilities });
      if (signal?.aborted) return { ok: false, code: "cancelled" };
      let streamed = "", streamError, streamComplete = false;
      const parseEvent = launch.stream && (spec.parseSummaryEvent ?? spec.parseEvent);
      const onEvent = parseEvent && (event => {
        const parsed = parseEvent(event);
        if (typeof parsed?.error === "string") streamError = cliFailure(parsed.error.slice(0, maxStderr)) ?? "agent_failed";
        if (parsed?.done) streamComplete = true;
        if (typeof parsed?.text !== "string" || !parsed.text) return;
        const separator = agent === "opencode" && streamed ? "\n\n" : "";
        streamed = (parsed.append ? streamed + separator + parsed.text : parsed.text).slice(0, maxOutput);
        progress?.writing(streamed);
      });
      const reply = await takeOutput(program, launch, scratch, { signal, started: progress?.started, onEvent });
      if (signal?.aborted) return { ok: false, code: "cancelled" };
      if (!reply.ok) return reply;
      if (streamError) return updateFailure(streamError);
      let markdown = reply.markdown;
      if (launch.output) {
        const chunks = [];
        for await (const chunk of createReadStream(launch.output, { end: maxOutput })) chunks.push(chunk);
        const document = Buffer.concat(chunks);
        if (document.length > maxOutput) return updateFailure("too_large");
        markdown = document.toString("utf8");
      } else if (launch.stream && streamed) {
        if (launch.expectFinal && !streamComplete) return updateFailure("agent_failed");
        markdown = streamed;
      } else if (spec.parseSummary) {
        const parsed = spec.parseSummary(markdown);
        if (parsed.error) return updateFailure(cliFailure(parsed.error) ?? "agent_failed");
        markdown = parsed.text;
      } else if (launch.stream) {
        markdown = "";
      }
      if (markdown && !streamed) progress?.writing(markdown);
      progress?.flush();
      if (signal?.aborted) return { ok: false, code: "cancelled" };
      return typeof markdown === "string" && markdown.trim() ? { ok: true, markdown } : updateFailure("agent_failed");
    });
  } catch (error) {
    return signal?.aborted ? { ok: false, code: "cancelled" } : updateFailure(error?.message === "too_large" ? "too_large" : "agent_failed");
  } finally { progress?.dispose(); }
}

async function* readPackets() {
  const header = Buffer.alloc(4);
  let headerLength = 0, packet, length = 0;
  for await (const chunk of process.stdin) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!packet) {
        const copied = chunk.copy(header, headerLength, offset, offset + Math.min(header.length - headerLength, chunk.length - offset));
        headerLength += copied;
        offset += copied;
        if (headerLength < header.length) break;
        const size = header.readUInt32LE(0);
        if (!size || size > maxInput) throw Error("too_large");
        packet = Buffer.allocUnsafe(size);
      }
      const copied = chunk.copy(packet, length, offset);
      length += copied;
      offset += copied;
      if (length === packet.length) {
        yield JSON.parse(packet.toString("utf8"));
        packet = undefined;
        headerLength = length = 0;
      }
    }
  }
}

function watchRunCancellation(packets, matches) {
  const controller = new AbortController();
  // Losing the owning port also stops the process, even if the cancel packet was still in transit.
  void (async () => {
    try { for await (const next of packets) if (matches(next)) break; }
    finally { controller.abort(); }
  })().catch(() => undefined);
  return controller.signal;
}

async function request() {
  const packets = readPackets();
  const { value: message } = await packets.next();
  switch (message?.type) {
    case "hello": return listAgents();
    case "task_list_agents": return listAgents(true);
    case "agent_pick_path": return { ok: false, code: "picker" };
    case "agent_set_path": return setPath(message.agent, message.path);
    case "task_repo": return { ok: true, repository: await taskRepository(message.repository) };
    case "task_list_repositories": return { ok: true, repositories: await listCodexRepositories() };
    case "task_diff":
    case "task_cleanup": return manageCodeTask(message);
    case "task_run": return runCodeTask(message, watchRunCancellation(packets, next => next?.type === "task_cancel" && next.id === message.id));
    case "run": {
      if (!Object.hasOwn(agentRegistry, message.agent) || !agentRegistry[message.agent].summarize || typeof message.prompt !== "string") break;
      if (message.runId !== undefined && (typeof message.runId !== "string" || !message.runId || message.runId.length > 128)) break;
      const signal = message.runId ? watchRunCancellation(packets, next => next?.type === "run_cancel" && next.runId === message.runId) : undefined;
      const program = await findAgent(message.agent);
      const probe = agentRegistry[message.agent].probe;
      const capabilities = program && probe ? await probe(program) : undefined;
      if (signal?.aborted) return { ok: false, code: "cancelled" };
      return program && (!probe || capabilities?.supportsSummarize) ? run(message.agent, program, message.prompt, signal, capabilities) : updateFailure("agent_missing");
    }
  }
  return { ok: false, code: "agent_failed" };
}

process.stdout.on("error", () => process.stdin.destroy());
const reply = await request().catch(error => error?.message === "repository" ? { ok: false, code: "repository" }
  : updateFailure(error?.message === "too_large" ? "too_large" : "agent_failed"));
writePacket(reply);
process.stdin.destroy();
