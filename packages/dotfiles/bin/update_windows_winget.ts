import {
  SHIMMED_WINGET_PACKAGES,
  WINGET_NO_APPLICABLE_UPDATE,
  type UpdateDeps,
  type UpdateOptions,
} from "./update_windows_core.ts";
import {
  parseWingetUpgradeOutput,
  selectWingetUpgrades,
  type PackagesManifest,
} from "./update_windows_packages.ts";

type WingetScope = "user" | "machine";

type WingetUpgradeQuery = {
  readonly ids: readonly string[];
};

export type PlannedWingetUpgrade = {
  readonly id: string;
  readonly scope: WingetScope;
  readonly unelevated: boolean;
};

export type WingetUpgradePlan = {
  readonly upgrades: readonly PlannedWingetUpgrade[];
  readonly machineHandoff: readonly string[];
};

type WingetUpdateResult = {
  readonly failures: readonly string[];
  readonly pending: readonly string[];
};

const WINGET_UPGRADE_ALLOWED_EXIT_CODES: readonly number[] = [
  0,
  WINGET_NO_APPLICABLE_UPDATE,
  // Windows process status keeps the low 8 bits of 0x8A15002B.
  43,
];

async function runOrLog(
  deps: UpdateDeps,
  options: UpdateOptions,
  command: {
    executable: string;
    args: string[];
    allowedExitCodes?: readonly number[];
  },
): Promise<void> {
  if (options.dryRun) {
    deps.log(`[dry-run] ${command.executable} ${command.args.join(" ")}`);
    return;
  }
  await deps.runCommand(command);
}

async function queryWingetUpgradeIds(
  deps: UpdateDeps,
  scope: WingetScope,
  unelevated: boolean,
): Promise<WingetUpgradeQuery> {
  const command = {
    executable: "winget",
    args: [
      "upgrade",
      "--source",
      "winget",
      "--accept-source-agreements",
      "--scope",
      scope,
    ],
  };
  const capture = unelevated ? deps.captureUnelevated : deps.captureCommand;
  if (capture === undefined) {
    throw new Error("captureUnelevated is not configured");
  }
  const upgradeQuery = await capture(command);
  const exitCode = upgradeQuery.exitCode;
  const queryOk =
    exitCode === 0 ||
    exitCode === WINGET_NO_APPLICABLE_UPDATE ||
    exitCode === 43;
  if (!queryOk) {
    const detail =
      upgradeQuery.stderr.trim().length > 0
        ? `: ${upgradeQuery.stderr.trim()}`
        : "";
    throw new Error(
      `[winget upgrade] ${scope} query exited with code ${exitCode.toString()}${detail}`,
    );
  }
  return {
    ids: parseWingetUpgradeOutput(upgradeQuery.stdout),
  };
}

export function planWingetUpgrades(input: {
  elevated: boolean;
  includeExcluded: boolean;
  manifest: PackagesManifest;
  userIds: readonly string[];
  machineIds: readonly string[];
}): WingetUpgradePlan {
  const userSelected = selectWingetUpgrades(
    input.userIds,
    input.manifest,
    input.includeExcluded,
  );
  const machineSelected = selectWingetUpgrades(
    input.machineIds,
    input.manifest,
    input.includeExcluded,
  );
  const upgrades: PlannedWingetUpgrade[] = [
    ...userSelected.map((id) => ({
      id,
      scope: "user" as const,
      unelevated: input.elevated,
    })),
    ...(input.elevated
      ? machineSelected.map((id) => ({
          id,
          scope: "machine" as const,
          unelevated: false,
        }))
      : []),
  ];

  return {
    upgrades,
    machineHandoff: input.elevated ? [] : machineSelected,
  };
}

function wingetUpgradeCommand(item: PlannedWingetUpgrade): {
  executable: string;
  args: string[];
  allowedExitCodes: readonly number[];
} {
  return {
    executable: "winget",
    args: [
      "upgrade",
      "--id",
      item.id,
      "--exact",
      "--source",
      "winget",
      "--accept-package-agreements",
      "--accept-source-agreements",
      "--disable-interactivity",
      "--scope",
      item.scope,
    ],
    allowedExitCodes: WINGET_UPGRADE_ALLOWED_EXIT_CODES,
  };
}

async function upgradeSingleWingetPackage(
  deps: UpdateDeps,
  options: UpdateOptions,
  item: PlannedWingetUpgrade,
): Promise<string | undefined> {
  const command = wingetUpgradeCommand(item);
  try {
    if (options.dryRun) {
      const prefix = item.unelevated ? "[dry-run] unelevated" : "[dry-run]";
      deps.log(`${prefix} ${command.executable} ${command.args.join(" ")}`);
      return undefined;
    }
    if (item.unelevated) {
      const runUnelevated = deps.runUnelevated;
      if (runUnelevated === undefined) {
        throw new Error("runUnelevated is not configured");
      }
      await runUnelevated(command);
    } else {
      await deps.runCommand(command);
    }
    return undefined;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    deps.log(`[winget] Failed to upgrade ${item.id}: ${detail}`);
    return `${item.id}: ${detail}`;
  }
}

async function queryUserScopeIds(
  deps: UpdateDeps,
  elevated: boolean,
): Promise<{ readonly ids: readonly string[]; readonly failures: string[] }> {
  try {
    // Listing user scope from an elevated token is rejected, so ask with the
    // interactive desktop token instead.
    const userQuery = await queryWingetUpgradeIds(deps, "user", elevated);
    return { ids: userQuery.ids, failures: [] };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    deps.log(`[winget] ${detail}`);
    return { ids: [], failures: [detail] };
  }
}

async function runPlannedUpgrades(
  deps: UpdateDeps,
  options: UpdateOptions,
  upgrades: readonly PlannedWingetUpgrade[],
): Promise<{
  readonly failures: readonly string[];
  readonly attempted: readonly string[];
}> {
  const attempted: string[] = [];
  const failures: string[] = [];
  for (const item of upgrades) {
    const failure = await upgradeSingleWingetPackage(deps, options, item);
    if (failure === undefined) {
      attempted.push(item.id);
    } else {
      failures.push(failure);
    }
  }
  return { failures, attempted };
}

async function refreshWingetShims(
  deps: UpdateDeps,
  options: UpdateOptions,
  sourceDir: string,
  attempted: readonly string[],
): Promise<void> {
  const shimmedLower = new Set(
    SHIMMED_WINGET_PACKAGES.map((id) => id.toLowerCase()),
  );
  if (!attempted.some((id) => shimmedLower.has(id.toLowerCase()))) {
    return;
  }
  const applyArgs =
    options.sourceDir === undefined
      ? ["apply", "--include", "scripts"]
      : ["--source", sourceDir, "apply", "--include", "scripts"];
  await runOrLog(deps, options, {
    executable: "chezmoi",
    args: applyArgs,
  });
}

async function handOffMachineUpgrades(
  deps: UpdateDeps,
  options: UpdateOptions,
  packageIds: readonly string[],
): Promise<WingetUpdateResult & { readonly attempted: readonly string[] }> {
  if (packageIds.length === 0) {
    return { failures: [], pending: [], attempted: [] };
  }
  const packages = packageIds.join(", ");
  if (options.dryRun) {
    deps.log(
      `[dry-run] One Administrator approval and machine-scope upgrade pass for: ${packages}`,
    );
    return { failures: [], pending: [], attempted: packageIds };
  }

  try {
    if (deps.runElevatedWinget === undefined) {
      throw new Error("Administrator WinGet runner is not configured");
    }
    const result = await deps.runElevatedWinget({
      packageIds,
      homeDir: deps.homeDir(),
      log: deps.log,
    });
    if (result.kind === "pending") {
      const reason =
        result.reason === "cancelled"
          ? "Administrator approval was cancelled"
          : "no interactive desktop session is available for Administrator approval";
      return {
        failures: [],
        pending: [`Machine-scope WinGet upgrades (${packages}): ${reason}.`],
        attempted: [],
      };
    }
    return { failures: result.failures, pending: [], attempted: packageIds };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      failures: [`Machine-scope WinGet upgrades (${packages}): ${detail}`],
      pending: [],
      attempted: [],
    };
  }
}

export async function updateWingetPackages(
  deps: UpdateDeps,
  options: UpdateOptions,
  sourceDir: string,
  manifest: PackagesManifest,
): Promise<WingetUpdateResult> {
  const elevated = await deps.isElevated();
  const machineQuery = await queryWingetUpgradeIds(deps, "machine", false);
  const userQuery = await queryUserScopeIds(deps, elevated);
  const plan = planWingetUpgrades({
    elevated,
    includeExcluded: options.all,
    manifest,
    userIds: userQuery.ids,
    machineIds: machineQuery.ids,
  });
  if (plan.upgrades.length === 0 && plan.machineHandoff.length === 0) {
    if (userQuery.failures.length === 0) {
      deps.log(
        "[winget] All managed non-game packages in scope are up to date.",
      );
    }
    return { failures: userQuery.failures, pending: [] };
  }
  if (plan.upgrades.some((item) => item.unelevated)) {
    deps.log("[winget] Running user-scope upgrades with the non-admin token.");
  }
  if (plan.upgrades.length > 0) {
    deps.log(
      `[winget] Upgrading ${plan.upgrades.length.toString()} managed package(s): ${plan.upgrades.map((item) => item.id).join(", ")}`,
    );
  }
  const inline = await runPlannedUpgrades(deps, options, plan.upgrades);
  const machine = await handOffMachineUpgrades(
    deps,
    options,
    plan.machineHandoff,
  );
  const failures = [
    ...userQuery.failures,
    ...inline.failures,
    ...machine.failures,
  ];
  try {
    await refreshWingetShims(deps, options, sourceDir, [
      ...inline.attempted,
      ...machine.attempted,
    ]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failures.push(`Could not refresh WinGet shims: ${detail}`);
  }
  return { failures, pending: machine.pending };
}
