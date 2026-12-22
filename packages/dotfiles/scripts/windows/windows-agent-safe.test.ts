import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const profile = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows/Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
);
const fishConfig = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows/private_dot_config/private_fish/config.fish.tmpl",
);
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

test("Windows Codex wrappers leave syntax colors to Codex and keep Herdr launches local", async () => {
  const powershell = await Bun.file(profile).text();
  const fish = await Bun.file(fishConfig).text();
  const wrappers = [
    powershell.slice(
      powershell.indexOf("if ($agent -eq 'codex')"),
      powershell.indexOf("} elseif ($agent -eq 'muse')"),
    ),
    fish.slice(
      fish.indexOf("command -q codex; and function codex"),
      fish.indexOf(
        "\nend",
        fish.indexOf("command -q codex; and function codex"),
      ),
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
  if (start === -1 || end === -1)
    throw new Error("Missing agent safety functions");
  const script = `${text.slice(start, end)}\ntry { Get-AgentSafeFlags -Name ${quote(name)} -Arguments @(${args.map((arg) => quote(arg)).join(",")}) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 2 }`;
  const result = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", script], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    code: result.exitCode,
    error: new TextDecoder().decode(result.stderr),
  };
}

test.skipIf(process.platform !== "win32")(
  "Windows safe mode protects prompts and rejects bypass flags",
  async () => {
    for (const flag of ["--auto", "--auto=true", "-y", "--yolo"]) {
      const result = await safeFlags("kimi", [flag]);
      expect(result.code).toBe(2);
      expect(result.error).toContain("conflicts with AGENT_SAFE");
    }
    const kimiPrompt = await safeFlags("kimi", ["--", "--auto"]);
    const codexPrompt = await safeFlags("codex", [
      "--",
      "Explain sandbox_mode",
    ]);
    const codexOverride = await safeFlags("codex", [
      "-c",
      'sandbox_mode="danger-full-access"',
    ]);
    const codexInlineOverride = await safeFlags("codex", [
      '--config=sandbox_mode="danger-full-access"',
    ]);
    const museBypass = await safeFlags("muse", ["--disable-sandbox"]);
    expect(kimiPrompt.code).toBe(0);
    expect(codexPrompt.code).toBe(0);
    expect(codexOverride.code).toBe(2);
    expect(codexInlineOverride.code).toBe(2);
    expect(museBypass.code).toBe(2);
  },
  30_000,
);

test("Windows fish Muse wrapper resolves muse-bin-<version>.exe from .muse-version", async () => {
  const fish = await Bun.file(fishConfig).text();
  expect(fish).toContain("function __muse_binary");
  expect(fish).toContain(".muse-version");
  expect(fish).toContain("muse-bin-$muse_version.exe");
});

test("Windows PowerShell and fish launchers generate AGENT_LAUNCH_ID before calling toolkit llm proxy env", async () => {
  const powershell = await Bun.file(profile).text();
  const psLaunchIdx = powershell.indexOf("$set['AGENT_LAUNCH_ID'] = $launchId");
  const psProxyIdx = powershell.indexOf("llm proxy env $Name --format json");
  expect(psLaunchIdx).toBeGreaterThan(-1);
  expect(psProxyIdx).toBeGreaterThan(psLaunchIdx);
  expect(powershell.slice(psLaunchIdx, psProxyIdx + 80)).toContain(
    "'--launch-id', $launchId",
  );
  expect(powershell.slice(psLaunchIdx, psProxyIdx + 80)).toContain(
    "'--terminal-id', $terminal",
  );

  const fish = await Bun.file(fishConfig).text();
  const fishExec = fish.slice(fish.indexOf("function __agent_exec"));
  const fishLaunchIdx = fishExec.indexOf("set -l launch");
  const fishProxyIdx = fishExec.indexOf(
    "command toolkit llm proxy env $proxy_args",
  );
  expect(fishLaunchIdx).toBeGreaterThan(-1);
  expect(fishProxyIdx).toBeGreaterThan(fishLaunchIdx);
  const fishProxyBlock = fishExec.slice(fishLaunchIdx, fishProxyIdx + 60);
  expect(fishProxyBlock).toContain('--launch-id "$launch"');
  expect(fishProxyBlock).toContain('--terminal-id "$HC_TERMINAL_ID"');
});

const windowsFishExe = String.raw`C:\msys64\usr\bin\fish.exe`;
const hasWindowsFish =
  process.platform === "win32" && (await Bun.file(windowsFishExe).exists());

test.skipIf(!hasWindowsFish)(
  "Windows fish Muse wrapper launches muse-bin-<version>.exe when only muse.cmd is installed",
  async () => {
    const fishExe = windowsFishExe;

    const root = await mkdtemp(path.join(tmpdir(), "fish-muse-wrapper-"));
    try {
      const museDir = path.join(root, "muse");
      const emptyLocalAppData = path.join(root, "empty-localappdata");
      await Promise.all([
        mkdir(museDir, { recursive: true }),
        mkdir(emptyLocalAppData, { recursive: true }),
      ]);
      const fakeVersion = "1.5.0-R11039.1";
      await Bun.write(
        path.join(museDir, "muse.cmd"),
        "@echo off\r\nexit /b 99\r\n",
      );
      await Bun.write(path.join(museDir, ".muse-version"), `${fakeVersion}\n`);

      const stubCs = path.join(root, "MuseStub.cs");
      const stubExe = path.join(museDir, `muse-bin-${fakeVersion}.exe`);
      await Bun.write(
        stubCs,
        [
          "using System;",
          "class P {",
          "  static void Main(string[] args) {",
          '    Console.WriteLine("OPENAI_API_KEY=" + (Environment.GetEnvironmentVariable("OPENAI_API_KEY") ?? ""));',
          '    foreach (var a in args) Console.WriteLine("ARG=" + a);',
          "  }",
          "}",
        ].join("\n") + "\n",
      );
      const cscPath = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "Microsoft.NET",
        "Framework64",
        "v4.0.30319",
        "csc.exe",
      );
      const compiled = Bun.spawnSync(
        [cscPath, "/nologo", `/out:${stubExe}`, stubCs],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(compiled.exitCode, new TextDecoder().decode(compiled.stderr)).toBe(
        0,
      );

      const fishConfigPosix = fishConfig.replaceAll("\\", "/");
      const system32 = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "System32",
      );

      function runFish(
        command: string,
        options: { includeMuseOnPath: boolean; agentSafe?: boolean },
      ) {
        const pathEntries = [
          String.raw`C:\msys64\usr\bin`,
          ...(options.includeMuseOnPath ? [museDir] : []),
          system32,
        ].join(";");
        const result = Bun.spawnSync(
          [
            fishExe,
            "--no-config",
            "-c",
            `source (/usr/bin/cygpath -u ${quote(fishConfigPosix)}); ${command}`,
          ],
          {
            env: {
              ...Bun.env,
              MSYS2_PATH_TYPE: "inherit",
              PATH: pathEntries,
              Path: pathEntries,
              LOCALAPPDATA: emptyLocalAppData,
              OPENAI_API_KEY: "should-be-scrubbed",
              AGENT_SAFE: options.agentSafe ? "1" : "",
              HC_TERMINAL_ID: "",
            },
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          },
        );
        return {
          code: result.exitCode,
          stdout: new TextDecoder()
            .decode(result.stdout)
            .replaceAll("\r\n", "\n")
            .trim(),
          stderr: new TextDecoder()
            .decode(result.stderr)
            .replaceAll("\r\n", "\n")
            .trim(),
        };
      }

      const versionRun = runFish("muse --version", { includeMuseOnPath: true });
      expect(versionRun.code, versionRun.stderr).toBe(0);
      expect(versionRun.stdout.split("\n")).toEqual([
        "OPENAI_API_KEY=",
        "ARG=--version",
      ]);

      const promptRun = runFish("muse hello", { includeMuseOnPath: true });
      expect(promptRun.code, promptRun.stderr).toBe(0);
      const promptLines = promptRun.stdout.split("\n");
      expect(promptLines.slice(0, 4)).toEqual([
        "OPENAI_API_KEY=",
        "ARG=--yolo",
        "ARG=--disable-sandbox",
        "ARG=-c",
      ]);
      expect(promptLines[4]).toMatch(
        /^ARG=tui\.theme="catppuccin-(latte|mocha)"$/,
      );
      expect(promptLines[5]).toBe("ARG=hello");

      const execRun = runFish("muse exec hello", { includeMuseOnPath: true });
      expect(execRun.code, execRun.stderr).toBe(0);
      const execLines = execRun.stdout.split("\n");
      expect(execLines.slice(0, 5)).toEqual([
        "OPENAI_API_KEY=",
        "ARG=exec",
        "ARG=--yolo",
        "ARG=--disable-sandbox",
        "ARG=-c",
      ]);
      expect(execLines[5]).toMatch(
        /^ARG=tui\.theme="catppuccin-(latte|mocha)"$/,
      );
      expect(execLines[6]).toBe("ARG=hello");

      const safeBlocked = runFish("muse --disable-sandbox", {
        includeMuseOnPath: true,
        agentSafe: true,
      });
      expect(safeBlocked.code).toBe(2);
      expect(safeBlocked.stderr).toContain("conflicts with AGENT_SAFE");

      const safePrompt = runFish("muse hello", {
        includeMuseOnPath: true,
        agentSafe: true,
      });
      expect(safePrompt.code, safePrompt.stderr).toBe(0);
      const safeLines = safePrompt.stdout.split("\n");
      expect(safeLines.slice(0, 2)).toEqual(["OPENAI_API_KEY=", "ARG=-c"]);
      expect(safeLines[2]).toMatch(
        /^ARG=tui\.theme="catppuccin-(latte|mocha)"$/,
      );
      expect(safeLines[3]).toBe("ARG=hello");

      const absentRun = runFish("functions -q muse", {
        includeMuseOnPath: false,
      });
      expect(absentRun.code).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
