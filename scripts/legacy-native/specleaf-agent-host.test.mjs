import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { agentRegistry } from "./specleaf-agent-adapters.mjs";
import { createAgentDiscovery } from "./specleaf-agent-discovery.mjs";

let scratch, host, tempRoot, relay;

function compileWindowsFixture(source, output) {
  const windows = process.env.WINDIR ?? "C:\\Windows";
  const compiler = join(windows, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  execFileSync(compiler, ["/nologo", "/target:exe", "/codepage:65001", "/reference:System.Windows.Forms.dll", "/reference:System.Web.Extensions.dll", `/out:${output}`, source], { windowsHide: true });
}

before(async () => {
  tempRoot = await realpath(tmpdir());
  scratch = await mkdtemp(join(tempRoot, "specleaf-host-test-"));
  host = join(scratch, "specleaf-agent-host.mjs");
  const source = await readFile(new URL("./specleaf-agent-host.mjs", import.meta.url), "utf8");
  const fixtureHost = source.replace(/^const taskHome = [^\r\n]+/mu, `const taskHome = ${JSON.stringify(scratch)};`);
  assert.notEqual(fixtureHost, source);
  await writeFile(host, fixtureHost);
  for (const name of ["specleaf-agent-adapters.mjs", "specleaf-agent-discovery.mjs"]) await copyFile(new URL(name, import.meta.url), join(scratch, name));
  await writeFile(join(scratch, "agent-paths.json"), '{"claude":123}');
  const cli = String.raw`
    const fs = require('node:fs');
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (input.claudeStream) {
      if (!process.argv.includes('--include-partial-messages')) process.exit(2);
      const send = item => fs.writeSync(1, JSON.stringify(item) + '\n');
      send({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'# Draft heading\n\nPartial text.'}}});
      if (!input.broken) setTimeout(() => send({type:'result',subtype:'success',result:'# Final Claude result\n\nComplete.'}), 650);
      return;
    }
    if (input.streamDocument) {
      const output = process.argv.indexOf('-o');
      if (!process.argv.includes('--json') || output < 0) process.exit(2);
      const text = '# Intro\n\n## Latest heading\n\n' + 'x'.repeat(700) + ' [Visible](https://example.test) <b>plain</b>';
      fs.writeSync(1, JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}) + '\n');
      if (input.hang) setInterval(() => {}, 1000);
      else setTimeout(() => fs.writeFileSync(process.argv[output + 1], '# Authoritative result\n\nSaved by Codex.'), 700);
      return;
    }
    if (input.task) {
      const claude = process.argv.includes('stream-json');
      const send = item => fs.writeSync(1, JSON.stringify(item) + '\n');
      fs.writeFileSync('README.md', 'Original\nUpdated\n');
      fs.writeFileSync('new.txt', input.large ? 'A'.repeat(80_000) : 'New file content\n');
      if (claude) {
        if (!process.argv.includes('--restricted') || process.argv.includes('Bash')) process.exit(2);
        send({ type: 'system', subtype: 'init', session_id: 'claude-session' });
        send({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit' }] } });
        if (!input.hang) send({ type: 'result', subtype: 'success', result: 'Claude summary.' });
      } else {
        send({ type: 'thread.started', thread_id: 'codex-thread' });
        send({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test -- --fixture', exit_code: 0 } });
        if (!input.hang) send({ type: 'item.completed', item: { type: 'agent_message', text: 'Codex summary.' } });
      }
      if (input.hang) setInterval(() => {}, 1000);
      return;
    }
    if (input.hang) setInterval(() => {}, 1000);
    if (input.stderr) fs.writeSync(2, input.stderr);
    if (input.stdout) fs.writeSync(1, input.stdout);
    const output = process.argv.indexOf('-o');
    if (output !== -1 && input.document !== undefined) fs.writeFileSync(process.argv[output + 1], input.document);
    process.exitCode = input.exitCode ?? 0;
  `;
  const cliNew = String.raw`
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    const argv = process.argv.slice(2);
    const send = item => fs.writeSync(1, JSON.stringify(item) + '\n');
    if (argv.includes('--version')) { process.stdout.write(process.env.SPECLEAF_FIXTURE_OPENCODE_VERSION || '1.16.2'); return; }
    if (argv.includes('--help')) { process.stdout.write('Cursor Agent --print --workspace --sandbox --mode --output-format json' + (process.env.SPECLEAF_FIXTURE_LEGACY_CURSOR ? '' : ' stream-json')); return; }
    const deck = argv.indexOf('--file');
    const cursorFile = argv.at(-1).split(' ')[1];
    const request = JSON.parse(provider === 'cursor' ? fs.readFileSync(cursorFile, 'utf8') : deck !== -1 ? fs.readFileSync(argv[deck+1], 'utf8') : fs.readFileSync(0, 'utf8'));
    if (provider === 'gemini') {
      const profile = JSON.parse(fs.readFileSync(process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, 'utf8'));
      assert.equal(profile.admin.mcp.enabled, false);
      assert.equal(profile.hooksConfig.enabled, false);
      assert.ok(profile.tools.exclude.includes('run_shell_command'));
      assert.ok(argv.includes('-p'));
      if (request.fail) { send({error:{message:'HTTP 429 quota exceeded'}}); return; }
      if (request.task) {
        assert.ok(argv.includes('auto_edit') && profile.tools.core.includes('write_file'));
        fs.writeFileSync('README.md', 'Gemini changed\n');
        send({type:'init',session_id:'gemini-session'});
        send({type:'tool_use',tool_name:'write_file'});
        send({type:'message',role:'assistant',content:'Gemini task summary.'});
        send({type:'result',status:'success'});
      } else {
        assert.ok(argv.includes('plan') && !profile.tools.core.includes('write_file'));
        if (argv.includes('stream-json')) {
          send({type:'message',role:'assistant',content:request.markdown});
          send({type:'result',status:'success'});
        } else send({response:request.markdown});
      }
    } else if (provider === 'opencode') {
      assert.deepEqual(argv.slice(0, 1), ['run']);
      const profile = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || fs.readFileSync(process.env.OPENCODE_CONFIG_DIR + '/opencode.json', 'utf8'));
      assert.ok((profile.agents || profile.agent)[argv[argv.indexOf('--agent') + 1]]);
      const permissions = Array.isArray(profile.permissions) ? Object.fromEntries(profile.permissions.map(rule => [rule.action,rule.effect])) : profile.permission;
      assert.equal(permissions['*'], 'deny');
      assert.equal(permissions.external_directory, 'deny');
      assert.equal(process.env.OPENCODE_DISABLE_PROJECT_CONFIG, 'true');
      assert.equal(process.env.PWD, process.cwd());
      if (request.task) {
        assert.equal(permissions.edit, 'allow');
        fs.writeFileSync('README.md', 'OpenCode changed\n');
        send({type:'step_start',sessionID:'opencode-session'});
        send({type:'tool_use',part:{tool:'edit'}});
        send({type:'text',part:{text:'OpenCode task summary.'}});
      } else {
        assert.equal(permissions.edit, undefined);
        send({type:'text',part:{text:request.markdown}});
      }
    } else {
      assert.ok(argv.includes('--print') && argv.includes('--sandbox') && !argv.includes('--force'));
      const config = JSON.parse(fs.readFileSync(process.env.CURSOR_CONFIG_DIR + '/cli-config.json', 'utf8'));
      assert.ok(config.permissions.deny.includes('Shell(*)'));
      if (request.task) {
        assert.ok(argv.includes('stream-json'));
        fs.writeFileSync('README.md', 'Cursor changed\n');
        send({type:'system',subtype:'init',session_id:'cursor-session'});
        send({type:'tool_call',tool_call:{editToolCall:{}}});
        send({type:'result',subtype:'success',result:'Cursor task summary.'});
      } else {
        assert.ok(argv.includes('ask') && config.permissions.deny.includes('Write(**)'));
        send({type:'result',subtype:'success',result:request.markdown});
      }
    }
  `;
  for (const [name, spec] of Object.entries(agentRegistry)) {
    const script = name === "codex" || name === "claude" ? cli : `const provider = ${JSON.stringify(name)};\n${cliNew}`;
    if (process.platform === "win32") {
      if (spec.packages) {
        const [module, entry] = spec.packages[0];
        const path = join(scratch, "node_modules", module, entry);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, script);
      }
    } else {
      await writeFile(join(scratch, spec.commands[0]), `#!/usr/bin/env node\n${script}`, { mode: 0o755 });
    }
  }
  if (process.platform === "win32") {
    const source = join(scratch, "cursor-agent.cs");
    await writeFile(source, String.raw`using System; using System.IO; using System.Web.Script.Serialization;
      internal static class CursorFixture {
        private static int Main(string[] args) {
          if (Array.IndexOf(args,"--help") >= 0) {
            Console.WriteLine("Cursor Agent --print --workspace --sandbox --mode --output-format json" + (Environment.GetEnvironmentVariable("SPECLEAF_FIXTURE_LEGACY_CURSOR") == null ? " stream-json" : ""));
            return 0;
          }
          if (Array.IndexOf(args,"--print") < 0 || Array.IndexOf(args,"--sandbox") < 0 || Array.IndexOf(args,"--force") >= 0) return 2;
          var json = new JavaScriptSerializer();
          var config = File.ReadAllText(Path.Combine(Environment.GetEnvironmentVariable("CURSOR_CONFIG_DIR"), "cli-config.json"));
          if (!config.Contains("Shell(*)")) return 2;
          var request = json.DeserializeObject(File.ReadAllText(args[args.Length - 1].Split(' ')[1])) as System.Collections.Generic.Dictionary<string, object>;
          if (request.ContainsKey("task")) {
            if (Array.IndexOf(args,"stream-json") < 0) return 2;
            File.WriteAllText("README.md", "Cursor changed\n");
            Console.WriteLine(json.Serialize(new { type="system", subtype="init", session_id="cursor-session" }));
            Console.WriteLine(json.Serialize(new { type="result", subtype="success", result="Cursor task summary." }));
          } else {
            if (Array.IndexOf(args,"ask") < 0 || !config.Contains("Write(**)")) return 2;
            Console.WriteLine(json.Serialize(new { type="result", subtype="success", result=request["markdown"] }));
          }
          return 0;
        }
      }`);
    compileWindowsFixture(source, join(scratch, "cursor-agent.exe"));
  }
});

after(async () => {
  if (!scratch) return;
  assert.equal(dirname(await realpath(scratch)), tempRoot);
  await rm(scratch, { recursive: true, force: true });
});

async function run(agent, scenario, fastTimeout = false) {
  const timeoutImport = `data:text/javascript,${encodeURIComponent(`
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 300000 ? 100 : delay, ...args);
  `)}`;
  return exchange({ type: "run", agent, prompt: JSON.stringify(scenario) }, { timeoutImport: fastTimeout ? timeoutImport : undefined });
}

function packet(message) {
  const payload = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}

async function exchange(message, { timeoutImport, observe, launcher, env } = {}) {
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === "path") ?? "PATH";
  const child = spawn(launcher ?? process.execPath, launcher ? [] : [...(timeoutImport ? ["--import", timeoutImport] : []), host], {
    env: { ...process.env, [pathKey]: [scratch, dirname(process.execPath), process.env[pathKey]].filter(Boolean).join(delimiter), ...env },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: 15_000,
  });
  let buffered = Buffer.alloc(0), last;
  const stderr = [];
  child.stdout.on("data", chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4 && buffered.length >= buffered.readUInt32LE(0) + 4) {
      const end = buffered.readUInt32LE(0) + 4;
      last = JSON.parse(buffered.toString("utf8", 4, end));
      buffered = buffered.subarray(end);
      observe?.(last, child.stdin);
    }
  });
  child.stderr.on("data", chunk => stderr.push(chunk));
  const closed = new Promise((resolve, reject) => { child.once("close", resolve); child.once("error", reject); });
  child.stdin.on("error", error => { if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") throw error; });
  if (message.type === "task_run" || message.type === "run" && message.runId) child.stdin.write(packet(message));
  else child.stdin.end(packet(message));
  assert.equal(await closed, 0, Buffer.concat(stderr).toString("utf8"));
  assert.equal(Buffer.concat(stderr).toString("utf8"), "");
  assert.equal(buffered.length, 0);
  assert.ok(last);
  return last;
}

test("classifies failed CLI exits using bounded diagnostics and keeps credentials and paths private", async () => {
  const secret = "fixture-api-key-9403", path = "C:\\private\\agent-auth.json";
  const cases = [
    ["codex", { stderr: `${"debug noise\n".repeat(1500)}\u001b[31mHTTP 401 Unauthorized\u001b[0m ${secret} ${path}` }, "auth_required"],
    ["claude", { stderr: `API Error: 429 Too Many Requests ${secret} ${path}` }, "rate_limited"],
    ["claude", { stdout: `Not logged in. Please run /login. ${secret} ${path}` }, "auth_required"],
    ["codex", { stderr: `context_length_exceeded ${secret} ${path}` }, "too_large"],
    ["codex", { stderr: `request timed out ${secret} ${path}` }, "timed_out"],
    ["claude", { stderr: `Unexpected error at ${path} with ${secret}` }, "agent_failed"],
  ];
  for (const [agent, scenario, code] of cases) {
    const reply = await run(agent, { exitCode: 1, ...scenario });
    assert.equal(reply.ok, false);
    assert.equal(reply.code, code);
    assert.ok(reply.detail.length > 0 && reply.detail.length <= 160);
    assert.ok(!JSON.stringify(reply).includes(secret) && !reply.detail.includes(path));
  }
});

test("accepts successful Markdown and limits both stdout and the Codex result file", async () => {
  const markdown = "# Summary\n\nSaved text.";
  assert.deepEqual(await run("codex", { document: markdown, stderr: "Recovered after HTTP 429" }), { ok: true, markdown });
  assert.deepEqual(await run("claude", { stdout: markdown }), { ok: true, markdown });
  const oversized = "x".repeat(1024 * 1024);
  assert.equal((await run("codex", { document: oversized })).code, "too_large");
  assert.equal((await run("claude", { stdout: oversized })).code, "too_large");
});

test("stops an unresponsive CLI at the host execution deadline", async () => {
  const reply = await run("claude", { hang: true }, true);
  assert.deepEqual(reply, { ok: false, code: "timed_out", detail: "The local agent timed out. Try again." });
});

const git = (folder, ...args) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

async function testRepository() {
  const repository = await mkdtemp(join(scratch, "repository-"));
  git(repository, "init", "--quiet");
  await writeFile(join(repository, "README.md"), "Original\n");
  git(repository, "add", "README.md");
  git(repository, "-c", "user.name=ClearChat Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture");
  return repository;
}

const start = (repository, extra = {}) => ({ type: "task_run", id: randomUUID(), repository, prompt: JSON.stringify({ task: true }), ...extra });

test("runs both agents in managed Git worktrees, traces progress, bounds diffs and preserves dirty work unless authorized", async () => {
  assert.deepEqual(await exchange({ type: "task_list_agents" }), { ok: true, agents: ["codex", "claude", "gemini", "opencode", "cursor"] });
  const repository = await testRepository();
  for (const agent of [undefined, "claude"]) {
    const request = start(repository, { agent, prompt: JSON.stringify({ task: true, large: agent === "claude" }) });
    const progress = [];
    const reply = await exchange(request, { observe: response => { if (response.progress) progress.push(response.progress); } });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.result.summary, agent === "claude" ? "Claude summary." : "Codex summary.");
    assert.ok(progress[0].cancellable && progress[0].startedAt > 0);
    assert.ok(progress.some(row => agent === "claude" ? row.lastStep === "editing" : row.lastCommand === "npm test"));
    assert.equal(git(repository, "status", "--porcelain"), "");
    const target = { id: request.id, repository, base: reply.result.base };
    const diff = await exchange({ type: "task_diff", ...target, base: agent === "claude" ? undefined : target.base });
    assert.equal(diff.ok, true, JSON.stringify(diff));
    assert.match(diff.diff.stat, /README\.md/u);
    assert.match(diff.diff.patch, /\+Updated/u);
    assert.deepEqual(diff.diff.untrackedFiles, ["new.txt"]);
    assert.ok(Buffer.byteLength(diff.diff.patch) <= 64 * 1024);
    assert.equal(diff.diff.truncated, agent === "claude");
    if (agent === undefined) assert.match(diff.diff.patch, /\+New file content/u);
    assert.deepEqual(await exchange({ type: "task_cleanup", ...target }), { ok: false, code: "dirty" });
    assert.equal(git(reply.result.worktree, "branch", "--show-current"), reply.result.branch);
    if (agent === undefined) {
      git(reply.result.worktree, "restore", "README.md");
      await unlink(join(reply.result.worktree, "new.txt"));
    }
    assert.deepEqual(await exchange({ type: "task_cleanup", ...target, discardChanges: agent === "claude" }), { ok: true, cleaned: true });
    assert.deepEqual(await exchange({ type: "task_cleanup", ...target }), { ok: true, cleaned: true });
    assert.equal(git(repository, "branch", "--list", reply.result.branch), "");
  }
});

test("normalizes new headless CLIs and applies restricted editing profiles in worktrees", async () => {
  const markdown = "# Summary\n\nCaptured Markdown.";
  assert.deepEqual(await run("gemini", { markdown }), { ok: true, markdown });
  assert.deepEqual(await run("opencode", { markdown }), { ok: true, markdown });
  assert.deepEqual(await run("cursor", { markdown }), { ok: true, markdown });
  assert.deepEqual(await exchange({ type: "run", agent: "opencode", prompt: JSON.stringify({ markdown }) },
    { env: { SPECLEAF_FIXTURE_OPENCODE_VERSION: "2.2.6" } }), { ok: true, markdown });
  assert.equal((await run("gemini", { fail: true })).code, "rate_limited");
  const repository = await testRepository();
  for (const [agent, expected] of [["gemini", "Gemini"], ["opencode", "OpenCode"], ["cursor", "Cursor"]]) {
    const request = start(repository, { agent });
    const reply = await exchange(request);
    assert.equal(reply.ok, true, `${agent}: ${JSON.stringify(reply)}`);
    assert.equal(reply.result.summary, `${expected} task summary.`);
    assert.deepEqual(reply.result.files, ["README.md"]);
    assert.match(await readFile(join(reply.result.worktree, "README.md"), "utf8"), new RegExp(`${expected} changed`, "u"));
    assert.equal(git(repository, "status", "--porcelain"), "");
  }
  const legacy = { env: { SPECLEAF_FIXTURE_LEGACY_CURSOR: "1" } };
  assert.equal((await exchange({ type: "hello" }, legacy)).agentDetails.cursor.supportsCodeTask, false);
  assert.deepEqual(await exchange({ type: "run", agent: "cursor", prompt: JSON.stringify({ markdown }) }, legacy), { ok: true, markdown });
  assert.deepEqual((await exchange({ type: "task_list_agents" }, legacy)).agents, ["codex", "claude", "gemini", "opencode"]);
  assert.deepEqual(await exchange(start(repository, { agent: "cursor" }), legacy), { ok: false, code: "agent_missing" });
});

test("discovers Windows Desktop, latest IDE extensions, managed bins and npm packages with an empty PATH", { skip: process.platform !== "win32" }, async () => {
  const fixture = await mkdtemp(join(scratch, "windows-discovery-"));
  const env = { LOCALAPPDATA: join(fixture, "local"), APPDATA: join(fixture, "roaming"), ProgramFiles: join(fixture, "program files"), PATH: "" };
  const home = join(fixture, "user");
  const write = async path => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, "fixture"); return path; };
  const older = await write(join(env.ProgramFiles, "WindowsApps", "OpenAI.Codex_1.9.0_x64__fixture", "app", "resources", "codex.exe"));
  const latest = await write(join(env.ProgramFiles, "WindowsApps", "OpenAI.Codex_1.10.0_x64__fixture", "app", "resources", "codex.exe"));
  const fallback = [".vscode", "extensions", "openai.chatgpt-1.9.0", "bin", "windows-x86_64", "codex.exe"];
  await write(join(home, ...fallback));
  const ide = await write(join(home, ".windsurf", "extensions", "openai.chatgpt-1.10.0", "bin", "windows-x86_64", "codex.exe"));
  const claude = await write(join(env.LOCALAPPDATA, "Volta", "bin", "claude.exe"));
  const gemini = await write(join(env.LOCALAPPDATA, "pnpm", "global", "5", "node_modules", "@google", "gemini-cli", "dist", "index.js"));
  const opencode = await write(join(home, "scoop", "shims", "opencode.exe"));
  const cursor = await write(join(home, ".bun", "bin", "cursor-agent.exe"));
  const registeredRoot = join(fixture, "registered-package");
  const registered = await write(join(registeredRoot, "app", "resources", "codex.exe"));
  const appxLocations = async () => appxInstalled ? [registeredRoot] : [];
  let appxInstalled = true;
  const discovery = createAgentDiscovery(agentRegistry, join(fixture, "agent-paths.json"), { env, home, appxLocations });
  const reply = await discovery.listAgents();
  assert.deepEqual(reply.agents, ["codex", "claude", "gemini", "opencode"]);
  assert.deepEqual(reply.agentDetails.codex, { available: true, supportsSummarize: true, supportsCodeTask: true, source: "desktop", path: latest });
  for (const [name, path] of Object.entries({ claude, gemini, opencode, cursor })) assert.equal(reply.agentDetails[name].path, path);
  assert.deepEqual((await discovery.listAgents(true)).agents, ["codex", "claude", "gemini", "opencode"]);
  await unlink(latest); await unlink(older);
  assert.equal((await discovery.findAgent("codex")).path, registered);
  appxInstalled = false;
  assert.deepEqual(await discovery.findAgent("codex"), { command: ide, prefix: [], path: ide, source: "ide" });
  const alias = await write(join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "codex.exe"));
  assert.equal((await discovery.findAgent("codex")).path, ide);
  await unlink(ide); await unlink(join(home, ...fallback));
  assert.equal((await discovery.findAgent("codex")).path, alias);
  const desktop = await write(join(env.LOCALAPPDATA, "Programs", "Codex", "resources", "codex.exe"));
  assert.equal((await discovery.findAgent("codex")).path, desktop);
});

test("validates, persists and clears concurrent custom paths across Host connections", async () => {
  const bin = process.platform === "win32" ? process.execPath : join(scratch, "codex");
  const manual = await realpath(bin);
  const first = await Promise.all(["codex", "claude"].map(agent => exchange({ type: "agent_set_path", agent, path: bin })));
  assert.ok(first.every(reply => reply.ok), JSON.stringify(first));
  const saved = await exchange({ type: "hello" });
  for (const id of ["codex", "claude"]) assert.deepEqual(saved.agentDetails[id], { available: true, supportsSummarize: true, supportsCodeTask: true, source: "configured", path: manual });
  assert.equal(saved.agentDetails.cursor.supportsCodeTask, true);
  const settings = join(scratch, "ClearChat", "AgentBridge", "agent-paths.json");
  assert.deepEqual(JSON.parse(await readFile(settings, "utf8")), { codex: manual, claude: manual });
  const bogus = join(scratch, "text.exe");
  await writeFile(bogus, "not a PE executable");
  for (const path of ["relative.exe", bogus, `${manual} --flag`, scratch, `${manual}\n`])
    assert.deepEqual(await exchange({ type: "agent_set_path", agent: "codex", path }), { ok: false, code: "invalid_path" });
  assert.equal((await exchange({ type: "hello" })).agentDetails.codex.path, manual);
  assert.equal((await exchange({ type: "agent_set_path", agent: "codex", path: "" })).agentDetails.codex.source, "path");
  assert.equal((await exchange({ type: "agent_set_path", agent: "claude", path: "" })).agentDetails.claude.source, "path");
  assert.deepEqual(JSON.parse(await readFile(settings, "utf8")), {});
});

test("cancels only the matching running task and rejects cleanup while it owns the worktree", async () => {
  const repository = await testRepository();
  if (process.platform === "win32") {
    const launcher = fileURLToPath(new URL("./ClearChatAgentSetup.cs", import.meta.url));
    relay = join(scratch, "ClearChatAgentHost.exe");
    compileWindowsFixture(launcher, relay);
    await writeFile(join(scratch, "node-path.txt"), process.execPath);
  }
  const request = start(repository, { prompt: JSON.stringify({ task: true, hang: true }) });
  let during;
  const reply = await exchange(request, { launcher: relay, observe: (response, stdin) => {
    if (during || response.progress?.lastStep !== "working") return;
    const { base } = response.progress;
    during = exchange({ type: "task_cleanup", id: request.id, repository, base, discardChanges: true }).then(value => {
      const commands = Buffer.concat([packet({ type: "task_cancel", id: randomUUID() }), packet({ type: "task_cancel", id: request.id })]);
      stdin.write(commands.subarray(0, 3));
      stdin.write(commands.subarray(3));
      return value;
    });
  } });
  assert.deepEqual(await during, { ok: false, code: "busy" });
  assert.equal(reply.code, "cancelled");
  assert.ok(reply.result.files.includes("README.md"));
  assert.deepEqual(await exchange({ type: "task_cleanup", id: request.id, repository, base: reply.result.base, discardChanges: true }), { ok: true, cleaned: true });
});

test("streams bounded document progress, preserves result.md authority, and cancels through the native relay", async () => {
  const request = { type: "run", agent: "codex", runId: randomUUID(), prompt: JSON.stringify({ streamDocument: true }) };
  const updates = [];
  const result = await exchange(request, { launcher: relay, observe: reply => { if (reply.progress) updates.push(reply.progress); } });
  assert.deepEqual(result, { ok: true, markdown: "# Authoritative result\n\nSaved by Codex." });
  assert.deepEqual(updates[0], { phase: "thinking", cancellable: true });
  const writing = updates.find(progress => progress.phase === "writing");
  assert.ok(writing.charsGenerated > 700);
  assert.equal(writing.latestHeading, "Latest heading");
  assert.equal(writing.previewTail.length, 600);
  assert.match(writing.previewTail, /Visible plain$/u);
  assert.doesNotMatch(writing.previewTail, /https:\/\/|<b>/u);
  const cancelling = { ...request, runId: randomUUID(), prompt: JSON.stringify({ streamDocument: true, hang: true }) };
  const cancelled = await exchange(cancelling, { launcher: relay, observe: (reply, stdin) => {
    if (reply.progress?.phase === "writing") stdin.write(Buffer.concat([
      packet({ type: "run_cancel", runId: request.runId }), packet({ type: "run_cancel", runId: cancelling.runId }),
    ]));
  } });
  assert.deepEqual(cancelled, { ok: false, code: "cancelled" });
  const disconnected = await exchange(cancelling, { launcher: relay, observe: (reply, stdin) => {
    if (reply.progress?.phase === "writing") stdin.end();
  } });
  assert.deepEqual(disconnected, { ok: false, code: "cancelled" });
});

test("streams supported non-Codex output and refuses an incomplete final result", async () => {
  const markdown = "# Reviewed output\n\nComplete Markdown.";
  for (const [agent, prompt, expected] of [
    ["claude", { claudeStream: true }, "# Final Claude result\n\nComplete."],
    ["gemini", { markdown }, markdown], ["opencode", { markdown }, markdown], ["cursor", { markdown }, markdown],
  ]) {
    const updates = [];
    const result = await exchange({ type: "run", agent, runId: randomUUID(), prompt: JSON.stringify(prompt) },
      { observe: reply => { if (reply.progress) updates.push(reply.progress); } });
    assert.deepEqual(result, { ok: true, markdown: expected }, agent);
    assert.equal(updates[0]?.phase, "thinking", agent);
    assert.ok(updates.some(progress => progress.phase === "writing" && progress.previewTail), agent);
  }
  const broken = await exchange({ type: "run", agent: "claude", runId: randomUUID(), prompt: JSON.stringify({ claudeStream: true, broken: true }) });
  assert.equal(broken.code, "agent_failed");
});

test("does not delete paths outside the managed directory or follow a replaced worktree", async () => {
  const repository = await testRepository();
  const unrelated = await testRepository();
  const request = start(repository);
  const reply = await exchange(request);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const { worktree, branch, base } = reply.result;
  const target = { type: "task_cleanup", id: request.id, repository, base, discardChanges: true };
  assert.deepEqual(await exchange({ ...target, repository: unrelated }), { ok: false, code: "worktree" });
  assert.deepEqual(await exchange({ ...target, id: "../outside" }), { ok: false, code: "worktree" });
  const moved = join(scratch, "moved-worktree");
  assert.equal(dirname(await realpath(worktree)), await realpath(join(scratch, "ClearChat", "TaskWorktrees")));
  assert.equal(dirname(moved), scratch);
  git(repository, "worktree", "move", worktree, moved);
  await symlink(unrelated, worktree, process.platform === "win32" ? "junction" : "dir").catch(async error => {
    if (error.code !== "EPERM" && error.code !== "ENOTSUP") throw error;
    await mkdir(worktree);
    await writeFile(join(worktree, "README.md"), "Replacement\n");
  });
  assert.deepEqual(await exchange(target), { ok: false, code: "worktree" });
  assert.ok(["Original\n", "Replacement\n"].includes(await readFile(join(worktree, "README.md"), "utf8")));
  assert.equal(git(moved, "branch", "--show-current"), branch);
  assert.equal(await readFile(join(unrelated, "README.md"), "utf8"), "Original\n");
});
