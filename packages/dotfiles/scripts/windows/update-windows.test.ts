import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { main } from "../../bin/executable_update_windows.ts";
import { run, type Command } from "../../bin/update-command.ts";
import {
  WINGET_NO_APPLICABLE_UPDATE,
  openUpdateTranscript,
  parseCliArgs,
  updateLogDir,
  type CommandOutput,
  type UpdateDeps,
} from "../../bin/update_windows_core.ts";
import {
  findUntrackedWingetPackages,
  isWindowsRuntimeWingetId,
  parsePackagesManifest,
  parseWingetExport,
  parseWingetUpgradeOutput,
  selectWingetUpgrades,
} from "../../bin/update_windows_packages.ts";
import { decodePowerShellCapture } from "../../bin/update_windows_unelevated.ts";
import {
  collectProcessTreePids,
  findPendingMsys2CorePackages,
  isMsys2CoreRestartMessage,
  listHostMsys2Processes,
  parsePacmanQuOutput,
  parseTasklistMsys2Csv,
  type Msys2Process,
} from "../../bin/update_windows_msys2.ts";

const SAMPLE_MANIFEST_YAML = `
packages:
  winget:
    - twpayne.chezmoi
    - GitHub.cli
    - Anthropic.ClaudeCode
    - Microsoft.VisualStudio.Community
    - MSYS2.MSYS2
  upgrade_exclude:
    - Microsoft.VisualStudio.Community
    - MSYS2.MSYS2
  winget_games:
    - Valve.Steam
    - Ubisoft.Connect
`;

const SAMPLE_WINGET_UPGRADE_STDOUT = `
Name                                  Id                                 Version         Available      Source
--------------------------------------------------------------------------------------------------------------
chezmoi                               twpayne.chezmoi                    2.73.0          2.74.2         winget
GitHub CLI                            GitHub.cli                         2.93.0          2.106.1        winget
Ubisoft Connect                       Ubisoft.Connect                    < 175.2.0.13423 175.2.0.13423  winget
Visual Studio Community 2026          Microsoft.VisualStudio.Community   18.11.4         18.12.1        winget
Microsoft Visual C++ v14 Redist (x64) Microsoft.VCRedist.2015+.x64       14.51.36247.0   14.52.37029.0  winget
5 upgrades available.

The following packages have an upgrade available, but require explicit targeting for upgrade:
Name  Id          Version  Available Source
-------------------------------------------
MSYS2 MSYS2.MSYS2 20260611 20260927  winget
`;

type MockDepsOptions = {
  manifestYaml?: string;
  upgradeStdout?: string;
  machineUpgradeStdout?: string;
  userUpgradeQueryExitCode?: number;
  elevated?: boolean;
  exportPackages?: readonly string[];
  existingFiles?: readonly string[];
  pacmanQu?: CommandOutput;
  pacmanFirstPass?: CommandOutput;
  cmpMissing?: boolean;
  msys2Processes?: readonly Msys2Process[];
  failChezmoi?: boolean;
};

function handleMockWinget(
  command: Command,
  options: MockDepsOptions | undefined,
  createdTempFiles: Map<string, string>,
): CommandOutput {
  if (command.args[0] === "upgrade") {
    const scopeIdx = command.args.indexOf("--scope");
    const scope = scopeIdx === -1 ? undefined : command.args[scopeIdx + 1];
    if (
      scope === "user" &&
      options?.userUpgradeQueryExitCode !== undefined &&
      !command.args.includes("--id")
    ) {
      return {
        stdout: "",
        stderr: "",
        exitCode: options.userUpgradeQueryExitCode,
      };
    }
    return {
      stdout:
        scope === "machine"
          ? (options?.machineUpgradeStdout ?? "")
          : (options?.upgradeStdout ?? SAMPLE_WINGET_UPGRADE_STDOUT),
      stderr: "",
      exitCode: 0,
    };
  }
  if (command.args[0] === "export") {
    const outIdx = command.args.indexOf("-o");
    const exportFile = outIdx === -1 ? undefined : command.args[outIdx + 1];
    if (exportFile !== undefined) {
      createdTempFiles.set(
        path.win32.normalize(exportFile).toLowerCase(),
        JSON.stringify({
          Sources: [
            {
              SourceDetails: { Name: "winget" },
              Packages: (options?.exportPackages ?? []).map((id) => ({
                PackageIdentifier: id,
              })),
            },
          ],
        }),
      );
    }
  }
  return { stdout: "", stderr: "", exitCode: 0 };
}

function handleMockCapture(
  command: Command,
  options: MockDepsOptions | undefined,
  createdTempFiles: Map<string, string>,
  sourceDir: string,
): CommandOutput {
  if (command.executable === "chezmoi" && command.args[0] === "source-path") {
    return { stdout: `${sourceDir}\n`, stderr: "", exitCode: 0 };
  }
  if (command.executable === "winget") {
    return handleMockWinget(command, options, createdTempFiles);
  }
  if (command.executable.endsWith("bash.exe")) {
    if (command.args.includes("pacman -Qu")) {
      return options?.pacmanQu ?? { stdout: "", stderr: "", exitCode: 1 };
    }
    return (
      options?.pacmanFirstPass ?? {
        stdout: "there is nothing to do\n",
        stderr: "",
        exitCode: 0,
      }
    );
  }
  return { stdout: "", stderr: "", exitCode: 0 };
}

function createMockDeps(options?: MockDepsOptions): {
  deps: UpdateDeps;
  ranCommands: Command[];
  capturedCommands: Command[];
  logs: string[];
} {
  const ranCommands: Command[] = [];
  const capturedCommands: Command[] = [];
  const logs: string[] = [];
  const existingSet = new Set(
    (options?.existingFiles ?? []).map((p) =>
      path.win32.normalize(p).toLowerCase(),
    ),
  );
  const createdTempFiles = new Map<string, string>();
  let cmpInstalled = !(options?.cmpMissing ?? false);
  const sourceDir = String.raw`C:\Users\Jerred\Git\monorepo\packages\dotfiles-windows`;
  const manifestPath = path.win32.join(
    sourceDir,
    ".chezmoidata",
    "packages.yaml",
  );

  const deps: UpdateDeps = {
    isElevated: async () => options?.elevated ?? true,
    runElevatedWinget: async () => ({
      kind: "pending",
      reason: "no-interactive-session",
      transcriptPath: "winGet.log",
    }),
    listMsys2Processes: async () => options?.msys2Processes ?? [],
    runUnelevated: async (command) => {
      ranCommands.push(command);
    },
    captureUnelevated: async (command) => {
      capturedCommands.push(command);
      return handleMockCapture(command, options, createdTempFiles, sourceDir);
    },
    runCommand: async (command) => {
      ranCommands.push(command);
      if (
        options?.failChezmoi &&
        command.executable === "chezmoi" &&
        command.args[0] === "update"
      ) {
        throw new Error("chezmoi update failed");
      }
    },
    captureCommand: async (command) => {
      capturedCommands.push(command);
      const result = handleMockCapture(
        command,
        options,
        createdTempFiles,
        sourceDir,
      );
      if (
        result.exitCode === 0 &&
        command.args.includes("pacman -Su --needed --noconfirm diffutils")
      ) {
        cmpInstalled = true;
      }
      return result;
    },
    fileExists: async (filePath) => {
      const normalized = path.win32.normalize(filePath).toLowerCase();
      if (normalized === String.raw`c:\msys64\usr\bin\cmp.exe`)
        return cmpInstalled;
      return existingSet.has(normalized) || createdTempFiles.has(normalized);
    },
    readTextFile: async (filePath) => {
      const normalized = path.win32.normalize(filePath).toLowerCase();
      if (normalized === path.win32.normalize(manifestPath).toLowerCase()) {
        return options?.manifestYaml ?? SAMPLE_MANIFEST_YAML;
      }
      const tempContent = createdTempFiles.get(normalized);
      if (tempContent !== undefined) {
        return tempContent;
      }
      throw new Error(`Unexpected readTextFile: ${filePath}`);
    },
    deleteFile: async (filePath) => {
      createdTempFiles.delete(path.win32.normalize(filePath).toLowerCase());
    },
    tempDir: () => String.raw`C:\Temp`,
    homeDir: () => String.raw`C:\Users\Jerred`,
    localAppDataDir: () => String.raw`C:\Users\Jerred\AppData\Local`,
    log: (message) => {
      logs.push(message);
    },
  };

  return { deps, ranCommands, capturedCommands, logs };
}

test("parseWingetUpgradeOutput extracts main and explicit-targeting IDs with or without Source column", () => {
  expect(parseWingetUpgradeOutput(SAMPLE_WINGET_UPGRADE_STDOUT)).toEqual([
    "twpayne.chezmoi",
    "GitHub.cli",
    "Ubisoft.Connect",
    "Microsoft.VisualStudio.Community",
    "Microsoft.VCRedist.2015+.x64",
    "MSYS2.MSYS2",
  ]);

  const fourColumnOutput = `
Name                          Id                      Version         Available
--------------------------------------------------------------------------------
1Password CLI                 AgileBits.1Password.CLI 2.34.0          2.43.0
7-Zip 24.09 (x64)             7zip.7zip               24.09           26.06
Ubisoft Connect               Ubisoft.Connect         < 175.2.0.13423 175.2.0.13423
3 upgrades available.

The following packages have an upgrade available, but require explicit targeting for upgrade:
Name  Id          Version  Available
------------------------------------
MSYS2 MSYS2.MSYS2 20260611 20260927
`;
  expect(parseWingetUpgradeOutput(fourColumnOutput)).toEqual([
    "AgileBits.1Password.CLI",
    "7zip.7zip",
    "Ubisoft.Connect",
    "MSYS2.MSYS2",
  ]);
});

test("selectWingetUpgrades excludes games, untracked runtimes, and upgrade_exclude by default", () => {
  const manifest = parsePackagesManifest(SAMPLE_MANIFEST_YAML);
  const available = parseWingetUpgradeOutput(SAMPLE_WINGET_UPGRADE_STDOUT);

  expect(selectWingetUpgrades(available, manifest, false)).toEqual([
    "twpayne.chezmoi",
    "GitHub.cli",
  ]);
  expect(selectWingetUpgrades(available, manifest, true)).toEqual([
    "twpayne.chezmoi",
    "GitHub.cli",
    "Microsoft.VisualStudio.Community",
    "MSYS2.MSYS2",
  ]);
});

test("findUntrackedWingetPackages ignores managed apps, games, and Windows runtimes", () => {
  const manifest = parsePackagesManifest(SAMPLE_MANIFEST_YAML);
  expect(isWindowsRuntimeWingetId("Microsoft.VCRedist.2015+.x64")).toBe(true);
  expect(isWindowsRuntimeWingetId("Microsoft.WindowsAppRuntime.1.8")).toBe(
    true,
  );
  expect(isWindowsRuntimeWingetId("GitHub.cli")).toBe(false);

  expect(
    findUntrackedWingetPackages(
      [
        "twpayne.chezmoi",
        "Valve.Steam",
        "Microsoft.VCRedist.2015+.x64",
        "Microsoft.Edge",
        "Nvidia.PhysX",
        "NewVendor.CoolTool",
      ],
      manifest,
    ),
  ).toEqual(["NewVendor.CoolTool"]);
});

test("stops before package maintenance when chezmoi update fails", async () => {
  const { deps, ranCommands, capturedCommands } = createMockDeps({
    failChezmoi: true,
  });

  await expect(main(deps, parseCliArgs([]))).rejects.toThrow(
    "chezmoi update failed",
  );
  expect(ranCommands).toEqual([
    { executable: "chezmoi", args: ["update", "--init"] },
  ]);
  expect(capturedCommands).toEqual([]);
});

test("upgrades managed non-game winget packages, refreshes shims, updates CLIs and toolkit, and reports drift", async () => {
  const existingFiles = [
    String.raw`C:\msys64\usr\bin\bash.exe`,
    String.raw`C:\msys64\usr\bin\fish.exe`,
    String.raw`C:\Users\Jerred\.grok\bin\grok.exe`,
    String.raw`C:\Users\Jerred\.local\bin\claude.exe`,
    String.raw`C:\Users\Jerred\Git\monorepo\packages\toolkit\package.json`,
  ];
  const { deps, ranCommands, logs } = createMockDeps({
    existingFiles,
    exportPackages: ["twpayne.chezmoi", "Valve.Steam", "Example.UntrackedApp"],
    machineUpgradeStdout: `
Name       Id         Version Available Source
----------------------------------------------
GitHub CLI GitHub.cli 2.93.0  2.106.1 winget
`,
  });

  await main(deps, parseCliArgs([]));

  expect(ranCommands[0]).toEqual({
    executable: "chezmoi",
    args: ["update", "--init"],
  });
  expect(ranCommands).toContainEqual({
    executable: "winget",
    args: [
      "upgrade",
      "--id",
      "GitHub.cli",
      "--exact",
      "--source",
      "winget",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--scope",
      "machine",
    ],
    allowedExitCodes: [0, WINGET_NO_APPLICABLE_UPDATE, 43],
  });
  expect(ranCommands).toContainEqual({
    executable: "winget",
    args: [
      "upgrade",
      "--id",
      "twpayne.chezmoi",
      "--exact",
      "--source",
      "winget",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--scope",
      "user",
    ],
    allowedExitCodes: [0, WINGET_NO_APPLICABLE_UPDATE, 43],
  });
  expect(
    logs.some((line) =>
      line.includes("Running user-scope upgrades with the non-admin token"),
    ),
  ).toBe(true);
  expect(ranCommands).toContainEqual({
    executable: "chezmoi",
    args: ["apply", "--include", "scripts"],
  });
  // Games and excluded packages are never upgraded.
  expect(ranCommands.some((c) => c.args.includes("Ubisoft.Connect"))).toBe(
    false,
  );
  expect(
    ranCommands.some((c) =>
      c.args.includes("Microsoft.VisualStudio.Community"),
    ),
  ).toBe(false);
  // Parallel maintenance commands.
  expect(ranCommands).toContainEqual({
    executable: "mise",
    args: ["upgrade"],
  });
  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\fish.exe`,
    args: ["-c", "fisher update"],
  });
  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\fish.exe`,
    args: ["-c", "fish_update_completions"],
  });
  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\Users\Jerred\.grok\bin\grok.exe`,
    args: ["update"],
  });
  // Claude is winget-managed so native `claude update` is skipped.
  expect(ranCommands.some((c) => c.executable.endsWith("claude.exe"))).toBe(
    false,
  );
  // Toolkit rebuild and browser runtime/extension upgrade run.
  expect(ranCommands).toContainEqual({
    executable: "bun",
    args: ["run", "install:local", "--if-stale"],
    cwd: path.win32.join(
      String.raw`C:\Users\Jerred\Git\monorepo`,
      "packages",
      "toolkit",
    ),
  });
  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\Users\Jerred\.local\bin\toolkit.exe`,
    args: ["browser", "upgrade"],
  });
  // WSL is opt-in and skipped by default.
  expect(ranCommands.some((c) => c.executable === "wsl")).toBe(false);
  // Drift report logs the untracked app.
  expect(logs.some((line) => line.includes("Example.UntrackedApp"))).toBe(true);
});

test("re-runs pacman -Su when MSYS2 requests a restart after core update and runs WSL with --wsl", async () => {
  const existingFiles = [
    String.raw`C:\msys64\usr\bin\bash.exe`,
    String.raw`C:\msys64\usr\bin\fish.exe`,
  ];
  const { deps, ranCommands, capturedCommands } = createMockDeps({
    existingFiles,
    upgradeStdout: "No installed package found matching input criteria.\n",
    pacmanQu: {
      stdout: "msys2-runtime 3.5.4-2 -> 3.5.4-3\n",
      stderr: "",
      exitCode: 0,
    },
    pacmanFirstPass: {
      stdout: "warning: terminate MSYS2 without returning to shell\n",
      stderr: "",
      exitCode: 0,
    },
  });

  await main(deps, parseCliArgs(["--wsl", "--skip-toolkit"]));

  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Sy --noconfirm"],
  });
  expect(capturedCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Qu"],
  });
  expect(capturedCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Su --noconfirm"],
  });
  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Su --noconfirm"],
  });
  expect(ranCommands).toContainEqual({
    executable: "wsl",
    args: ["-d", "Ubuntu-24.04", "--", "bash", "-lc", "~/bin/update.ts"],
  });
});

test("dry-run logs planned commands without executing mutations", async () => {
  const { deps, ranCommands, logs } = createMockDeps({
    existingFiles: [
      String.raw`C:\msys64\usr\bin\bash.exe`,
      String.raw`C:\msys64\usr\bin\fish.exe`,
    ],
  });

  await main(deps, parseCliArgs(["--dry-run"]));

  expect(ranCommands).toEqual([]);
  expect(
    logs.some((line) => line.includes("[dry-run] chezmoi update --init")),
  ).toBe(true);
  expect(
    logs.some((line) =>
      line.includes("[dry-run] unelevated winget upgrade --id twpayne.chezmoi"),
    ),
  ).toBe(true);
  expect(logs.some((line) => line.includes("[dry-run] mise upgrade"))).toBe(
    true,
  );
});

test("continues upgrading remaining winget packages and maintenance when one package fails, then throws summary", async () => {
  const { deps, ranCommands } = createMockDeps({
    existingFiles: [String.raw`C:\msys64\usr\bin\fish.exe`],
    upgradeStdout: "No installed package found matching input criteria.\n",
    machineUpgradeStdout: `
Name       Id              Version Available Source
---------------------------------------------------
GitHub CLI GitHub.cli      2.93.0  2.106.1 winget
chezmoi    twpayne.chezmoi 2.73.0  2.74.2  winget
`,
  });
  const baseRun = deps.runCommand;
  const wrappedDeps: UpdateDeps = {
    ...deps,
    runCommand: async (command) => {
      await baseRun(command);
      if (
        command.executable === "winget" &&
        command.args.includes("twpayne.chezmoi")
      ) {
        throw new Error("winget upgrade locked");
      }
    },
  };

  await expect(main(wrappedDeps, parseCliArgs([]))).rejects.toThrow(
    "Winget upgrades failed for 1 package(s)",
  );
  // Still upgraded GitHub.cli and ran mise upgrade despite twpayne.chezmoi failing.
  expect(
    ranCommands.some(
      (c) => c.executable === "winget" && c.args.includes("GitHub.cli"),
    ),
  ).toBe(true);
  expect(ranCommands).toContainEqual({ executable: "mise", args: ["upgrade"] });
});

test("non-elevated runs report machine-wide upgrades pending if the desktop session is unavailable", async () => {
  const { deps, ranCommands, logs } = createMockDeps({
    elevated: false,
    upgradeStdout: `
Name    Id              Version Available
-----------------------------------------
chezmoi twpayne.chezmoi 2.73.0  2.74.2
`,
    machineUpgradeStdout: `
Name       Id         Version Available
---------------------------------------
GitHub CLI GitHub.cli 2.93.0  2.106.1
`,
  });

  await main(deps, parseCliArgs([]));

  expect(ranCommands).toContainEqual({
    executable: "winget",
    args: [
      "upgrade",
      "--id",
      "twpayne.chezmoi",
      "--exact",
      "--source",
      "winget",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--scope",
      "user",
    ],
    allowedExitCodes: [0, WINGET_NO_APPLICABLE_UPDATE, 43],
  });
  expect(ranCommands.some((c) => c.args.includes("GitHub.cli"))).toBe(false);
  expect(ranCommands).toContainEqual({
    executable: "chezmoi",
    args: ["apply", "--include", "scripts"],
  });
  expect(
    logs.some(
      (line) =>
        line.includes("no interactive desktop session is available") &&
        line.includes("GitHub.cli"),
    ),
  ).toBe(true);
});

test("regular non-elevated runs request one machine-wide pass after user upgrades", async () => {
  const { deps, ranCommands } = createMockDeps({
    elevated: false,
    machineUpgradeStdout: `
Name       Id                          Version Available
---------------------------------------------------------
GitHub CLI GitHub.cli                  2.93.0  2.106.1
Claude     Anthropic.ClaudeCode        2.1.245 2.1.354
Steam      Valve.Steam                 1.0     2.0
VS         Microsoft.VisualStudio.Community 18.0 18.2
`,
  });
  const handoffs: (readonly string[])[] = [];
  await main(
    {
      ...deps,
      runElevatedWinget: async ({ packageIds }) => {
        expect(
          ranCommands.some((command) =>
            command.args.includes("twpayne.chezmoi"),
          ),
        ).toBe(true);
        handoffs.push(packageIds);
        return {
          kind: "completed",
          failures: [],
          transcriptPath: "machine.log",
        };
      },
    },
    parseCliArgs([]),
  );
  expect(handoffs).toEqual([["GitHub.cli", "Anthropic.ClaudeCode"]]);
  expect(
    ranCommands.some(
      (command) =>
        command.executable === "winget" && command.args.includes("machine"),
    ),
  ).toBe(false);
});

test("dry run reports an Administrator handoff without launching it", async () => {
  const { deps, ranCommands, logs } = createMockDeps({
    elevated: false,
    machineUpgradeStdout: `
Name       Id         Version Available
---------------------------------------
GitHub CLI GitHub.cli 2.93.0  2.106.1
`,
  });
  await main(
    {
      ...deps,
      runElevatedWinget: async () => {
        throw new Error("unexpected UAC");
      },
    },
    parseCliArgs(["--dry-run", "--include-machine"]),
  );
  expect(ranCommands).toEqual([]);
  expect(logs).toContain(
    "[dry-run] One Administrator approval and machine-scope upgrade pass for: GitHub.cli",
  );
});

test.each(["cancelled", "failed"] as const)(
  "reports %s machine-wide work and completes other maintenance",
  async (outcome) => {
    const { deps, ranCommands, logs } = createMockDeps({
      elevated: false,
      machineUpgradeStdout: `
Name       Id         Version Available
---------------------------------------
GitHub CLI GitHub.cli 2.93.0  2.106.1
`,
    });
    const update = main(
      {
        ...deps,
        runElevatedWinget: async () =>
          outcome === "cancelled"
            ? {
                kind: "pending",
                reason: "cancelled",
                transcriptPath: "machine.log",
              }
            : {
                kind: "completed",
                failures: [
                  "Machine-wide WinGet upgrades failed. See machine.log",
                ],
                transcriptPath: "machine.log",
              },
      },
      parseCliArgs([]),
    );
    if (outcome === "cancelled") {
      await update;
      expect(
        logs.some(
          (line) =>
            line.includes("GitHub.cli") &&
            line.includes("Administrator approval was cancelled"),
        ),
      ).toBe(true);
    } else {
      await expect(update).rejects.toThrow(
        "Machine-wide WinGet upgrades failed. See machine.log",
      );
    }
    expect(ranCommands).toContainEqual({
      executable: "mise",
      args: ["upgrade"],
    });
  },
);

test("elevated run still upgrades machine-scope packages when the user-scope list fails", async () => {
  const { deps, ranCommands } = createMockDeps({
    userUpgradeQueryExitCode: 125,
    machineUpgradeStdout: `
Name       Id         Version Available Source
----------------------------------------------
GitHub CLI GitHub.cli 2.93.0  2.106.1 winget
`,
  });

  await expect(main(deps, parseCliArgs([]))).rejects.toThrow(
    "Winget upgrades failed for 1 package(s)",
  );
  expect(ranCommands).toContainEqual({
    executable: "winget",
    args: [
      "upgrade",
      "--id",
      "GitHub.cli",
      "--exact",
      "--source",
      "winget",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--scope",
      "machine",
    ],
    allowedExitCodes: [0, WINGET_NO_APPLICABLE_UPDATE, 43],
  });
});

test("real packages/dotfiles-windows/.chezmoidata/packages.yaml parses cleanly", async () => {
  const manifestPath = path.join(
    import.meta.dirname,
    "../../../dotfiles-windows/.chezmoidata/packages.yaml",
  );
  const manifest = parsePackagesManifest(await Bun.file(manifestPath).text());
  expect(manifest.winget).toContain("AmanThanvi.noctty");
  expect(manifest.winget).not.toContain("AmanThanvi.winghostty");
  expect(manifest.winget).toContain("Anthropic.ClaudeCode");
  expect(manifest.winget).toContain("OpenAI.Codex");
  expect(manifest.winget).toContain("Oven-sh.Bun");
  expect(manifest.winget).toContain("Google.AntigravityCLI");
  expect(manifest.winget).toContain("Sidero.talosctl");
  expect(manifest.wingetGames).toContain("Valve.Steam");
  expect(manifest.winget).not.toContain("Valve.Steam");
});

test("defers pacman -Su when MSYS2 core packages are pending and unrelated MSYS2 processes are active", async () => {
  const existingFiles = [
    String.raw`C:\msys64\usr\bin\bash.exe`,
    String.raw`C:\msys64\usr\bin\fish.exe`,
  ];
  const { deps, capturedCommands, ranCommands, logs } = createMockDeps({
    existingFiles,
    cmpMissing: true,
    upgradeStdout: "No installed package found matching input criteria.\n",
    pacmanQu: {
      stdout:
        "msys2-runtime 3.5.4-2 -> 3.5.4-3\nbash 5.2.032-1 -> 5.2.037-1\nfish 3.7.1-1 -> 4.0.0-1\n",
      stderr: "",
      exitCode: 0,
    },
    msys2Processes: [{ imageName: "fish.exe", pid: 37_840 }],
  });

  await main(deps, parseCliArgs(["--skip-toolkit"]));

  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Sy --noconfirm"],
  });
  expect(
    capturedCommands.some((c) => c.args.includes("pacman -Su --noconfirm")),
  ).toBe(false);
  expect(
    ranCommands.some((c) => c.args.includes("pacman -Su --noconfirm")),
  ).toBe(false);
  expect(
    logs.some(
      (line) =>
        line.includes("Pending: Deferring MSYS2 upgrade") &&
        line.includes("msys2-runtime") &&
        line.includes("bash") &&
        line.includes("fish.exe:37840") &&
        line.includes("--allow-msys2-restart"),
    ),
  ).toBe(true);
  expect(
    logs.some((line) =>
      line.includes("Pending: Fisher update requires MSYS2 diffutils"),
    ),
  ).toBe(true);
  expect(
    [...capturedCommands, ...ranCommands].some((command) =>
      command.args.some((arg) => arg.startsWith("pacman -Su")),
    ),
  ).toBe(false);
  expect(
    ranCommands.some((command) => command.args.includes("fisher update")),
  ).toBe(false);
});

test("installs diffutils with the MSYS2 system upgrade before running Fisher", async () => {
  const { deps, capturedCommands, ranCommands, logs } = createMockDeps({
    existingFiles: [
      String.raw`C:\msys64\usr\bin\bash.exe`,
      String.raw`C:\msys64\usr\bin\fish.exe`,
    ],
    cmpMissing: true,
  });

  await main(deps, parseCliArgs(["--skip-winget", "--skip-toolkit"]));

  expect(capturedCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Su --needed --noconfirm diffutils"],
  });
  expect(ranCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\fish.exe`,
    args: ["-c", "fisher update"],
  });
  expect(logs).toContain("  Completed: MSYS2 and Fish");
});

test("proceeds with pacman -Su when --allow-msys2-restart is set even if MSYS2 processes are active", async () => {
  const existingFiles = [String.raw`C:\msys64\usr\bin\bash.exe`];
  const { deps, capturedCommands, ranCommands } = createMockDeps({
    existingFiles,
    upgradeStdout: "No installed package found matching input criteria.\n",
    pacmanQu: {
      stdout: "msys2-runtime 3.5.4-2 -> 3.5.4-3\n",
      stderr: "",
      exitCode: 0,
    },
    pacmanFirstPass: {
      stdout: "upgrading msys2-runtime...\n",
      stderr: "",
      exitCode: 0,
    },
    msys2Processes: [{ imageName: "fish.exe", pid: 37_840 }],
  });

  await main(deps, parseCliArgs(["--allow-msys2-restart", "--skip-toolkit"]));

  expect(capturedCommands).toContainEqual({
    executable: String.raw`C:\msys64\usr\bin\bash.exe`,
    args: ["-lc", "pacman -Su --noconfirm"],
  });
  expect(
    ranCommands.some((c) => c.args.includes("pacman -Su --noconfirm")),
  ).toBe(false);
});

test("narrows MSYS2 second-pass restart detection to exact core-restart messages", () => {
  expect(
    isMsys2CoreRestartMessage(
      "warning: terminate MSYS2 without returning to shell",
    ),
  ).toBe(true);
  expect(
    isMsys2CoreRestartMessage(
      "To complete this update all MSYS2 processes including this terminal will be closed.",
    ),
  ).toBe(true);
  expect(isMsys2CoreRestartMessage("Core system packages updated.")).toBe(true);
  expect(
    isMsys2CoreRestartMessage(
      "warning: please restart your service after updating",
    ),
  ).toBe(false);
});

test("parses pacman -Qu, MSYS2 core package detection, tasklist CSV, and process tree filtering", async () => {
  expect(
    parsePacmanQuOutput(
      "msys2-runtime 3.5.4-2 -> 3.5.4-3\nfish 3.7.1-1 -> 4.0.0-1 [ignored]\n",
    ),
  ).toEqual(["msys2-runtime", "fish"]);

  expect(
    findPendingMsys2CorePackages([
      "fish",
      "msys2-runtime",
      "mintty",
      "vim",
      "msys2-launcher",
    ]),
  ).toEqual(["msys2-runtime", "mintty", "msys2-launcher"]);

  expect(
    parseTasklistMsys2Csv(
      '"fish.exe","37840","msys-2.0.dll"\r\n"bash.exe","41000","msys-2.0.dll"\r\n',
      new Set([41_000]),
    ),
  ).toEqual([{ imageName: "fish.exe", pid: 37_840 }]);
  expect(
    parseTasklistMsys2Csv(
      "INFO: No tasks are running which match the specified criteria.\r\n",
    ),
  ).toEqual([]);

  const tree = collectProcessTreePids(100, [
    { pid: 100, parentPid: 10 },
    { pid: 200, parentPid: 100 },
    { pid: 300, parentPid: 200 },
    { pid: 400, parentPid: 10 },
  ]);
  expect([...tree].sort((a, b) => a - b)).toEqual([100, 200, 300]);

  const processes = await listHostMsys2Processes(async (command) => {
    if (command.executable === "tasklist") {
      return {
        stdout:
          '"bash.exe","200","msys-2.0.dll"\r\n"fish.exe","400","msys-2.0.dll"\r\n',
        stderr: "",
        exitCode: 0,
      };
    }
    return {
      stdout: JSON.stringify([
        { ProcessId: 100, ParentProcessId: 10 },
        { ProcessId: 200, ParentProcessId: 100 },
        { ProcessId: 400, ParentProcessId: 10 },
      ]),
      stderr: "",
      exitCode: 0,
    };
  }, 100);
  expect(processes).toEqual([{ imageName: "fish.exe", pid: 400 }]);
});

test("zero-dependency validators reject malformed manifests and winget exports", () => {
  expect(() => parsePackagesManifest("not_packages: true\n")).toThrow();
  expect(() => parsePackagesManifest("packages:\n  winget: [123]\n")).toThrow();
  expect(() => parseWingetExport(null)).toThrow();
  expect(() =>
    parseWingetExport({ Sources: [{ Packages: [{ PackageIdentifier: 1 }] }] }),
  ).toThrow();
  expect(
    parseWingetExport({
      Sources: [
        {
          SourceDetails: { Name: "winget" },
          Packages: [{ PackageIdentifier: "Oven-sh.Bun" }],
        },
      ],
    }),
  ).toEqual({
    Sources: [
      {
        SourceDetails: { Name: "winget" },
        Packages: [{ PackageIdentifier: "Oven-sh.Bun" }],
      },
    ],
  });
});

test("Windows updater entrypoints have zero external npm imports and wrappers invoke canonical script directly", async () => {
  const dotfilesRoot = path.join(import.meta.dirname, "../..");
  const windowsRoot = path.join(dotfilesRoot, "../dotfiles-windows");
  for (const relative of [
    "bin/executable_update_windows.ts",
    "bin/update_windows_core.ts",
    "bin/update_windows_msys2.ts",
  ]) {
    const source = await Bun.file(path.join(dotfilesRoot, relative)).text();
    const specifiers = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map(
      (match) => match[1] ?? "",
    );
    for (const specifier of specifiers) {
      const allowed =
        specifier.startsWith("node:") ||
        specifier === "bun" ||
        specifier.startsWith("./") ||
        specifier.startsWith("../");
      expect(
        allowed,
        `${relative} must not import external npm package ${specifier}`,
      ).toBe(true);
    }
    expect(source).not.toContain('from "zod"');
  }

  expect(
    await Bun.file(path.join(windowsRoot, "dot_local/bin/update.cmd")).exists(),
  ).toBe(false);
  expect(
    await Bun.file(
      path.join(windowsRoot, "dot_local/bin/executable_update"),
    ).exists(),
  ).toBe(false);

  const cmdTemplate = await Bun.file(
    path.join(windowsRoot, "dot_local/bin/update.cmd.tmpl"),
  ).text();
  const shTemplate = await Bun.file(
    path.join(windowsRoot, "dot_local/bin/executable_update.tmpl"),
  ).text();

  for (const [label, tmpl] of [
    ["update.cmd.tmpl", cmdTemplate],
    ["executable_update.tmpl", shTemplate],
  ] as const) {
    expect(tmpl, label).toContain(
      'joinPath (dir .chezmoi.sourceDir) "dotfiles" "bin" "executable_update_windows.ts"',
    );
    expect(tmpl, label).toContain("bun.exe");
    expect(tmpl, label).not.toContain(String.raw`bin\update.ts`);
    expect(tmpl, label).not.toContain("bin/update.ts");
  }
  expect(shTemplate).not.toMatch(/(?<!\/usr\/bin\/)cygpath\b/);
});

test("update transcript tees command output and drops logs older than the newest 30", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "dotfiles-update-log-"));
  try {
    const dir = updateLogDir(home);
    await mkdir(dir, { recursive: true });
    for (let index = 0; index < 32; index += 1) {
      const name = `update-20000101-000000-${index.toString().padStart(2, "0")}.log`;
      await Bun.write(path.join(dir, name), "old\n");
    }

    const transcript = await openUpdateTranscript(home);
    await run(
      {
        executable: process.execPath,
        args: ["-e", "console.log('alpha'); console.error('beta')"],
      },
      (text) => transcript.write(text),
    );
    await transcript.write("# exit 0\n");
    await transcript.close();

    const text = await Bun.file(transcript.path).text();
    expect(text).toContain("alpha");
    expect(text).toContain("beta");
    expect(text).toContain("# exit 0");
    const entries = await readdir(dir);
    const remaining = entries.filter((name) => name.endsWith(".log"));
    expect(remaining).toHaveLength(30);
    expect(remaining).toContain(path.basename(transcript.path));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("decodePowerShellCapture reads Windows PowerShell 5.1 UTF-16LE output", () => {
  const text = "OpenAI.ChatGPT\r\n";
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes[0] = 0xff;
  bytes[1] = 0xfe;
  for (let index = 0; index < text.length; index += 1) {
    bytes[2 + index * 2] = text.codePointAt(index) ?? 0;
  }
  expect(decodePowerShellCapture(bytes)).toBe(text);
  expect(decodePowerShellCapture(new TextEncoder().encode(text))).toBe(text);
});

test("unelevated PowerShell helper avoids chezmoi run_ prefix and is ignored off Windows", async () => {
  const binDir = path.join(import.meta.dirname, "../../bin");
  const entries = await readdir(binDir);
  expect(entries).toContain("update_windows_unelevated.ps1");
  expect(entries.filter((name) => /^run_.*\.ps1$/u.test(name))).toEqual([]);

  const tsSource = await Bun.file(
    path.join(binDir, "update_windows_unelevated.ts"),
  ).text();
  expect(tsSource).toContain('"update_windows_unelevated.ps1"');
  expect(tsSource).not.toContain('"run_unelevated.ps1"');

  const ignoreFile = await Bun.file(
    path.join(import.meta.dirname, "../../.chezmoiignore"),
  ).text();
  expect(ignoreFile).toContain("bin/update_windows_unelevated.ps1");
});
