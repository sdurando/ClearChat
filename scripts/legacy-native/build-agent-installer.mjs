import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const name = "ClearChat-Agent-Setup.exe";

export function agentInstaller() {
  const root = fileURLToPath(new URL(".", import.meta.url));
  let binary;
  function compile() {
    if (binary || process.platform !== "win32") return;
    const windows = process.env.WINDIR ?? "C:\\Windows";
    const compiler = ["Framework64", "Framework"].map(platform =>
      join(windows, "Microsoft.NET", platform, "v4.0.30319", "csc.exe")).find(existsSync);
    if (!compiler) throw new Error("The Windows .NET Framework compiler is needed for the ClearChat installer.");
    const temp = mkdtempSync(join(tmpdir(), "specleaf-installer-"));
    const output = join(temp, name);
    try {
      execFileSync(compiler, ["/nologo", "/target:winexe", "/codepage:65001", "/reference:System.Windows.Forms.dll", "/reference:System.Web.Extensions.dll",
        `/out:${output}`, ...["host", "discovery", "adapters"].map(component => `/resource:${join(root, `specleaf-agent-${component}.mjs`)},agent-${component}.mjs`),
        join(root, "ClearChatAgentSetup.cs")],
      { windowsHide: true, stdio: "pipe" });
      binary = readFileSync(output);
    } finally {
      if (existsSync(output)) unlinkSync(output);
      rmdirSync(temp);
    }
  }
  return {
    name: "specleaf-agent-installer",
    apply: "build",
    buildStart() {
      compile();
      if (binary) this.emitFile({ type: "asset", fileName: name, source: binary });
    },
  };
}
