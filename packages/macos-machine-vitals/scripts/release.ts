#!/usr/bin/env bun
//
// Machine Vitals macOS Developer ID release lane:
//   bundle.sh -> stage -> Developer ID sign -> asc notarization (package/submit/staple/validate)
//   -> Gatekeeper assess -> distributable zip -> atomic promotion into dist/release.
//
// Usage:
//   bun run --cwd packages/macos-machine-vitals mac:release
//   bun run --cwd packages/macos-machine-vitals mac:release --dry-run
//   bun run --cwd packages/macos-machine-vitals mac:release --dry-run --skip-build

import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
  assertHardenedRuntime,
  assertTeamId,
  assess,
  assessCommand,
  codesignCommand,
  codesignVerifyCommand,
  missingTools,
  notarizationArchiveCommand,
  readDeveloperIdIdentity,
  signBundle,
  verifyCodesign,
  xcrunProbe,
} from "../../native-release/src/apple.ts";
import {
  ascApiKeyCredentialsFromEnv,
  ascDeveloperIdCheckCommand,
  ascNotarizationPackageCommand,
  ascNotarizationStapleCommand,
  ascNotarizationSubmitCommand,
  ascNotarizationValidateCommand,
  notarizeWithAsc,
  validateReleaseReadiness,
  withOnePasswordSigningIdentity,
} from "../../native-release/src/asc.ts";
import {
  bunRunner,
  capture,
  run as runCommand,
  type ProcessRunner,
} from "../../native-release/src/runner.ts";

export const DEFAULT_TEAM_ID = "63ZAG7X889";
export const APP_BUNDLE_NAME = "Machine Vitals.app";
export const APPLE_ENV_RELATIVE_PATH = "packages/homelab/src/tofu/apple.env";
export const OP_WRAPPER_RELATIVE_PATH =
  "scripts/onepassword/with-service-account.sh";

const packageRoot = path.resolve(import.meta.dir, "..");
const repositoryRoot = path.resolve(packageRoot, "..", "..");
const OP_WRAPPED_ENV = "MACHINE_VITALS_OP_WRAPPED";

export type ReleaseArgs = {
  readonly dryRun: boolean;
  readonly skipBuild: boolean;
  readonly skipReadiness: boolean;
  readonly help: boolean;
  readonly teamId: string;
  readonly onePasswordVault: string;
  readonly onePasswordItem?: string | undefined;
  readonly onePasswordSection?: string | undefined;
};

export type ReleasePlanInput = {
  readonly repositoryRoot: string;
  readonly packageRoot: string;
  readonly teamId: string;
  readonly version: string;
  readonly stagedAppPath: string;
  readonly tempNotarizationZipPath: string;
  readonly distributableZipPath: string;
  readonly identityPlaceholder?: string | undefined;
};

export type ReleasePlan = {
  readonly teamId: string;
  readonly version: string;
  readonly onePasswordWrapperCommand: readonly string[];
  readonly buildCommand: readonly string[];
  readonly readinessCommand: readonly string[];
  readonly signCommand: readonly string[];
  readonly verifyCodesignCommand: readonly string[];
  readonly notarizeCommands: readonly (readonly string[])[];
  readonly assessCommand: readonly string[];
  readonly distributableZipCommand: readonly string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requirePlistString(
  plist: Record<string, unknown>,
  key: string,
  plistPath: string,
): string {
  const value = plist[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${plistPath} is missing a non-empty ${key}`);
  }
  return value.trim();
}

function requireFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): string {
  const value = argv[index];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${flag} requires a non-empty value`);
  }
  return value.trim();
}

export function parseReleaseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): ReleaseArgs {
  let dryRun = false;
  let skipBuild = false;
  let skipReadiness = false;
  let help = false;
  let teamId = env["MACHINE_VITALS_TEAM_ID"]?.trim() || DEFAULT_TEAM_ID;
  let onePasswordVault =
    env["MACHINE_VITALS_SIGNING_VAULT"]?.trim() || "homelab";
  let onePasswordItem = env["MACHINE_VITALS_SIGNING_ITEM"]?.trim() || undefined;
  let onePasswordSection =
    env["MACHINE_VITALS_SIGNING_SECTION"]?.trim() || undefined;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    switch (arg) {
      case "--dry-run": {
        dryRun = true;
        break;
      }
      case "--skip-build": {
        skipBuild = true;
        break;
      }
      case "--skip-readiness": {
        skipReadiness = true;
        break;
      }
      case "--help":
      case "-h": {
        help = true;
        break;
      }
      case "--team-id": {
        teamId = requireFlagValue(argv, ++index, "--team-id");
        break;
      }
      case "--onepassword-vault": {
        onePasswordVault = requireFlagValue(
          argv,
          ++index,
          "--onepassword-vault",
        );
        break;
      }
      case "--onepassword-item": {
        onePasswordItem = requireFlagValue(argv, ++index, "--onepassword-item");
        break;
      }
      case "--onepassword-section": {
        onePasswordSection = requireFlagValue(
          argv,
          ++index,
          "--onepassword-section",
        );
        break;
      }
      default: {
        throw new Error(`Unknown release argument: ${arg ?? ""}`);
      }
    }
  }

  assertTeamId("TEAM_ID", teamId);
  return {
    dryRun,
    skipBuild,
    skipReadiness,
    help,
    teamId,
    onePasswordVault,
    ...(onePasswordItem === undefined ? {} : { onePasswordItem }),
    ...(onePasswordSection === undefined ? {} : { onePasswordSection }),
  };
}

export function onePasswordEnvWrapCommand(
  repoRoot: string,
  innerCommand: readonly string[],
): string[] {
  return [
    path.join(repoRoot, OP_WRAPPER_RELATIVE_PATH),
    "op",
    "run",
    "--env-file",
    path.join(repoRoot, APPLE_ENV_RELATIVE_PATH),
    "--",
    ...innerCommand,
  ];
}

export function hasAscApiKeyEnv(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return (
    (env["ASC_KEY_ID"]?.trim().length ?? 0) > 0 &&
    (env["ASC_ISSUER_ID"]?.trim().length ?? 0) > 0 &&
    (env["ASC_PRIVATE_KEY"]?.trim().length ?? 0) > 0
  );
}

export function buildReleasePlan(input: ReleasePlanInput): ReleasePlan {
  const identity =
    input.identityPlaceholder ?? `<Developer ID Application (${input.teamId})>`;
  return {
    teamId: input.teamId,
    version: input.version,
    onePasswordWrapperCommand: onePasswordEnvWrapCommand(input.repositoryRoot, [
      "bun",
      "run",
      "--cwd",
      "packages/macos-machine-vitals",
      "mac:release",
    ]),
    buildCommand: ["/bin/bash", "scripts/bundle.sh"],
    readinessCommand: ascDeveloperIdCheckCommand(),
    signCommand: codesignCommand(identity, input.stagedAppPath),
    verifyCodesignCommand: codesignVerifyCommand(input.stagedAppPath),
    notarizeCommands: [
      ascNotarizationPackageCommand(
        input.stagedAppPath,
        input.tempNotarizationZipPath,
      ),
      ascNotarizationSubmitCommand(input.tempNotarizationZipPath),
      ascNotarizationStapleCommand(input.stagedAppPath),
      ascNotarizationValidateCommand(input.stagedAppPath),
    ],
    assessCommand: assessCommand("app", input.stagedAppPath),
    distributableZipCommand: notarizationArchiveCommand(
      input.stagedAppPath,
      input.distributableZipPath,
    ),
  };
}

function printUsage(): void {
  console.log(
    [
      "Usage: bun run --cwd packages/macos-machine-vitals mac:release [options]",
      "",
      "Options:",
      "  --dry-run                    Run preflight and build, then print signing/notarization commands",
      "  --skip-build                 Reuse existing dist/Machine Vitals.app instead of running bundle.sh",
      "  --skip-readiness             Skip asc certificates developer-id-check preflight",
      `  --team-id <TEAM_ID>          Apple Developer Team ID (default: ${DEFAULT_TEAM_ID})`,
      "  --onepassword-item <ITEM>    Load Developer ID .p12 from 1Password into an ephemeral keychain",
      "  --onepassword-vault <VAULT>  1Password vault for --onepassword-item (default: homelab)",
      "  --onepassword-section <SEC>  Optional 1Password section containing p12_base64/p12_password",
      "  -h, --help                   Show this help message",
    ].join("\n"),
  );
}

function announce(step: string): void {
  console.log(`\n── ${step} ${"─".repeat(Math.max(0, 68 - step.length))}`);
}

function wouldRun(command: readonly string[]): void {
  console.log(`[dry-run] would run: ${command.join(" ")}`);
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function atomicPromoteDirectory(
  stagingDir: string,
  targetDir: string,
): Promise<void> {
  const hadExisting = await pathExists(targetDir);
  const backupDir = path.join(
    path.dirname(targetDir),
    `.${path.basename(targetDir)}.rollback-${randomUUID().slice(0, 8)}`,
  );
  if (hadExisting) {
    await rename(targetDir, backupDir);
  }
  try {
    await rename(stagingDir, targetDir);
  } catch (error) {
    if (hadExisting) {
      await rename(backupDir, targetDir);
    }
    throw error;
  }
  if (hadExisting) {
    await rm(backupDir, { recursive: true, force: true });
  }
}

async function readBundleMetadata(
  runner: ProcessRunner,
  plistPath: string,
): Promise<{ readonly bundleId: string; readonly version: string }> {
  const jsonText = await capture(
    runner,
    ["plutil", "-convert", "json", "-o", "-", plistPath],
    { cwd: packageRoot },
  );
  const parsed: unknown = JSON.parse(jsonText);
  if (!isRecord(parsed)) {
    throw new Error(`${plistPath} did not parse as a property-list dictionary`);
  }
  return {
    bundleId: requirePlistString(parsed, "CFBundleIdentifier", plistPath),
    version: requirePlistString(
      parsed,
      "CFBundleShortVersionString",
      plistPath,
    ),
  };
}

async function preflightTools(runner: ProcessRunner): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error(
      `The Machine Vitals macOS release lane requires macOS (current platform: ${process.platform})`,
    );
  }
  const tools = [
    { name: "swift", probe: ["swift", "--version"] },
    { name: "codesign", probe: xcrunProbe("codesign") },
    { name: "spctl", probe: xcrunProbe("spctl") },
    { name: "ditto", probe: xcrunProbe("ditto") },
    { name: "plutil", probe: xcrunProbe("plutil") },
    { name: "security", probe: xcrunProbe("security") },
    { name: "asc", probe: ["asc", "--version"] },
  ] as const;
  const missing = await missingTools(runner, tools, { cwd: packageRoot });
  if (missing.length > 0) {
    throw new Error(`Missing required release tools: ${missing.join(", ")}`);
  }
}

async function signAndVerify(
  runner: ProcessRunner,
  args: ReleaseArgs,
  stagedApp: string,
): Promise<void> {
  const runSignSteps = async (): Promise<void> => {
    const identity = await readDeveloperIdIdentity(runner, args.teamId, {
      cwd: packageRoot,
    });
    await signBundle(runner, identity, stagedApp, { cwd: packageRoot });
    await verifyCodesign(runner, stagedApp, { cwd: packageRoot });
    await assertHardenedRuntime(
      runner,
      stagedApp,
      "Check codesign --options runtime flags.",
      { cwd: packageRoot },
    );
  };

  if (args.onePasswordItem !== undefined) {
    await withOnePasswordSigningIdentity(
      {
        vault: args.onePasswordVault,
        item: args.onePasswordItem,
        section: args.onePasswordSection,
        opCommand: [path.join(repositoryRoot, OP_WRAPPER_RELATIVE_PATH), "op"],
        runner,
        cwd: packageRoot,
      },
      async () => {
        await runSignSteps();
      },
    );
    return;
  }

  await runSignSteps();
}

async function main(): Promise<void> {
  const argv = Bun.argv.slice(2);
  const args = parseReleaseArgs(argv);
  if (args.help) {
    printUsage();
    return;
  }

  if (!args.dryRun && !hasAscApiKeyEnv(Bun.env)) {
    if (Bun.env[OP_WRAPPED_ENV] === "1") {
      throw new Error(
        `1Password wrapper did not provide ASC_KEY_ID, ASC_ISSUER_ID, and ASC_PRIVATE_KEY from ${APPLE_ENV_RELATIVE_PATH}`,
      );
    }
    const wrapped = onePasswordEnvWrapCommand(repositoryRoot, [
      "bun",
      path.join(packageRoot, "scripts", "release.ts"),
      ...argv,
    ]);
    const result = await bunRunner(wrapped, {
      cwd: repositoryRoot,
      env: { ...Bun.env, [OP_WRAPPED_ENV]: "1" },
      output: "inherit",
    });
    if (result.exitCode !== 0) {
      process.exit(result.exitCode);
    }
    return;
  }

  announce("preflight");
  await preflightTools(bunRunner);

  const info = await readBundleMetadata(
    bunRunner,
    path.join(packageRoot, "Resources", "Info.plist"),
  );
  const distDir = path.join(packageRoot, "dist");
  const builtApp = path.join(distDir, APP_BUNDLE_NAME);
  const releaseDir = path.join(distDir, "release");
  const archiveName = `Machine-Vitals-${info.version}.zip`;

  if (args.dryRun) {
    if (!args.skipBuild) {
      announce("building unsigned release bundle via scripts/bundle.sh");
      await runCommand(bunRunner, ["/bin/bash", "scripts/bundle.sh"], {
        cwd: packageRoot,
      });
    }
    const plan = buildReleasePlan({
      repositoryRoot,
      packageRoot,
      teamId: args.teamId,
      version: info.version,
      stagedAppPath: path.join(releaseDir, APP_BUNDLE_NAME),
      tempNotarizationZipPath: `/tmp/asc-notarize/${APP_BUNDLE_NAME.replace(/\.app$/u, ".zip")}`,
      distributableZipPath: path.join(releaseDir, archiveName),
    });

    announce("dry-run release plan");
    console.log(
      `  app        ${info.bundleId} (${info.version}) [team ${plan.teamId}]`,
    );
    console.log(`  1Password  ${plan.onePasswordWrapperCommand.join(" ")}`);
    if (!args.skipReadiness) wouldRun(plan.readinessCommand);
    wouldRun(plan.signCommand);
    wouldRun(plan.verifyCodesignCommand);
    for (const command of plan.notarizeCommands) {
      wouldRun(command);
    }
    wouldRun(plan.assessCommand);
    wouldRun(plan.distributableZipCommand);
    return;
  }

  const credentials = ascApiKeyCredentialsFromEnv(Bun.env);
  if (!args.skipReadiness) {
    announce("validating Apple release readiness");
    const readiness = await validateReleaseReadiness({
      runner: bunRunner,
      credentials,
      cwd: packageRoot,
    });
    if (!readiness.ready) {
      throw new Error(
        `Apple release readiness check failed (developer-id-check exit ${String(readiness.developerIdCheck.exitCode)}, actionRequired=${String(readiness.developerIdCheck.actionRequired)})`,
      );
    }
  }

  if (!args.skipBuild) {
    announce("building app bundle via scripts/bundle.sh");
    await runCommand(bunRunner, ["/bin/bash", "scripts/bundle.sh"], {
      cwd: packageRoot,
    });
  }

  const stagingDir = path.join(
    distDir,
    `release-staging-${randomUUID().slice(0, 8)}`,
  );
  const stagedApp = path.join(stagingDir, APP_BUNDLE_NAME);
  const stagedZip = path.join(stagingDir, archiveName);

  try {
    await mkdir(stagingDir, { recursive: true });
    await runCommand(bunRunner, ["ditto", builtApp, stagedApp], {
      cwd: packageRoot,
    });

    announce(`signing with Developer ID (${args.teamId})`);
    await signAndVerify(bunRunner, args, stagedApp);

    announce("notarizing, stapling, and validating via asc");
    const notarization = await notarizeWithAsc({
      file: stagedApp,
      credentials,
      runner: bunRunner,
      cwd: packageRoot,
    });
    console.log(
      `  submission ${notarization.submissionId ?? "<unknown>"} (${notarization.status ?? "Accepted"})`,
    );

    announce("assessing Gatekeeper and creating distributable archive");
    await assess(bunRunner, "app", stagedApp, { cwd: packageRoot });
    await verifyCodesign(bunRunner, stagedApp, { cwd: packageRoot });
    await runCommand(
      bunRunner,
      notarizationArchiveCommand(stagedApp, stagedZip),
      { cwd: packageRoot },
    );

    announce("promoting staged release");
    await atomicPromoteDirectory(stagingDir, releaseDir);
    console.log(`  app        ${path.join(releaseDir, APP_BUNDLE_NAME)}`);
    console.log(`  archive    ${path.join(releaseDir, archiveName)}`);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  await main();
}
