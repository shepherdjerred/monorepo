#!/usr/bin/env bun

import path from "node:path";
import {
  SHIMMED_WINGET_PACKAGES,
  WINGET_NO_APPLICABLE_UPDATE,
  defaultDeps,
  findUntrackedWingetPackages,
  parseCliArgs,
  parsePackagesManifest,
  parseWingetExport,
  parseWingetUpgradeOutput,
  selectWingetUpgrades,
  type Command,
  type PackagesManifest,
  type UpdateDeps,
  type UpdateOptions,
} from "./update_windows_core.ts";
import {
  findPendingMsys2CorePackages,
  isMsys2CoreRestartMessage,
  parsePacmanQuOutput,
} from "./update_windows_msys2.ts";

const winPath = path.win32;
const MSYS_ROOT = String.raw`C:\msys64`;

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
): Promise<void> {
  if (options.dryRun) {
    deps.log(`[dry-run] ${command.executable} ${command.args.join(" ")}`);
    return;
  }
  await deps.runCommand(command);
}

async function queryWingetUpgradeIds(
  deps: UpdateDeps,
  scope?: "user" | "machine",
): Promise<string[]> {
  const args = ["upgrade", "--source", "winget", "--accept-source-agreements"];
  if (scope !== undefined) {
    args.push("--scope", scope);
  }
  const upgradeQuery = await deps.captureCommand({ executable: "winget", args });
  if (
    upgradeQuery.exitCode !== 0 &&
    upgradeQuery.exitCode !== WINGET_NO_APPLICABLE_UPDATE
  ) {
    throw new Error(
      `[winget upgrade] query exited with code ${upgradeQuery.exitCode.toString()}`,
    );
  }
  return parseWingetUpgradeOutput(upgradeQuery.stdout);
}

async function upgradeSingleWingetPackage(
  deps: UpdateDeps,
  options: UpdateOptions,
  id: string,
  canUpgradeMachine: boolean,
): Promise<string | undefined> {
  const upgradeArgs = [
    "upgrade",
    "--id",
    id,
    "--exact",
    "--source",
    "winget",
    "--accept-package-agreements",
    "--accept-source-agreements",
    "--disable-interactivity",
    ...(canUpgradeMachine ? [] : ["--scope", "user"]),
  ];
  try {
    await runOrLog(deps, options, {
      executable: "winget",
      args: upgradeArgs,
      allowedExitCodes: [0, WINGET_NO_APPLICABLE_UPDATE],
    });
    return undefined;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    deps.log(`[winget] Failed to upgrade ${id}: ${detail}`);
    return `${id}: ${detail}`;
  }
}

async function updateWingetPackages(
  deps: UpdateDeps,
  options: UpdateOptions,
  sourceDir: string,
  manifest: PackagesManifest,
): Promise<string[]> {
  const canUpgradeMachine = options.includeMachine || (await deps.isElevated());
  const availableIds = await queryWingetUpgradeIds(
    deps,
    canUpgradeMachine ? undefined : "user",
  );
  const toUpgrade = selectWingetUpgrades(availableIds, manifest, options.all);

  if (!canUpgradeMachine) {
    const machineIds = await queryWingetUpgradeIds(deps, "machine");
    const pendingMachine = selectWingetUpgrades(
      machineIds,
      manifest,
      options.all,
    );
    if (pendingMachine.length > 0) {
      deps.log(
        `[winget] ${pendingMachine.length.toString()} machine-scope package(s) require Administrator (run 'update' elevated or pass --include-machine): ${pendingMachine.join(", ")}`,
      );
    }
  }

  if (toUpgrade.length === 0) {
    deps.log("[winget] All managed non-game packages in scope are up to date.");
    return [];
  }

  deps.log(
    `[winget] Upgrading ${toUpgrade.length.toString()} managed package(s): ${toUpgrade.join(", ")}`,
  );

  const shimmedLower = new Set(
    SHIMMED_WINGET_PACKAGES.map((id) => id.toLowerCase()),
  );
  let upgradedShimmed = false;
  const failures: string[] = [];

  for (const id of toUpgrade) {
    const failure = await upgradeSingleWingetPackage(
      deps,
      options,
      id,
      canUpgradeMachine,
    );
    if (failure === undefined) {
      if (shimmedLower.has(id.toLowerCase())) {
        upgradedShimmed = true;
      }
    } else {
      failures.push(failure);
    }
  }

  if (upgradedShimmed) {
    const applyArgs =
      options.sourceDir === undefined
        ? ["apply", "--include", "scripts"]
        : ["--source", sourceDir, "apply", "--include", "scripts"];
    await runOrLog(deps, options, {
      executable: "chezmoi",
      args: applyArgs,
    });
  }

  return failures;
}

async function queryPendingPacmanPackages(
  deps: UpdateDeps,
  bashExe: string,
): Promise<string[]> {
  const queryResult = await deps.captureCommand({
    executable: bashExe,
    args: ["-lc", "pacman -Qu"],
  });
  const stderr = queryResult.stderr.trim();
  if (
    queryResult.exitCode === 1 &&
    queryResult.stdout.trim().length === 0 &&
    stderr.length === 0
  ) {
    return [];
  }
  if (
    (queryResult.exitCode !== 0 && queryResult.exitCode !== 1) ||
    (queryResult.exitCode === 1 && stderr.length > 0)
  ) {
    const suffix = stderr.length > 0 ? `: ${stderr}` : "";
    throw new Error(
      `[pacman -Qu] exited with code ${queryResult.exitCode.toString()}${suffix}`,
    );
  }
  return parsePacmanQuOutput(queryResult.stdout);
}

async function shouldDeferPacmanCoreUpgrade(
  deps: UpdateDeps,
  options: UpdateOptions,
  bashExe: string,
  pendingPackages: readonly string[],
): Promise<boolean> {
  if (options.allowMsys2Restart) {
    return false;
  }
  const pendingCore = findPendingMsys2CorePackages(pendingPackages);
  if (pendingCore.length === 0) {
    return false;
  }
  const activeProcesses = await deps.listMsys2Processes();
  if (activeProcesses.length === 0) {
    return false;
  }
  const processSummary = activeProcesses
    .map((proc) => `${proc.imageName}:${proc.pid.toString()}`)
    .join(", ");
  deps.log(
    `[pacman] Deferring MSYS2 upgrade: pending core package(s) (${pendingCore.join(", ")}) require terminating MSYS2 while unrelated MSYS2 process(es) are active (${processSummary}). Close active MSYS2 shells and run "${bashExe} -lc 'pacman -Su --noconfirm'" (or re-run update with --allow-msys2-restart).`,
  );
  return true;
}

async function runPacmanUpgrade(
  deps: UpdateDeps,
  options: UpdateOptions,
  bashExe: string,
): Promise<void> {
  const syncCmd: Command = { executable: bashExe, args: ["-lc", "pacman -Sy --noconfirm"] };
  const upgradeCmd: Command = { executable: bashExe, args: ["-lc", "pacman -Su --noconfirm"] };
  if (options.dryRun) {
    deps.log(`[dry-run] ${syncCmd.executable} ${syncCmd.args.join(" ")}`);
    deps.log(`[dry-run] ${bashExe} -lc pacman -Qu`);
    deps.log(`[dry-run] ${upgradeCmd.executable} ${upgradeCmd.args.join(" ")}`);
    return;
  }

  await deps.runCommand(syncCmd);
  const pendingPackages = await queryPendingPacmanPackages(deps, bashExe);
  if (pendingPackages.length === 0) {
    deps.log("[pacman] All MSYS2 packages are up to date.");
    return;
  }
  if (await shouldDeferPacmanCoreUpgrade(deps, options, bashExe, pendingPackages)) {
    return;
  }

  const firstPass = await deps.captureCommand(upgradeCmd);
  if (firstPass.stdout.trim().length > 0) deps.log(`[pacman] ${firstPass.stdout.trim()}`);
  if (firstPass.stderr.trim().length > 0) deps.log(`[pacman] ${firstPass.stderr.trim()}`);
  const needsSecondPass = isMsys2CoreRestartMessage(
    `${firstPass.stdout}\n${firstPass.stderr}`,
  );
  if (!needsSecondPass && firstPass.exitCode !== 0) {
    throw new Error(`[pacman -Su] exited with code ${firstPass.exitCode.toString()}`);
  }
  if (needsSecondPass) await deps.runCommand(upgradeCmd);
}

async function updateMsys2AndFish(
  deps: UpdateDeps,
  options: UpdateOptions,
): Promise<void> {
  const bashExe = winPath.join(MSYS_ROOT, "usr", "bin", "bash.exe");
  const fishExe = winPath.join(MSYS_ROOT, "usr", "bin", "fish.exe");

  if (await deps.fileExists(bashExe)) {
    await runPacmanUpgrade(deps, options, bashExe);
  }

  if (await deps.fileExists(fishExe)) {
    await Promise.all([
      runOrLog(deps, options, {
        executable: fishExe,
        args: ["-c", "fisher update"],
      }),
      runOrLog(deps, options, {
        executable: fishExe,
        args: ["-c", "fish_update_completions"],
      }),
    ]);
  }
}

async function collectAgentCliCommands(
  deps: UpdateDeps,
  manifest: PackagesManifest,
): Promise<Command[]> {
  const home = deps.homeDir();
  const localAppData = deps.localAppDataDir();
  const commands: Command[] = [];

  const grokExe = winPath.join(home, ".grok", "bin", "grok.exe");
  if (await deps.fileExists(grokExe)) {
    commands.push({ executable: grokExe, args: ["update"] });
  }

  const cursorAgentPs1 = winPath.join(
    localAppData,
    "cursor-agent",
    "cursor-agent.ps1",
  );
  if (await deps.fileExists(cursorAgentPs1)) {
    commands.push({
      executable: "pwsh",
      args: [
        "-NoLogo",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        cursorAgentPs1,
        "update",
      ],
    });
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
  sourceDir: string,
  manifest: PackagesManifest,
): Promise<void> {
  const tasks: Promise<void>[] = [
    runOrLog(deps, options, { executable: "mise", args: ["upgrade"] }),
    updateMsys2AndFish(deps, options),
  ];

  const agentCommands = await collectAgentCliCommands(deps, manifest);
  for (const command of agentCommands) {
    tasks.push(runOrLog(deps, options, command));
  }

  if (await hasNvimInitConfig(deps)) {
    tasks.push(
      runOrLog(deps, options, {
        executable: "nvim",
        args: ["--headless", "+Lazy! sync", "+qa"],
      }),
    );
  }

  if (!options.skipToolkit) {
    const monorepoRoot = winPath.resolve(sourceDir, "..", "..");
    const toolkitDir = winPath.join(monorepoRoot, "packages", "toolkit");
    if (await deps.fileExists(winPath.join(toolkitDir, "package.json"))) {
      tasks.push(
        runOrLog(deps, options, {
          executable: "bun",
          args: ["run", "install:local"],
          cwd: toolkitDir,
        }),
      );
    }
  }

  if (options.wsl) {
    tasks.push(
      runOrLog(deps, options, {
        executable: "wsl",
        args: ["-d", "Ubuntu-24.04", "--", "bash", "-lc", "~/bin/update.ts"],
      }),
    );
  }

  const results = await Promise.allSettled(tasks);
  const failures: string[] = [];
  for (const result of results) {
    if (result.status === "rejected") {
      failures.push(
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason),
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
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
      deps.log(
        `[drift] winget export did not produce output (exit ${exportResult.exitCode.toString()})`,
      );
      return;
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
  const deps: UpdateDeps = { ...defaultDeps(), ...overrides };

  // Phase 1: Pull and apply dotfiles first (fail-fast before package upgrades).
  if (!options.skipChezmoi) {
    await runOrLog(deps, options, {
      executable: "chezmoi",
      args: ["update", "--init"],
    });
  }

  const sourceDir = await resolveSourceDir(deps, options);
  const manifestPath = winPath.join(sourceDir, ".chezmoidata", "packages.yaml");
  const manifest = parsePackagesManifest(await deps.readTextFile(manifestPath));

  // Phase 2: Targeted non-game winget upgrades + portable CLI shim refresh.
  const wingetFailures = options.skipWinget
    ? []
    : await updateWingetPackages(deps, options, sourceDir, manifest);

  // Phase 3: Parallel maintenance across mise, MSYS2/fish, agent CLIs, toolkit, optional WSL.
  await runParallelMaintenance(deps, options, sourceDir, manifest);

  // Phase 4: Read-only winget drift summary.
  if (!options.skipWinget) {
    await reportWingetDrift(deps, manifest);
  }

  if (wingetFailures.length > 0) {
    throw new Error(
      `Winget upgrades failed for ${wingetFailures.length.toString()} package(s):\n${wingetFailures.join("\n")}`,
    );
  }
}

if (import.meta.main) {
  await main();
}
