import { expect, test } from "vitest";
import path from "node:path";

const profile = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows/Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
);
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

test("Windows Codex wrappers leave syntax colors to Codex and keep Herdr launches local", async () => {
  const powershell = await Bun.file(profile).text();
  const fish = await Bun.file(
    path.resolve(
      import.meta.dirname,
      "../../../dotfiles-windows/private_dot_config/private_fish/config.fish.tmpl",
    ),
  ).text();
  const wrappers = [
    powershell.slice(
      powershell.indexOf("if ($agent -eq 'codex')"),
      powershell.indexOf("} elseif ($agent -eq 'muse')"),
    ),
    fish.slice(
      fish.indexOf("command -q codex; and function codex"),
      fish.indexOf("\nend", fish.indexOf("command -q codex; and function codex")),
    ),
  ];
  for (const wrapper of wrappers) {
    expect(wrapper).toContain("--no-daemon");
    expect(wrapper).toContain("features.memories=false");
    expect(wrapper).not.toContain("tui.theme");
    expect(wrapper).not.toContain("AppsUseLightTheme");
  }
});

async function safeFlags(name: string, args: readonly string[]) {
  const text = await Bun.file(profile).text();
  const start = text.indexOf("function Get-AgentSafeFlags {");
  const end = text.indexOf("function Invoke-AgentCli {", start);
  if (start === -1 || end === -1) throw new Error("Missing agent safety functions");
  const script = `${text.slice(start, end)}\ntry { Get-AgentSafeFlags -Name ${quote(name)} -Arguments @(${args.map((arg) => quote(arg)).join(",")}) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 2 }`;
  const result = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", script], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    error: new TextDecoder().decode(result.stderr),
  };
}

test.skipIf(process.platform !== "win32")("Windows safe mode protects prompts and rejects bypass flags", async () => {
  for (const flag of ["--auto", "--auto=true", "-y", "--yolo"]) {
    const result = await safeFlags("kimi", [flag]);
    expect(result.code).toBe(2);
    expect(result.error).toContain("conflicts with AGENT_SAFE");
  }
  const kimiPrompt = await safeFlags("kimi", ["--", "--auto"]);
  const codexPrompt = await safeFlags("codex", ["--", "Explain sandbox_mode"]);
  const codexOverride = await safeFlags("codex", ["-c", 'sandbox_mode="danger-full-access"']);
  const codexInlineOverride = await safeFlags("codex", ['--config=sandbox_mode="danger-full-access"']);
  const museBypass = await safeFlags("muse", ["--disable-sandbox"]);
  expect(kimiPrompt.code).toBe(0);
  expect(codexPrompt.code).toBe(0);
  expect(codexOverride.code).toBe(2);
  expect(codexInlineOverride.code).toBe(2);
  expect(museBypass.code).toBe(2);
}, 30_000);
