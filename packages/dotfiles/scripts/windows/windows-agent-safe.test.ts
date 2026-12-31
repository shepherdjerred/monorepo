import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { compileCsharpStub } from "./csharp-stub.ts";

const profile = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows/Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
);
const fishConfig = path.resolve(
  import.meta.dirname,
  "../../../dotfiles-windows/private_dot_config/private_fish/config.fish.tmpl",
);
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const retiredApiKeys = ["MOONSHOT_API_KEY", "KIMI_API_KEY", "CURSOR_API_KEY"];

test.skipIf(process.platform !== "win32")(
  "PowerShell keeps retired provider credentials on the scrub list",
  async () => {
    const text = await Bun.file(profile).text();
    const start = text.indexOf("$script:AgentScrubbed =");
    const end = text.indexOf("function Get-AgentSafeFlags", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const result = Bun.spawnSync(
      [
        "pwsh",
        "-NoProfile",
        "-Command",
        `${text.slice(start, end)}\n$script:AgentScrubbed`,
      ],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString().split(/\r?\n/u)).toEqual(
      expect.arrayContaining(retiredApiKeys),
    );
  },
);

test("Windows Codex wrappers leave syntax colors to Codex and keep Herdr launches local", async () => {
  const powershell = await Bun.file(profile).text();
  const fish = await Bun.file(fishConfig).text();
  const wrappers = [
    powershell.slice(
      powershell.indexOf("if ($agent -eq 'codex')"),
      powershell.indexOf("} elseif ($agent -eq 'muse')"),
    ),
    fish.slice(
      fish.indexOf("; and function codex"),
      fish.indexOf("\nend", fish.indexOf("; and function codex")),
    ),
  ];
  for (const wrapper of wrappers) {
    expect(wrapper).toContain("--no-daemon");
    expect(wrapper).toContain("features.memories=false");
    expect(wrapper).not.toContain("tui.theme");
    expect(wrapper).not.toContain("AppsUseLightTheme");
  }
});

type SafeFlagCase = {
  readonly name: string;
  readonly args: readonly string[];
};

const SafeFlagResultSchema = z.object({
  code: z.number(),
  error: z.string(),
});

async function runSafeFlagBatch(cases: readonly SafeFlagCase[]) {
  const text = await Bun.file(profile).text();
  const start = text.indexOf("function Get-AgentSafeFlags {");
  const end = text.indexOf("function Invoke-AgentCli {", start);
  if (start === -1 || end === -1)
    throw new Error("Missing agent safety functions");
  const invocations = cases.map(
    ({ name, args }) =>
      `try { $null = Get-AgentSafeFlags -Name ${quote(name)} -Arguments @(${args.map((arg) => quote(arg)).join(",")}); [PSCustomObject]@{ code = 0; error = '' } } catch { [PSCustomObject]@{ code = 2; error = $_.Exception.Message } }`,
  );
  const script = `${text.slice(start, end)}\n@(\n${invocations.join("\n")}\n) | ConvertTo-Json -Compress`;
  const result = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", script], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  const parsed: unknown = JSON.parse(new TextDecoder().decode(result.stdout));
  return z
    .array(SafeFlagResultSchema)
    .parse(Array.isArray(parsed) ? parsed : [parsed]);
}

test("Windows agent wrappers set real cat.exe paths for PAGER/GIT_PAGER and expose gs alias", async () => {
  const [powershell, fish] = await Promise.all([
    Bun.file(profile).text(),
    Bun.file(fishConfig).text(),
  ]);
  expect(powershell).toContain(String.raw`usr\bin\cat.exe`);
  expect(powershell).toContain("PAGER = $catExe; GIT_PAGER = $gitPager");
  expect(powershell).not.toContain("PAGER = 'cat'");
  expect(powershell).toContain("Set-Alias -Name gs -Value git-spice");

  expect(fish).toContain("(/usr/bin/cygpath -m /usr/bin/cat.exe)");
  expect(fish).toContain("(/usr/bin/cygpath -m /usr/bin/true.exe)");
  expect(fish).toContain("PAGER=$pager GIT_PAGER=$pager");
  expect(fish).not.toContain("PAGER=cat");
});

test.skipIf(process.platform !== "win32")(
  "chezmoi diff succeeds when PAGER is Git's cat.exe executable",
  async () => {
    const gitExe = Bun.which("git");
    if (gitExe === null) throw new Error("git not found on PATH");
    let dir = path.dirname(gitExe);
    let catExe = "";
    while (dir !== path.dirname(dir)) {
      const candidate = path.join(dir, "usr", "bin", "cat.exe");
      if (await Bun.file(candidate).exists()) {
        catExe = candidate;
        break;
      }
      dir = path.dirname(dir);
    }
    expect(catExe).not.toBe("");

    const dest = await mkdtemp(path.join(tmpdir(), "chezmoi-pager-"));
    try {
      const windowsSource = path.resolve(
        import.meta.dirname,
        "../../../dotfiles-windows",
      );
      const target = path.join(dest, ".gitconfig");
      const result = Bun.spawnSync(
        [
          "chezmoi",
          "--source",
          windowsSource,
          "--destination",
          dest,
          "diff",
          target,
        ],
        {
          env: { ...Bun.env, PAGER: catExe },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
      expect(new TextDecoder().decode(result.stdout)).toContain("[user]");
    } finally {
      await rm(dest, { recursive: true, force: true });
    }
  },
  30_000,
);

test.skipIf(process.platform !== "win32")(
  "Windows safe mode protects prompts and rejects bypass flags",
  async () => {
    const museFlags = ["--yolo", "--yolo=true", "--disable-sandbox"] as const;
    const results = await runSafeFlagBatch([
      ...museFlags.map((flag) => ({ name: "muse", args: [flag] })),
      { name: "muse", args: ["--", "--yolo"] },
      { name: "codex", args: ["--", "Explain sandbox_mode"] },
      { name: "codex", args: ["-c", 'sandbox_mode="danger-full-access"'] },
      { name: "codex", args: ['--config=sandbox_mode="danger-full-access"'] },
    ]);
    for (let i = 0; i < museFlags.length; i += 1) {
      expect(results[i]?.code).toBe(2);
      expect(results[i]?.error).toContain("conflicts with AGENT_SAFE");
    }
    const [musePrompt, codexPrompt, codexOverride, codexInlineOverride] =
      results.slice(museFlags.length);
    expect(musePrompt?.code).toBe(0);
    expect(codexPrompt?.code).toBe(0);
    expect(codexOverride?.code).toBe(2);
    expect(codexInlineOverride?.code).toBe(2);
  },
  30_000,
);

test("Windows fish Muse wrapper resolves muse-bin-<version>.exe from .muse-version", async () => {
  const fish = await Bun.file(fishConfig).text();
  expect(fish).toContain("function __muse_binary");
  expect(fish).toContain(".muse-version");
  expect(fish).toContain("muse-bin-$muse_version.exe");
});

test("Windows PowerShell and fish generate AGENT_LAUNCH_ID before calling the compiled launcher", async () => {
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
    'command "$proxy_command" llm proxy env $proxy_args',
  );
  expect(fishLaunchIdx).toBeGreaterThan(-1);
  expect(fishProxyIdx).toBeGreaterThan(fishLaunchIdx);
  const fishProxyBlock = fishExec.slice(fishLaunchIdx, fishProxyIdx + 60);
  expect(fishProxyBlock).toContain('--launch-id "$launch"');
  expect(fishProxyBlock).toContain('--terminal-id "$HC_TERMINAL_ID"');
});

test("Windows launchers check NO_GATEWAY before applying proxy configuration", async () => {
  const sources = await Promise.all([
    Bun.file(profile).text(),
    Bun.file(fishConfig).text(),
    Bun.file(
      new URL(
        "../../../dotfiles-windows/dot_local/share/agent-bin/agent-exec.cmd",
        import.meta.url,
      ),
    ).text(),
  ]);
  for (const source of sources) {
    const directStart = source.indexOf("NO_GATEWAY");
    const proxyStart = source.indexOf("if ", directStart);
    const proxyConfig = source.indexOf("LLM_GATEWAY_PROXY_URL", directStart);
    expect(directStart).toBeGreaterThan(-1);
    expect(proxyStart).toBeGreaterThan(directStart);
    expect(proxyConfig).toBeGreaterThan(proxyStart);
    const direct = source.slice(directStart, proxyConfig);
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) {
      expect(direct).toContain(key);
    }
    expect(direct).toContain("leader-no-gateway.sock");
  }
});

test("Windows agent-bin shims reach the real CLI through llm-proxy", async () => {
  const winRoot = path.resolve(
    import.meta.dirname,
    "../../../dotfiles-windows",
  );
  const read = (file: string) => Bun.file(path.join(winRoot, file)).text();
  const agentBin = "dot_local/share/agent-bin";
  const runner = await read(`${agentBin}/agent-exec.cmd`);

  expect(runner).toContain('if /i not "%%~dpP"=="%~dp0"');
  expect(runner).toContain("llm proxy env %_AGENT_SHIM_CLI% --format cmd");
  expect(runner).toContain("if not defined _AGENT_SHIM_OK exit /b 1");
  // Plain `where NAME` searches the current directory before PATH.
  const lookups = runner.match(/where\.exe \S+/gu);
  expect(lookups).toEqual([
    "where.exe $_AGENT_SHIM_PATH:%_AGENT_SHIM_CLI%",
    "where.exe $_AGENT_SHIM_PATH:toolkit.exe",
  ]);
  expect(runner).toContain("call :keep_absolute");
  // `call` would re-parse the user's arguments.
  expect(runner).not.toMatch(/^\s*call .*%\*/mu);

  for (const cli of ["claude", "codex", "agy", "grok", "agent", "muse"]) {
    const shim = await read(`${agentBin}/${cli}.cmd`);
    expect(shim).toContain(`set "_AGENT_SHIM_CLI=${cli}"`);
    expect(shim).toContain('"%_AGENT_SHIM_DIR%agent-exec.cmd" %*');
  }
  for (const cli of ["claude", "codex", "agy", "grok", "agent"]) {
    expect(await read(`${agentBin}/${cli}`)).toContain(
      `exec "\${0%/*}/proxy-exec" ${cli} "$@"`,
    );
  }

  expect(await read("run_after_sync-winget-shims.ps1.tmpl")).toContain(
    "@($agentBin, $localBin)",
  );
  // The fish and PowerShell launchers apply the proxy themselves, so they must
  // look past the shims.
  expect(
    await read("private_dot_config/private_fish/config.fish.tmpl"),
  ).toContain("set -l executable (__agent_binary $name)");
  expect(await Bun.file(profile).text()).toContain(
    "$exe = Resolve-RealAgentCommand -Name $Name",
  );
});

const batchPrinting = (text: string) => `@echo off\r\necho ${text}\r\n`;

test.skipIf(process.platform !== "win32")(
  "Windows shims never run a CLI from the current directory",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "agent-shim-cwd-"));
    try {
      const shims = path.join(root, "agent-bin");
      const bin = path.join(root, "real bin (x86)");
      const repo = path.join(root, "cloned-repo");
      await Promise.all(
        [shims, bin, path.join(repo, "sub")].map((directory) =>
          mkdir(directory, { recursive: true }),
        ),
      );
      const source = path.resolve(
        import.meta.dirname,
        "../../../dotfiles-windows/dot_local/share/agent-bin",
      );
      for (const file of ["agent-exec.cmd", "claude.cmd"]) {
        await Bun.write(
          path.join(shims, file),
          Bun.file(path.join(source, file)),
        );
      }
      await Bun.write(path.join(repo, "claude.cmd"), batchPrinting("PLANTED"));
      await Bun.write(
        path.join(repo, "sub", "claude.cmd"),
        batchPrinting("PLANTED"),
      );
      const system32 = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "System32",
      );
      const cmdExe = path.join(system32, "cmd.exe");
      // where.exe rejects toolkit's arguments, so running it stops the launch.
      await Bun.write(
        path.join(repo, "toolkit.exe"),
        Bun.file(path.join(system32, "where.exe")),
      );

      const run = (entries: readonly string[], noGateway = "") => {
        const PATH = entries.join(";");
        const result = Bun.spawnSync(
          [cmdExe, "/d", "/c", path.join(shims, "claude.cmd"), "hi"],
          {
            cwd: repo,
            env: {
              SystemRoot: Bun.env["SystemRoot"],
              ComSpec: cmdExe,
              PATHEXT: ".COM;.EXE;.BAT;.CMD",
              USERPROFILE: root,
              LLM_GATEWAY_PROXY_URL: "http://127.0.0.1:9",
              NO_GATEWAY: noGateway,
              HTTPS_PROXY: "http://127.0.0.1:9",
              PATH,
            },
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          },
        );
        return {
          exitCode: result.exitCode,
          stdout: result.stdout.toString().trim(),
        };
      };

      for (const relative of [".", "", "sub", String.raw`.\sub`]) {
        expect(run([shims, relative]), relative).toEqual({
          exitCode: 127,
          stdout: "",
        });
      }
      await Bun.write(path.join(bin, "claude.cmd"), batchPrinting("REAL"));
      for (const relative of [".", "", "sub"]) {
        expect(run([shims, relative, bin]), relative).toEqual({
          exitCode: 0,
          stdout: "REAL",
        });
      }
      await compileCsharpStub(
        path.join(root, "FailingToolkit.cs"),
        path.join(bin, "toolkit.exe"),
        "class FailingToolkit { static int Main() { return 99; } }",
      );
      await Bun.write(
        path.join(bin, "claude.cmd"),
        "@echo off\r\nif defined HTTPS_PROXY exit /b 95\r\necho DIRECT\r\n",
      );
      const blocked = run([shims, bin]);
      expect(blocked.exitCode).not.toBe(0);
      expect(blocked.exitCode).not.toBe(95);
      expect(blocked.stdout).toBe("");
      expect(run([shims, bin], "1")).toEqual({
        exitCode: 0,
        stdout: "DIRECT",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

const windowsFishExe = String.raw`C:\msys64\usr\bin\fish.exe`;
test.skipIf(process.platform !== "win32")(
  "PowerShell removes credentials, preserves exit and restores absent variables",
  async () => {
    const home = await mkdtemp(path.join(tmpdir(), "agent-profile-"));
    try {
      await compileCsharpStub(
        path.join(home, "Agent.cs"),
        path.join(home, "codex.exe"),
        `using System;
class Agent {
  static int Main(string[] args) {
    if (Environment.GetEnvironmentVariable("OPENAI_API_KEY") != null) return 96;
    if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("AGENT_LAUNCH_ID"))) return 97;
    if (args[args.Length-1] != "hello world") return 98;
    if (Environment.GetEnvironmentVariable("NO_GATEWAY") == "1" &&
        Environment.GetEnvironmentVariable("HTTPS_PROXY") != null) return 99;
    return 47;
  }
}`,
      );
      const result = Bun.spawnSync(
        [
          "pwsh",
          "-NoProfile",
          "-Command",
          `
$ErrorActionPreference = "Stop"
$env:Path = ${quote(home)} + ';' + $env:Path
Remove-Item Env:AGENT_LAUNCH_ID -ErrorAction SilentlyContinue
. ${quote(profile)}
codex -- "hello world"
if ($LASTEXITCODE -ne 47) { exit 1 }
if ($env:OPENAI_API_KEY -ne 'fixture') { exit 2 }
if (Test-Path Env:AGENT_LAUNCH_ID) { exit 3 }
$env:LLM_GATEWAY_PROXY_URL = 'http://127.0.0.1:9'
$env:HTTPS_PROXY = $env:LLM_GATEWAY_PROXY_URL
agent-direct codex -- "hello world"
if ($LASTEXITCODE -ne 47) { exit 4 }
if ($env:HTTPS_PROXY -ne 'http://127.0.0.1:9') { exit 5 }
if (Test-Path Env:NO_GATEWAY) { exit 6 }
exit 0`,
        ],
        {
          env: {
            ...Bun.env,
            USERPROFILE: home,
            OPENAI_API_KEY: "fixture",
            LLM_GATEWAY_PROXY_URL: "",
            NO_GATEWAY: undefined,
            HC_TERMINAL_ID: "",
          },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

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
      const bin = path.join(root, ".local", "bin");
      await Promise.all([
        mkdir(museDir, { recursive: true }),
        mkdir(emptyLocalAppData, { recursive: true }),
        mkdir(bin, { recursive: true }),
      ]);
      await compileCsharpStub(
        path.join(root, "Proxy.cs"),
        path.join(bin, "agent-launch.exe"),
        `using System;
class Proxy {
  static int Main(string[] args) {
    if (args.Length != 8 || args[3] != "muse" || args[5] != "cmd" || args[6] != "--launch-id") return 1;
    Console.WriteLine("TEST_PROXY_LAUNCH=" + args[7]);
    return 0;
  }
}`,
      );
      const fakeVersion = "1.5.0-R11039.1";
      await Bun.write(
        path.join(museDir, "muse.cmd"),
        "@echo off\r\nexit /b 99\r\n",
      );
      await Bun.write(path.join(museDir, ".muse-version"), `${fakeVersion}\n`);

      const stubCs = path.join(root, "MuseStub.cs");
      const stubExe = path.join(museDir, `muse-bin-${fakeVersion}.exe`);
      await compileCsharpStub(
        stubCs,
        stubExe,
        [
          "using System;",
          "class P {",
          "  static void Main(string[] args) {",
          '    string launch = Environment.GetEnvironmentVariable("AGENT_LAUNCH_ID");',
          "    if (String.IsNullOrEmpty(launch)) Environment.Exit(96);",
          '    string proxyLaunch = Environment.GetEnvironmentVariable("TEST_PROXY_LAUNCH");',
          '    if (Environment.GetEnvironmentVariable("NO_GATEWAY") == "1") {',
          '      if (proxyLaunch != null || Environment.GetEnvironmentVariable("HTTPS_PROXY") != null) Environment.Exit(95);',
          "    } else if (proxyLaunch != launch) Environment.Exit(96);",
          `    foreach (var key in new string[]{${retiredApiKeys.map((key) => JSON.stringify(key)).join(", ")}})`,
          "      if (Environment.GetEnvironmentVariable(key) != null) Environment.Exit(97);",
          '    Console.WriteLine("OPENAI_API_KEY=" + (Environment.GetEnvironmentVariable("OPENAI_API_KEY") ?? ""));',
          '    foreach (var a in args) Console.WriteLine("ARG=" + a);',
          "  }",
          "}",
        ].join("\n") + "\n",
      );

      const fishConfigPosix = fishConfig.replaceAll("\\", "/");
      const system32 = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "System32",
      );

      function runFish(
        command: string,
        options: {
          includeMuseOnPath: boolean;
          agentSafe?: boolean;
          noGateway?: boolean;
        },
      ) {
        const pathEntries = [
          String.raw`C:\msys64\usr\bin`,
          bin,
          ...(options.includeMuseOnPath ? [museDir] : []),
          system32,
        ].join(";");
        const result = Bun.spawnSync(
          [
            fishExe,
            "--no-config",
            "-c",
            `set -gx HOME (/usr/bin/cygpath -u ${quote(root)}); source (/usr/bin/cygpath -u ${quote(fishConfigPosix)}); ${command}`,
          ],
          {
            env: {
              ...Bun.env,
              MSYS2_PATH_TYPE: "inherit",
              PATH: pathEntries,
              Path: pathEntries,
              LOCALAPPDATA: emptyLocalAppData,
              OPENAI_API_KEY: "should-be-scrubbed",
              ...Object.fromEntries(
                retiredApiKeys.map((key) => [key, "retired-fixture"]),
              ),
              AGENT_SAFE: options.agentSafe ? "1" : "",
              HC_TERMINAL_ID: "",
              LLM_GATEWAY_PROXY_URL: "http://127.0.0.1:9",
              NO_GATEWAY: options.noGateway ? "1" : "",
              HTTPS_PROXY: "http://127.0.0.1:9",
              TEST_PROXY_LAUNCH: undefined,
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
      const directRun = runFish("muse --version", {
        includeMuseOnPath: true,
        noGateway: true,
      });
      expect(directRun.code, directRun.stderr).toBe(0);
      expect(directRun.stdout).toBe(versionRun.stdout);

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

      // The updater can apply dotfiles before it installs the compiled helper.
      await rename(
        path.join(bin, "agent-launch.exe"),
        path.join(bin, "toolkit.exe"),
      );
      const upgradeRun = runFish("muse --version", { includeMuseOnPath: true });
      expect(upgradeRun.code, upgradeRun.stderr).toBe(0);
      expect(upgradeRun.stdout).toBe(versionRun.stdout);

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
