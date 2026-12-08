import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const versions = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const matchPath = (path, pattern) => pattern.test(path.replaceAll("\\", "/"));
const validPath = path => typeof path === "string" && path.length <= 4096 && isAbsolute(path) &&
  !Array.from(path, character => character.charCodeAt(0)).some(code => code < 32 || code === 127);
const pathKey = path => process.platform === "win32" ? path.toLowerCase() : path;
const dedupe = paths => [...new Map(paths.filter(validPath).map(path => [pathKey(path), path])).values()];

async function childFolders(root, pattern) {
  if (!validPath(root)) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory() && pattern.test(entry.name)).map(entry => entry.name)
    .sort((a, b) => versions.compare(b, a)).slice(0, 24).map(name => join(root, name));
}

async function isFile(path) {
  return validPath(path) && await stat(path).then(info => info.isFile(), () => false);
}

async function executable(path) {
  return await isFile(path) && await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK).then(() => true, () => false);
}

function sourceFor(path, fallback) {
  if (matchPath(path, /\/(?:\.vscode(?:-insiders)?|\.cursor|\.windsurf)\/extensions\/openai\.chatgpt-/iu)) return "ide";
  if (matchPath(path, /\/(?:Microsoft\/WindowsApps\/|WindowsApps\/OpenAI\.Codex_|Programs\/(?:OpenAI[ -])?Codex(?:[ /]|$))/iu)) return "desktop";
  return fallback;
}

async function npmProgram(directory, spec) {
  for (const [name, entry] of spec.packages ?? []) {
    const root = join(directory, "node_modules", name);
    let path = join(root, entry);
    if (!await isFile(path)) {
      const manifest = join(root, "package.json");
      const info = await stat(manifest).catch(() => undefined);
      if (!info?.isFile() || info.size > 64 * 1024) continue;
      const bin = await readFile(manifest, "utf8").then(text => JSON.parse(text).bin).catch(() => undefined);
      const candidate = typeof bin === "string" ? bin : spec.commands.map(command => bin?.[command]).find(value => typeof value === "string");
      if (typeof candidate !== "string") continue;
      path = resolve(root, candidate);
      const member = relative(root, path);
      if (!member || member === ".." || member.startsWith(`..${sep}`) || isAbsolute(member) || !await isFile(path)) continue;
    }
    const extension = extname(path).toLowerCase();
    if (extension === ".exe") return firstProgram([path], "path");
    if (["", ".js", ".mjs", ".cjs"].includes(extension)) return { command: process.execPath, prefix: [path], path, source: "path" };
  }
}

async function firstProgram(paths, source) {
  for (const path of dedupe(paths)) if (await executable(path)) return { command: path, prefix: [], path, source: sourceFor(path, source) };
}

async function managedNodeBins(env, local, home) {
  const roaming = env.APPDATA;
  const pnpmRoots = dedupe([env.PNPM_HOME, local && join(local, "pnpm"), roaming && join(roaming, "pnpm")]);
  const fnmRoots = dedupe([env.FNM_DIR, env.FNM_DATA_DIR, local && join(local, "fnm"), roaming && join(roaming, "fnm"), join(home, ".fnm")]);
  const nvmRoots = dedupe([env.NVM_HOME, roaming && join(roaming, "nvm"), join(home, ".nvm")]);
  const [pnpm, fnm, nvm] = await Promise.all([
    Promise.all(pnpmRoots.map(async root => {
      const versions = await childFolders(join(root, "global"), /^(?:v?\d+)(?:[.-].+)?$/iu);
      const homes = await Promise.all(versions.map(dir => childFolders(dir, /^(?:[\da-f]{12,}|\d+)$/iu)));
      return [...versions, ...homes.flat()];
    })),
    Promise.all(fnmRoots.map(root => childFolders(join(root, "node-versions"), /^v\d+\./iu))),
    Promise.all(nvmRoots.map(root => childFolders(root, /^v\d+\./iu))),
  ]);
  return dedupe([roaming && join(roaming, "npm"), ...pnpmRoots, ...pnpm.flat(), env.VOLTA_HOME && join(env.VOLTA_HOME, "bin"),
    local && join(local, "Volta", "bin"), join(home, ".volta", "bin"), env.FNM_MULTISHELL_PATH,
    ...fnm.flat().map(dir => join(dir, "installation")), env.NVM_SYMLINK, ...nvm.flat(),
    env.SCOOP && join(env.SCOOP, "shims"), join(home, "scoop", "shims"), env.SCOOP_GLOBAL && join(env.SCOOP_GLOBAL, "shims"),
    env.BUN_INSTALL && join(env.BUN_INSTALL, "bin"), join(home, ".bun", "bin"), join(home, ".bun", "install", "global"),
    env.ProgramFiles && join(env.ProgramFiles, "nodejs"), local && join(local, "Microsoft", "WinGet", "Links")]);
}

const desktopBins = root => ["app/resources", "app/resources/bin", "resources", "resources/bin", "resources/app.asar.unpacked/bin", "bin", ""]
  .map(part => join(root, part, "codex.exe"));

async function codexDesktop(env, local, appxLocations) {
  const packages = (await Promise.all(dedupe([env.ProgramFiles, env.ProgramW6432]).map(dir =>
    childFolders(join(dir, "WindowsApps"), /^OpenAI\.Codex_\d/iu)))).flat();
  const localRoots = local ? ["Programs/Codex", "Programs/OpenAI Codex", "Programs/OpenAI/Codex", "Codex"].map(part => join(local, part)) : [];
  const versions = (await Promise.all(localRoots.map(dir => childFolders(dir, /^app-\d/iu)))).flat();
  const program = await firstProgram([...packages, ...versions, ...localRoots].flatMap(desktopBins), "desktop");
  if (program) return program;
  // WindowsApps can deny directory enumeration even when the current user's package binary is accessible.
  return firstProgram((await appxLocations()).flatMap(desktopBins), "desktop");
}

async function installedAppx(env) {
  const command = env.SystemRoot && join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (!validPath(command)) return [];
  const query = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -ExpandProperty InstallLocation";
  try {
    const result = await exec(command, ["-NoProfile", "-NonInteractive", "-Command", query], { timeout: 1600, maxBuffer: 32_768, windowsHide: true });
    return dedupe(result.stdout.split(/\r?\n/u).map(line => line.trim())).slice(0, 8);
  } catch { return []; }
}

async function codexIde(home, arch) {
  const roots = [".vscode", ".vscode-insiders", ".cursor", ".windsurf"].map(dir => join(home, dir, "extensions"));
  const extensions = (await Promise.all(roots.map(root => childFolders(root, /^openai\.chatgpt-\d/iu)))).flat()
    .sort((a, b) => versions.compare(b.split(/[\\/]/u).at(-1), a.split(/[\\/]/u).at(-1)));
  const architectures = arch === "arm64" ? ["windows-aarch64", "windows-arm64", "windows-x86_64"] : ["windows-x86_64", "win32-x64"];
  return firstProgram(extensions.flatMap(dir => architectures.map(architecture => join(dir, "bin", architecture, "codex.exe"))), "ide");
}

async function validOverride(path) {
  const windows = process.platform === "win32";
  if (!validPath(path) || windows && (!/^[a-z]:[\\/]/iu.test(path) || extname(path).toLowerCase() !== ".exe")) return;
  const resolved = await realpath(path).catch(() => undefined);
  if (!await executable(resolved) || windows && (!/^[a-z]:[\\/]/iu.test(resolved) || extname(resolved).toLowerCase() !== ".exe")) return;
  if (!windows) return resolved;
  const file = await open(resolved, "r").catch(() => undefined);
  if (!file) return;
  try {
    const header = Buffer.alloc(64);
    if ((await file.read(header, 0, 64, 0)).bytesRead !== 64 || header.readUInt16LE(0) !== 0x5a4d) return;
    const offset = header.readUInt32LE(60);
    const pe = Buffer.alloc(24);
    if (offset < 64 || offset > 1024 * 1024 || (await file.read(pe, 0, 24, offset)).bytesRead !== 24 || pe.readUInt32LE(0) !== 0x4550) return;
    const flags = pe.readUInt16LE(22);
    if ([0x14c, 0x8664, 0xaa64, 0xa641].includes(pe.readUInt16LE(4)) && flags & 0x02 && !(flags & 0x2000)) return resolved;
  } finally { await file.close(); }
}

export function createAgentDiscovery(registry, settings, { env = process.env, home = homedir(), legacySettings, appxLocations = () => installedAppx(env) } = {}) {
  const windows = process.platform === "win32";
  const local = env.LOCALAPPDATA;
  const pathDirectories = dedupe([...(env.PATH ?? "").split(delimiter).map(path => path.trim().replace(/^"|"$/gu, "")), join(home, ".local", "bin")]);
  let globalBins;
  async function readPaths(path) {
    const info = await lstat(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (!info) return;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw Error("settings_unavailable");
    const data = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/u, ""));
    const result = {};
    for (const agent of Object.keys(registry)) if (Object.hasOwn(data, agent) && validPath(data[agent])) result[agent] = data[agent];
    return result;
  }
  const configuredPaths = async () => await readPaths(settings) ?? (legacySettings ? await readPaths(legacySettings) : undefined) ?? {};
  async function findAgent(name, paths) {
    if (!Object.hasOwn(registry, name)) return;
    const spec = registry[name];
    paths ??= await configuredPaths().catch(() => ({}));
    const configured = await validOverride(paths[name]).catch(() => undefined);
    if (configured) return { command: configured, prefix: [], path: configured, source: "configured" };
    const basenames = spec.commands.map(command => windows ? `${command}.exe` : command);
    const fromBins = async directories => {
      for (const directory of directories) {
        const aliasDirectory = windows && name === "codex" && matchPath(directory, /\/Microsoft\/WindowsApps\/?$/iu);
        const program = !aliasDirectory && await firstProgram(basenames.map(command => join(directory, command)), "path");
        if (program) return program;
        if (windows) {
          const pkg = await npmProgram(directory, spec);
          if (pkg) return pkg;
        }
      }
    };
    const onPath = await fromBins(pathDirectories);
    if (onPath) return onPath;
    if (windows) {
      globalBins ??= managedNodeBins(env, local, home);
      const managed = await fromBins(await globalBins);
      if (managed) return managed;
      if (name === "codex") return await codexDesktop(env, local, appxLocations) ?? await codexIde(home, process.arch)
        ?? await firstProgram([local && join(local, "Microsoft", "WindowsApps", "codex.exe"),
          ...pathDirectories.filter(dir => matchPath(dir, /\/Microsoft\/WindowsApps\/?$/iu)).map(dir => join(dir, "codex.exe"))], "desktop");
      if (name === "claude") {
        const cliRoots = dedupe([join(home, ".claude", "local"), join(home, ".local", "share", "claude"), local && join(local, "ClaudeCode"),
          ...["Claude Code", "ClaudeCode", "claude-code"].map(name => local && join(local, "Programs", name))]);
        const cliVersions = (await Promise.all(cliRoots.map(root => childFolders(join(root, "versions"), /^\d/iu)))).flat();
        const desktopRoots = dedupe([local && join(local, "Anthropic", "Claude"), local && join(local, "AnthropicClaude")]);
        const releases = (await Promise.all(desktopRoots.map(root => childFolders(root, /^app-\d/iu)))).flat();
        return firstProgram([...cliRoots, ...cliVersions].flatMap(dir => [join(dir, "claude.exe"), join(dir, "bin", "claude.exe")])
          .concat([...desktopRoots, ...releases].flatMap(dir => ["bin/claude.exe", "resources/claude.exe", "resources/bin/claude.exe"]
            .map(file => join(dir, file)))), "desktop");
      }
    }
    if (name === "cursor") {
      const roots = dedupe([local && join(local, "cursor-agent"), join(home, ".local", "share", "cursor-agent"),
        join(home, ".cursor", "bin"), local && join(local, "Programs", "cursor-agent")]);
      const releases = (await Promise.all(roots.map(root => childFolders(join(root, "versions"), /^\d/iu)))).flat();
      const official = await firstProgram([...roots, ...releases].flatMap(dir => [...basenames, windows ? "agent.exe" : "agent"].map(file => join(dir, file))), "path");
      if (official) return official;
      for (const directory of pathDirectories.slice(0, 32)) {
        const path = join(directory, windows ? "agent.exe" : "agent");
        if (!await executable(path)) continue;
        const target = await realpath(path).catch(() => path);
        if (matchPath(target, /\/cursor-agent(?:\/|[.])/iu)) return { command: path, prefix: [], path, source: "path" };
        // A generic executable named agent is only accepted when the CLI identifies itself as Cursor.
        try {
          const help = await exec(path, ["--help"], { timeout: 600, maxBuffer: 32_768, windowsHide: true });
          if (/\bcursor(?:[ -]agent|[ -]cli)\b/iu.test(help.stdout + help.stderr)) return { command: path, prefix: [], path, source: "path" };
        } catch { /* An unrelated agent command is not a Cursor installation. */ }
        break;
      }
    }
  }

  async function listAgents(codeOnly = false) {
    const paths = await configuredPaths().catch(() => ({}));
    const rows = await Promise.all(Object.entries(registry).map(async ([name, spec]) => {
      const program = !codeOnly || spec.codeTask ? await findAgent(name, paths) : undefined;
      const capabilities = program && spec.probe ? await spec.probe(program)
        : { supportsSummarize: Boolean(spec.summarize) && !spec.probe, supportsCodeTask: Boolean(spec.codeTask) && !spec.probe };
      return [name, { available: Boolean(program), ...capabilities,
        ...(program && { source: program.source, path: program.path }) }];
    }));
    const agents = rows.filter(([, detail]) => detail.available && (codeOnly ? detail.supportsCodeTask : detail.supportsSummarize)).map(([name]) => name);
    return codeOnly ? { ok: true, agents } : { ok: true, agents, agentDetails: Object.fromEntries(rows) };
  }

  async function setPath(agent, path) {
    if (!Object.hasOwn(registry, agent) || typeof path !== "string") return { ok: false, code: "invalid_path" };
    const validated = path === "" ? "" : await validOverride(path).catch(() => undefined);
    if (validated === undefined) return { ok: false, code: "invalid_path" };
    const directory = dirname(settings);
    const lock = `${settings}.lock`, temporary = `${settings}.${randomUUID()}.tmp`;
    let locked = false;
    try {
      await mkdir(directory, { recursive: true });
      if (relative(directory, await realpath(directory)) || !(await lstat(directory)).isDirectory()) throw Error("settings_unavailable");
      for (let attempt = 0; attempt < 25; attempt++) {
        try { await writeFile(lock, "", { flag: "wx", mode: 0o600 }); locked = true; break; }
        catch (error) { if (error.code !== "EEXIST") throw error; await delay(35); }
      }
      if (!locked) throw Error("settings_unavailable");
      const paths = await configuredPaths();
      if (validated) paths[agent] = validated;
      else delete paths[agent];
      await writeFile(temporary, `${JSON.stringify(paths, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      await rename(temporary, settings);
    } catch { return { ok: false, code: "settings_unavailable" }; }
    finally {
      await unlink(temporary).catch(() => undefined);
      if (locked) await unlink(lock).catch(() => undefined);
    }
    return listAgents();
  }
  return { findAgent, listAgents, setPath };
}
