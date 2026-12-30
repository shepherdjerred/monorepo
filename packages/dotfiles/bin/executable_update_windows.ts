#!/usr/bin/env bun

import path from "node:path";
import { run, type Command } from "./update-command.ts";
import {
  defaultDeps,
  parseCliArgs,
  openUpdateTranscript,
  type UpdateDeps,
  type UpdateOptions,
} from "./update_windows_core.ts";
import {
  findUntrackedWingetPackages,
  parsePackagesManifest,
  parseWingetExport,
  type PackagesManifest,
} from "./update_windows_packages.ts";
import { bindUnelevatedRunners } from "./update_windows_unelevated.ts";
import { updateWingetPackages } from "./update_windows_winget.ts";
import { updateMsys2AndFish } from "./update_windows_msys2.ts";

const winPath = path.win32;

type UpdateSummary = {
  completed: string[];
  pending: string[];
  failures: string[];
};

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printSummary(
  summary: UpdateSummary,
  options: UpdateOptions,
  log: UpdateDeps["log"],
): void {
  log(options.dryRun ? "\nUpdate dry-run summary" : "\nUpdate summary");
  const sections = [
    [options.dryRun ? "Planned" : "Completed", summary.completed],
    ["Pending", summary.pending],
    ["Failed", summary.failures],
  ] as const;
  for (const [label, entries] of sections) {
    if (entries.length === 0) log(`  ${label}: none`);
    else {
      for (const entry of entries) log(`  ${label}: ${entry}`);
    }
  }
}

async function resolveSourceDir(
  deps: UpdateDeps,
  options: UpdateOptions,
): Promise<string> {
  if (options.sourceDir !== undefined) {
    return options.sourceDir;
  }
  const result = await deps.captureCommand({
    executable: "chezmoi",
    args: ["source-path"],
  });
  if (result.exitCode !== 0 || result.stdout.trim().length === 0) {
    throw new Error(
      `[chezmoi source-path] exited with code ${result.exitCode.toString()}`,
    );
  }
  return result.stdout.trim();
}

async function runOrLog(
  deps: UpdateDeps,
  options: UpdateOptions,
  command: Command,
): Promise<undefined> {
  if (options.dryRun) {
    deps.log(`[dry-run] ${command.executable} ${command.args.join(" ")}`);
    return undefined;
  }
  await deps.runCommand(command);
  return undefined;
}

async function collectAgentCliCommands(
  deps: UpdateDeps,
  manifest: PackagesManifest,
): Promise<Command[]> {
  const home = deps.homeDir();
  const commands: Command[] = [];

  const grokExe = winPath.join(home, ".grok", "bin", "grok.exe");
  if (await deps.fileExists(grokExe)) {
    commands.push({ executable: grokExe, args: ["update"] });
  }

  // Fallback to native `claude update` only if Anthropic.ClaudeCode is not in packages.yaml.
  const claudeExe = winPath.join(home, ".local", "bin", "claude.exe");
  const claudeManagedByWinget = manifest.winget.some(
    (id) => id.toLowerCase() === "anthropic.claudecode",
  );
  if (!claudeManagedByWinget && (await deps.fileExists(claudeExe))) {
    commands.push({ executable: claudeExe, args: ["update"] });
  }

  return commands;
}

async function hasNvimInitConfig(deps: UpdateDeps): Promise<boolean> {
  const home = deps.homeDir();
  const localAppData = deps.localAppDataDir();
  const candidates = [
    winPath.join(localAppData, "nvim", "init.lua"),
    winPath.join(localAppData, "nvim", "init.vim"),
    winPath.join(home, ".config", "nvim", "init.lua"),
    winPath.join(home, ".config", "nvim", "init.vim"),
  ];
  const results = await Promise.all(
    candidates.map((candidate) => deps.fileExists(candidate)),
  );
  return results.some(Boolean);
}

async function runParallelMaintenance(
  deps: UpdateDeps,
  options: UpdateOptions,
  { sourceDir, manifest }: { sourceDir: string; manifest: PackagesManifest },
  summary: UpdateSummary,
): Promise<void> {
  type MaintenanceTask = {
    label: string;
    run: () => Promise<
      Awaited<ReturnType<typeof updateMsys2AndFish>> | undefined
    >;
  };
  const tasks: MaintenanceTask[] = [
    {
      label: "mise tools",
      run: () =>
        runOrLog(deps, options, { executable: "mise", args: ["upgrade"] }),
    },
    { label: "MSYS2 and Fish", run: () => updateMsys2AndFish(deps, options) },
  ];

  const agentCommands = await collectAgentCliCommands(deps, manifest);
  for (const command of agentCommands) {
    tasks.push({
      label: `${winPath.basename(command.executable)} update`,
      run: () => runOrLog(deps, options, command),
    });
  }

  if (await hasNvimInitConfig(deps)) {
    tasks.push({
      label: "Neovim plugins",
      run: () =>
        runOrLog(deps, options, {
          executable: "nvim",
          args: ["--headless", "+Lazy! sync", "+qa"],
        }),
    });
  }

  if (!options.skipToolkit) {
    const monorepoRoot = winPath.resolve(sourceDir, "..", "..");
    const toolkitDir = winPath.join(monorepoRoot, "packages", "toolkit");
    if (await deps.fileExists(winPath.join(toolkitDir, "package.json"))) {
      tasks.push({
        label: "Toolkit and browser tools",
        run: async (): Promise<undefined> => {
          await runOrLog(deps, options, {
            executable: "bun",
            args: ["run", "install:local", "--if-stale"],
            cwd: toolkitDir,
          });
          await runOrLog(deps, options, {
            executable: winPath.join(
              deps.homeDir(),
              ".local",
              "bin",
              "toolkit.exe",
            ),
            args: ["browser", "upgrade"],
          });
        },
      });
    } else {
      summary.pending.push(`Toolkit source unavailable at ${toolkitDir}`);
    }
  }

  if (options.wsl) {
    tasks.push({
      label: "WSL Ubuntu-24.04",
      run: () =>
        runOrLog(deps, options, {
          executable: "wsl",
          args: ["-d", "Ubuntu-24.04", "--", "bash", "-lc", "~/bin/update.ts"],
        }),
    });
  }

  const results = await Promise.all(
    tasks.map(async ({ label, run: runTask }) => {
      try {
        const outcome = await runTask();
        return {
          label,
          pending: outcome?.pending ?? [],
          failures: outcome?.failures ?? [],
        };
      } catch (error) {
        return { label, pending: [], failures: [describeError(error)] };
      }
    }),
  );
  for (const { label, pending, failures } of results) {
    summary.pending.push(...pending);
    summary.failures.push(...failures.map((reason) => `${label}: ${reason}`));
    if (pending.length === 0 && failures.length === 0) {
      summary.completed.push(label);
    }
  }
}

async function reportWingetDrift(
  deps: UpdateDeps,
  manifest: PackagesManifest,
): Promise<void> {
  const exportPath = winPath.join(
    deps.tempDir(),
    `winget-drift-${process.pid.toString()}-${Date.now().toString()}.json`,
  );
  try {
    const exportResult = await deps.captureCommand({
      executable: "winget",
      args: ["export", "-o", exportPath, "--accept-source-agreements"],
    });
    if (!(await deps.fileExists(exportPath))) {
      throw new Error(
        `WinGet drift check did not produce output (exit ${exportResult.exitCode.toString()})`,
      );
    }
    const rawFile = await deps.readTextFile(exportPath);
    const raw = rawFile.replace(/^\u{FEFF}/u, "");
    const parsed = parseWingetExport(JSON.parse(raw));
    const wingetIds = parsed.Sources.filter(
      (source) => (source.SourceDetails?.Name ?? "winget") === "winget",
    ).flatMap((source) => source.Packages.map((pkg) => pkg.PackageIdentifier));

    const untracked = findUntrackedWingetPackages(wingetIds, manifest);
    const summary =
      untracked.length === 0
        ? "[drift] No untracked non-game winget packages found."
        : `[drift] Untracked non-game winget packages (${untracked.length.toString()}): ${untracked.join(", ")}`;
    deps.log(summary);
  } finally {
    await deps.deleteFile(exportPath);
  }
}

export async function main(
  overrides: Partial<UpdateDeps> = {},
  options: UpdateOptions = parseCliArgs(Bun.argv.slice(2)),
): Promise<void> {
  const merged: UpdateDeps = { ...defaultDeps(), ...overrides };
  const unelevated = bindUnelevatedRunners(
    merged.runCommand,
    merged.captureCommand,
  );
  const deps: UpdateDeps = {
    ...merged,
    runUnelevated: merged.runUnelevated ?? unelevated.runUnelevated,
    captureUnelevated: merged.captureUnelevated ?? unelevated.captureUnelevated,
  };

  const summary: UpdateSummary = { completed: [], pending: [], failures: [] };
  try {
    // Fail before package upgrades if the dotfiles update cannot apply.
    if (!options.skipChezmoi) {
      await runOrLog(deps, options, {
        executable: "chezmoi",
        args: ["update", "--init"],
      });
      summary.completed.push("Dotfiles");
    }

    const sourceDir = await resolveSourceDir(deps, options);
    const manifestPath = winPath.join(
      sourceDir,
      ".chezmoidata",
      "packages.yaml",
    );
    const manifest = parsePackagesManifest(
      await deps.readTextFile(manifestPath),
    );

    if (!options.skipWinget) {
      const winget = await updateWingetPackages(
        deps,
        options,
        sourceDir,
        manifest,
      );
      summary.pending.push(...winget.pending);
      if (winget.failures.length > 0) {
        summary.failures.push(
          `Winget upgrades failed for ${winget.failures.length.toString()} package(s):\n${winget.failures.join("\n")}`,
        );
      } else if (winget.pending.length === 0) {
        summary.completed.push("WinGet packages");
      }
    }

    await runParallelMaintenance(
      deps,
      options,
      { sourceDir, manifest },
      summary,
    );

    if (!options.skipWinget) {
      await reportWingetDrift(deps, manifest);
      summary.completed.push("WinGet drift check");
    }
  } catch (error) {
    summary.failures.push(describeError(error));
  }
  printSummary(summary, options, deps.log);
  if (summary.failures.length > 0) {
    throw new Error(summary.failures.join("\n"));
  }
}

if (import.meta.main) {
  const base = defaultDeps();
  const transcript = await openUpdateTranscript(base.homeDir());
  console.log(`update log: ${transcript.path}`);
  await transcript.write(
    `# update ${new Date().toISOString()}\nupdate log: ${transcript.path}\n`,
  );
  let exitCode = 0;
  try {
    await main({
      log: (message) => {
        console.log(message);
        void transcript.write(`${message}\n`);
      },
      runCommand: (command) => run(command, (text) => transcript.write(text)),
    });
  } catch (error) {
    exitCode = 1;
    const detail =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    await transcript.write(`\n# failed\n${detail}\n`);
    throw error;
  } finally {
    await transcript.write(`# exit ${exitCode.toString()}\n`);
    await transcript.close();
  }
}
