import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { compileCsharpStub } from "./csharp-stub.ts";

if (process.platform === "win32") {
  vi.setConfig({ testTimeout: 30_000 });
}

const dotfilesRoot = path.resolve(import.meta.dirname, "../..");
const windowsRoot = path.resolve(dotfilesRoot, "../dotfiles-windows");
const temporaryDirectories: string[] = [];

const MiseConfigSchema = z.object({
  tools: z.record(z.string(), z.string()),
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("Windows AGENTS.md.tmpl includes shared AGENTS.md and Windows host guidance", async () => {
  const source = await Bun.file(
    path.join(windowsRoot, "AGENTS.md.tmpl"),
  ).text();
  expect(source).toContain('{{ include "../dotfiles/AGENTS.md" }}');
  expect(source).toContain("## Windows host guidance");
  expect(source).toContain("bun -");
  expect(source).toContain("PowerShell 5.1");
  expect(source).toContain("git-bash -c");
  expect(source).toContain("lightpanda");
  expect(source).toContain("uplot");
});

const CliToolsPackageSchema = z.object({
  dependencies: z.record(z.string(), z.string()),
});

test("Windows and Unix cli-tools lock cf at matching exact versions and cf shims fail closed without CF_API_TOKEN", async () => {
  const [
    unixCf,
    windowsCf,
    unixPkgText,
    windowsPkgText,
    unixLock,
    windowsLock,
  ] = await Promise.all([
    Bun.file(path.join(dotfilesRoot, "dot_local/bin/executable_cf")).text(),
    Bun.file(path.join(windowsRoot, "dot_local/bin/cf.cmd")).text(),
    Bun.file(
      path.join(dotfilesRoot, "dot_local/share/cli-tools/package.json"),
    ).text(),
    Bun.file(
      path.join(windowsRoot, "dot_local/share/cli-tools/package.json"),
    ).text(),
    Bun.file(
      path.join(dotfilesRoot, "dot_local/share/cli-tools/bun.lock"),
    ).text(),
    Bun.file(
      path.join(windowsRoot, "dot_local/share/cli-tools/bun.lock"),
    ).text(),
  ]);
  const unixPkg = CliToolsPackageSchema.parse(JSON.parse(unixPkgText));
  const windowsPkg = CliToolsPackageSchema.parse(JSON.parse(windowsPkgText));
  expect(unixPkg.dependencies["cf"]).toMatch(/^\d+\.\d+\.\d+$/u);
  expect(windowsPkg.dependencies["cf"]).toBe(unixPkg.dependencies["cf"]);
  expect(unixLock).toContain('"cf"');
  expect(windowsLock).toContain('"cf"');
  expect(unixCf).not.toMatch(/^\s*(?:exec\s+)?bunx\b/mu);
  expect(unixCf).toContain(".local/share/cli-tools/node_modules/.bin/cf");
  expect(windowsCf).not.toMatch(/^\s*"?(?:%BUN_EXE%|bun)"?\s+x\b/imu);
  expect(windowsCf).toContain(
    String.raw`.local\share\cli-tools\node_modules\.bin\cf.exe`,
  );
  expect(windowsCf).toContain('if "%~1"=="--version"');
  expect(windowsCf).toContain('if "%~1"=="--help"');
  expect(windowsCf).toContain('if "%~1"=="-h"');
  expect(windowsCf).toContain('set "CLOUDFLARE_API_TOKEN=%CF_API_TOKEN%"');
});

test("Bun global configs enforce 30-day minimumReleaseAge and Docling pin drops --upgrade", async () => {
  const [unixBunfig, windowsBunfig, doclingScript] = await Promise.all([
    Bun.file(path.join(dotfilesRoot, "dot_bunfig.toml.tmpl")).text(),
    Bun.file(path.join(windowsRoot, "dot_bunfig.toml")).text(),
    Bun.file(
      path.join(dotfilesRoot, "run_once_after_install-docling.sh.tmpl"),
    ).text(),
  ]);
  expect(unixBunfig).toContain("minimumReleaseAge = 2592000");
  expect(windowsBunfig).toContain("minimumReleaseAge = 2592000");
  expect(Bun.TOML.parse(windowsBunfig)).toEqual({
    install: { minimumReleaseAge: 2_592_000 },
  });
  expect(doclingScript).not.toContain("--upgrade");
  expect(doclingScript).toMatch(/DOCLING_VERSION="\d+\.\d+\.\d+"/u);
  expect(doclingScript).toContain("--exclude-newer");
});

test("Windows Temporal CLI profile matches macOS profiles", async () => {
  const [macToml, winToml] = await Promise.all([
    Bun.file(
      path.join(
        dotfilesRoot,
        "Library/Application Support/temporalio/temporal.toml",
      ),
    ).text(),
    Bun.file(
      path.join(windowsRoot, "AppData/Roaming/temporalio/temporal.toml"),
    ).text(),
  ]);
  expect(Bun.TOML.parse(winToml)).toEqual(Bun.TOML.parse(macToml));
});

test("Windows mmdc shim and puppeteer.json pin mermaid-cli in locked cli-tools and use system Chrome", async () => {
  const [mmdcCmd, puppeteerJsonText, windowsPkgText, installScript] =
    await Promise.all([
      Bun.file(path.join(windowsRoot, "dot_local/bin/mmdc.cmd")).text(),
      Bun.file(
        path.join(windowsRoot, "private_dot_config/mermaid/puppeteer.json"),
      ).text(),
      Bun.file(
        path.join(windowsRoot, "dot_local/share/cli-tools/package.json"),
      ).text(),
      Bun.file(
        path.join(windowsRoot, "run_onchange_after_install-cli-tools.ps1.tmpl"),
      ).text(),
    ]);
  const windowsPkg = CliToolsPackageSchema.parse(JSON.parse(windowsPkgText));
  expect(windowsPkg.dependencies["@mermaid-js/mermaid-cli"]).toMatch(
    /^\d+\.\d+\.\d+$/u,
  );
  expect(mmdcCmd).not.toMatch(/\bbun["']?\s+x\b/iu);
  expect(mmdcCmd).toContain(
    String.raw`.local\share\cli-tools\node_modules\.bin\mmdc.exe`,
  );
  expect(mmdcCmd).toContain('set "PUPPETEER_SKIP_DOWNLOAD=true"');
  expect(installScript).toContain("install --frozen-lockfile --ignore-scripts");
  expect(installScript).toContain(
    '{{ include "dot_local/share/cli-tools/bun.lock" | sha256sum }}',
  );
  const parsed: unknown = JSON.parse(puppeteerJsonText);
  expect(parsed).toEqual({
    executablePath: String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
  });
});

test("Windows package manifest and mise config provision native AGENTS.md CLI tools", async () => {
  const [packagesYaml, miseToml] = await Promise.all([
    Bun.file(path.join(windowsRoot, ".chezmoidata/packages.yaml")).text(),
    Bun.file(
      path.join(windowsRoot, "private_dot_config/mise/config.toml"),
    ).text(),
  ]);
  expect(packagesYaml).toContain("- chmln.sd");
  const mise = MiseConfigSchema.parse(Bun.TOML.parse(miseToml));
  expect(mise.tools["aqua:ast-grep/ast-grep"]).toBe("0.51.3");
  expect(mise.tools["aqua:temporalio/cli"]).toBe("1.10.1");
  expect(mise.tools["github:AlexanderGrooff/mermaid-ascii"]).toBe("1.6.2");
  expect(mise.tools["pypi:jc"]).toBe("1.26.3");
});

test("HerdrWorktreePool and ToolkitAgentReporter templates avoid conhost and enforce Limited Interactive", async () => {
  const [poolTmpl, reporterTmpl] = await Promise.all([
    Bun.file(
      path.join(windowsRoot, "run_onchange_after_herdr-worktree-pool.ps1.tmpl"),
    ).text(),
    Bun.file(
      path.join(windowsRoot, "run_onchange_after_agent-reporter-task.ps1.tmpl"),
    ).text(),
  ]);

  expect(poolTmpl).not.toMatch(/-Execute\s+['"]?conhost/iu);
  expect(poolTmpl).toContain("run-hidden-command.wsf");
  expect(poolTmpl).toContain(
    '{{ include "dot_local/bin/run-hidden-command.wsf" | sha256sum }}',
  );
  expect(poolTmpl).toContain("-LogonType Interactive -RunLevel Limited");

  expect(reporterTmpl).toContain("$name = 'ToolkitAgentReporter'");
  expect(reporterTmpl).toContain(
    '{{ include "dot_local/bin/agent-reporter.ps1" | sha256sum }}',
  );
  expect(reporterTmpl).toContain(
    '{{ include "dot_local/bin/run-hidden-powershell.wsf" | sha256sum }}',
  );
  expect(reporterTmpl).toContain("-LogonType Interactive -RunLevel Limited");
  expect(reporterTmpl).toContain("New-TimeSpan -Minutes 1");
});

describe.skipIf(process.platform !== "win32")(
  "Windows shims and templates runtime checks",
  () => {
    test("chezmoi renders AGENTS.md.tmpl and scheduled task templates cleanly", async () => {
      for (const rel of [
        "AGENTS.md.tmpl",
        "run_onchange_after_herdr-worktree-pool.ps1.tmpl",
        "run_onchange_after_agent-reporter-task.ps1.tmpl",
        "run_onchange_after_install-cli-tools.ps1.tmpl",
        "private_dot_config/private_fish/config.fish.tmpl",
      ]) {
        const template = await Bun.file(path.join(windowsRoot, rel)).text();
        const res = Bun.spawnSync(
          ["chezmoi", "--source", windowsRoot, "execute-template"],
          {
            stdin: new TextEncoder().encode(template),
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          },
        );
        expect(
          res.exitCode,
          `${rel}: ${new TextDecoder().decode(res.stderr)}`,
        ).toBe(0);
      }
    });

    test("cf.cmd fails closed without CF_API_TOKEN", () => {
      const cfCmd = path.join(windowsRoot, "dot_local/bin/cf.cmd");
      const env = { ...Bun.env };
      delete env["CF_API_TOKEN"];
      delete env["CLOUDFLARE_API_TOKEN"];
      const res = Bun.spawnSync(["cmd.exe", "/c", cfCmd, "whoami"], {
        env,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(res.exitCode).toBe(1);
      expect(new TextDecoder().decode(res.stderr)).toContain(
        "CF_API_TOKEN is unset",
      );
    });

    test("git-bash.cmd invokes Git for Windows bash", () => {
      const gitBashCmd = path.join(windowsRoot, "dot_local/bin/git-bash.cmd");
      const res = Bun.spawnSync(
        ["cmd.exe", "/c", gitBashCmd, "-c", "printf ok"],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(res.exitCode, new TextDecoder().decode(res.stderr)).toBe(0);
      expect(new TextDecoder().decode(res.stdout)).toBe("ok");
    });

    test("python3.cmd resolves a real python.exe and preserves exclamation marks", () => {
      const py3Cmd = path.join(windowsRoot, "dot_local/bin/python3.cmd");
      const res = Bun.spawnSync(
        [
          "cmd.exe",
          "/c",
          py3Cmd,
          "-c",
          "import sys; print(sys.executable); print('hi!')",
        ],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(res.exitCode, new TextDecoder().decode(res.stderr)).toBe(0);
      const lines = new TextDecoder().decode(res.stdout).trim().split(/\r?\n/);
      expect(lines[0]?.toLowerCase()).not.toContain("windowsapps");
      expect(lines[1]).toBe("hi!");
    });

    test("temporal CLI reads AppData/Roaming/temporalio/temporal.toml homelab profile", async () => {
      if (Bun.which("temporal") === null) return;
      const fakeAppData = await mkdtemp(path.join(tmpdir(), "temporal-cfg-"));
      temporaryDirectories.push(fakeAppData);
      const destDir = path.join(fakeAppData, "temporalio");
      await mkdir(destDir, { recursive: true });
      await Bun.write(
        path.join(destDir, "temporal.toml"),
        await Bun.file(
          path.join(windowsRoot, "AppData/Roaming/temporalio/temporal.toml"),
        ).text(),
      );
      const res = Bun.spawnSync(
        ["temporal", "config", "get", "--profile", "homelab"],
        {
          env: { ...Bun.env, APPDATA: fakeAppData },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(res.exitCode, new TextDecoder().decode(res.stderr)).toBe(0);
      const output = new TextDecoder().decode(res.stdout);
      expect(output).toContain("temporal.tailnet-1a49.ts.net:443");
      expect(output).toContain("prod");
    });
  },
);

describe.skipIf(process.platform !== "win32")(
  "Windows scheduled task launchers runtime checks",
  () => {
    test("run-hidden-command.wsf preserves zero and non-zero child exit codes", () => {
      const launcher = path.join(
        windowsRoot,
        "dot_local/bin/run-hidden-command.wsf",
      );
      const wscript = path.join(
        Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
        "System32",
        "wscript.exe",
      );
      const bunExe = process.execPath;

      const failRun = Bun.spawnSync(
        [
          wscript,
          "//B",
          "//NoLogo",
          launcher,
          bunExe,
          "-e",
          "process.exit(23)",
        ],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(failRun.exitCode).toBe(23);

      const okRun = Bun.spawnSync(
        [wscript, "//B", "//NoLogo", launcher, bunExe, "-e", "process.exit(0)"],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(okRun.exitCode).toBe(0);
    });

    test("agent-reporter.ps1 launches toolkit daemon, logs output, and preserves non-zero exit codes", async () => {
      const root = await mkdtemp(path.join(tmpdir(), "agent-reporter-test-"));
      temporaryDirectories.push(root);
      const stateDir = path.join(root, "state");
      const stubCs = path.join(root, "ToolkitStub.cs");
      const stubExe = path.join(root, "toolkit.exe");

      await compileCsharpStub(
        stubCs,
        stubExe,
        [
          "using System;",
          "class P {",
          "  static int Main(string[] args) {",
          '    Console.WriteLine("ARGS=" + string.Join(" ", args));',
          '    Console.Error.WriteLine("ERR=sample");',
          '    var code = Environment.GetEnvironmentVariable("STUB_EXIT_CODE");',
          "    return string.IsNullOrEmpty(code) ? 0 : int.Parse(code);",
          "  }",
          "}",
        ].join("\n") + "\n",
      );

      const scriptPath = path.join(
        windowsRoot,
        "dot_local/bin/agent-reporter.ps1",
      );
      const mutexName = `Local\\ToolkitAgentReporterTest-${crypto.randomUUID()}`;

      const okRun = Bun.spawnSync(
        [
          "pwsh",
          "-NoProfile",
          "-NonInteractive",
          "-File",
          scriptPath,
          "-ToolkitPath",
          stubExe,
          "-StateDir",
          stateDir,
          "-MutexName",
          mutexName,
          "-Once",
        ],
        {
          env: { ...Bun.env, STUB_EXIT_CODE: "0" },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(okRun.exitCode, new TextDecoder().decode(okRun.stderr)).toBe(0);

      const failRun = Bun.spawnSync(
        [
          "pwsh",
          "-NoProfile",
          "-NonInteractive",
          "-File",
          scriptPath,
          "-ToolkitPath",
          stubExe,
          "-StateDir",
          stateDir,
          "-MutexName",
          mutexName,
          "-Once",
        ],
        {
          env: { ...Bun.env, STUB_EXIT_CODE: "17" },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(failRun.exitCode).toBe(17);

      const logText = await Bun.file(
        path.join(stateDir, "logs", "daemon.log"),
      ).text();
      expect(logText).toContain("[stdout] ARGS=agent daemon run --once");
      expect(logText).toContain("[stderr] ERR=sample");
      expect(logText).toContain("agent-reporter exited with code 17");
    });
  },
);
