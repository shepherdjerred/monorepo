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
  readonly notices: readonly string[];
  readonly reportUpToDate: boolean;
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
  includeMachine: boolean;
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
  const upgradeMachineHere = input.includeMachine || input.elevated;
  const notices: string[] = [];
  if (!upgradeMachineHere && machineSelected.length > 0) {
    notices.push(
      `[winget] ${machineSelected.length.toString()} machine-scope package(s) require Administrator (run 'update' elevated or pass --include-machine): ${machineSelected.join(", ")}`,
    );
  }

  const upgrades: PlannedWingetUpgrade[] = [
    ...userSelected.map((id) => ({
      id,
      scope: "user" as const,
      unelevated: input.elevated,
    })),
    ...(upgradeMachineHere
      ? machineSelected.map((id) => ({
          id,
          scope: "machine" as const,
          unelevated: false,
        }))
      : []),
  ];

  return {
    upgrades,
    notices,
    reportUpToDate: upgrades.length === 0,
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
  sourceDir: string,
  upgrades: readonly PlannedWingetUpgrade[],
): Promise<string[]> {
  const shimmedLower = new Set(
    SHIMMED_WINGET_PACKAGES.map((id) => id.toLowerCase()),
  );
  let upgradedShimmed = false;
  const failures: string[] = [];
  for (const item of upgrades) {
    const failure = await upgradeSingleWingetPackage(deps, options, item);
    if (failure === undefined && shimmedLower.has(item.id.toLowerCase())) {
      upgradedShimmed = true;
    } else if (failure !== undefined) {
      failures.push(failure);
    }
  }
  if (!upgradedShimmed) {
    return failures;
  }
  const applyArgs =
    options.sourceDir === undefined
      ? ["apply", "--include", "scripts"]
      : ["--source", sourceDir, "apply", "--include", "scripts"];
  await runOrLog(deps, options, {
    executable: "chezmoi",
    args: applyArgs,
  });
  return failures;
}

export async function updateWingetPackages(
  deps: UpdateDeps,
  options: UpdateOptions,
  sourceDir: string,
  manifest: PackagesManifest,
): Promise<string[]> {
  const elevated = await deps.isElevated();
  const machineQuery = await queryWingetUpgradeIds(deps, "machine", false);
  const userQuery = await queryUserScopeIds(deps, elevated);
  const plan = planWingetUpgrades({
    elevated,
    includeMachine: options.includeMachine,
    includeExcluded: options.all,
    manifest,
    userIds: userQuery.ids,
    machineIds: machineQuery.ids,
  });
  for (const notice of plan.notices) {
    deps.log(notice);
  }
  if (plan.upgrades.length === 0) {
    if (plan.reportUpToDate && userQuery.failures.length === 0) {
      deps.log(
        "[winget] All managed non-game packages in scope are up to date.",
      );
    }
    return userQuery.failures;
  }
  if (plan.upgrades.some((item) => item.unelevated)) {
    deps.log("[winget] Running user-scope upgrades with the non-admin token.");
  }
  deps.log(
    `[winget] Upgrading ${plan.upgrades.length.toString()} managed package(s): ${plan.upgrades.map((item) => item.id).join(", ")}`,
  );
  const failures = await runPlannedUpgrades(
    deps,
    options,
    sourceDir,
    plan.upgrades,
  );
  return [...userQuery.failures, ...failures];
}
