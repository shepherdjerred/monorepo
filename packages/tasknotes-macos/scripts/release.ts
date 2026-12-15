#!/usr/bin/env bun
//
// The macOS release lane: notices → version bump → archive → Developer ID export →
// notarize → staple → verify → zip → dSYMs → atomic swap into `.build/release`.
//
// ## Usage
//
//     bun run mac:release                         # the real thing
//     bun run mac:release --dry-run               # everything that needs no credentials
//     bun run mac:release --version 0.2.0 --bump-build
//     bun run mac:release --build 42 --dry-run
//
// `--dry-run` runs preflight, notices, XcodeGen, the Release archive, every structural
// check against the archived app, and the dSYM collection — then prints the
// exact commands the credentialed half would have run without mutating `project.yml`.

import { randomUUID } from "node:crypto";
import { lstat, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  bunRunner,
  capture,
  run as runCommand,
} from "@shepherdjerred/native-release/runner";
import {
  assertHardenedRuntime,
  assertNotaryProfile,
  assertTeamId,
  assess,
  assessCommand,
  codesignVerifyCommand,
  missingTools,
  notarizationArchiveCommand,
  notarizeBundle,
  notarizeCommand,
  readDeveloperIdIdentity,
  stapleAndValidate,
  stapleCommand,
  stapleValidateCommand,
  verifyCodesign,
  xcrunProbe,
} from "@shepherdjerred/native-release/apple";

const packageRoot = resolve(import.meta.dir, "..");
const projectSpecPath = join(packageRoot, "project.yml");

// ─── CLI argument parsing & version updates ─────────────────────────────────

export interface ReleaseArgs {
  readonly dryRun: boolean;
  readonly version?: string;
  readonly build?: string;
  readonly bumpBuild: boolean;
}

export interface ProjectVersionUpdateResult {
  readonly updatedText: string;
  readonly previousVersion: string;
  readonly previousBuild: string;
  readonly nextVersion: string;
  readonly nextBuild: string;
  readonly changed: boolean;
}

const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const positiveIntPattern = /^[1-9]\d*$/;

export function parseReleaseArgs(argv: readonly string[]): ReleaseArgs {
  let dryRun = false;
  let version: string | undefined;
  let build: string | undefined;
  let bumpBuild = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--bump-build") {
      bumpBuild = true;
    } else if (arg === "--version") {
      const next = argv[++index];
      if (next === undefined || !semverPattern.test(next)) {
        fail(
          `--version requires a semantic version like 1.2.3 (received ${next ?? "<missing>"})`,
        );
      }
      version = next;
    } else if (arg === "--build") {
      const next = argv[++index];
      if (next === undefined || !positiveIntPattern.test(next)) {
        fail(
          `--build requires a positive integer build number (received ${next ?? "<missing>"})`,
        );
      }
      build = next;
    } else {
      fail(`unknown release argument: ${arg ?? ""}`);
    }
  }

  if (bumpBuild && build !== undefined) {
    fail("--bump-build and --build cannot be used together");
  }

  return {
    dryRun,
    bumpBuild,
    ...(version === undefined ? {} : { version }),
    ...(build === undefined ? {} : { build }),
  };
}

export function applyProjectVersionUpdates(
  projectYml: string,
  options: {
    readonly version?: string;
    readonly build?: string;
    readonly bumpBuild?: boolean;
  },
): ProjectVersionUpdateResult {
  const versionMatch = /^(\s*MARKETING_VERSION:\s*)"([^"]+)"/m.exec(projectYml);
  const buildMatch = /^(\s*CURRENT_PROJECT_VERSION:\s*)"([^"]+)"/m.exec(
    projectYml,
  );
  if (
    versionMatch?.[1] === undefined ||
    versionMatch[2] === undefined ||
    buildMatch?.[1] === undefined ||
    buildMatch[2] === undefined
  ) {
    fail(
      "project.yml must define quoted MARKETING_VERSION and CURRENT_PROJECT_VERSION settings",
    );
  }
  const previousVersion = versionMatch[2];
  const previousBuild = buildMatch[2];
  const nextVersion = options.version ?? previousVersion;

  let nextBuild = previousBuild;
  if (options.build !== undefined) {
    nextBuild = options.build;
  } else if (options.bumpBuild === true) {
    if (!positiveIntPattern.test(previousBuild)) {
      fail(
        `CURRENT_PROJECT_VERSION in project.yml must be a positive integer to bump (found ${previousBuild})`,
      );
    }
    nextBuild = String(Number(previousBuild) + 1);
  }

  let updatedText = projectYml;
  if (nextVersion !== previousVersion) {
    updatedText = updatedText.replace(
      /^(\s*MARKETING_VERSION:\s*)"([^"]+)"/m,
      `$1"${nextVersion}"`,
    );
  }
  if (nextBuild !== previousBuild) {
    updatedText = updatedText.replace(
      /^(\s*CURRENT_PROJECT_VERSION:\s*)"([^"]+)"/m,
      `$1"${nextBuild}"`,
    );
  }
  return {
    updatedText,
    previousVersion,
    previousBuild,
    nextVersion,
    nextBuild,
    changed: updatedText !== projectYml,
  };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * Atomically promotes a staged release directory into `targetDir`, restoring the
 * previous `targetDir` if the promotion rename fails.
 */
export async function atomicSwapDirectory(
  stagingDir: string,
  targetDir: string,
  options?: {
    readonly renameImpl?: (from: string, to: string) => Promise<void>;
  },
): Promise<void> {
  const move = options?.renameImpl ?? rename;
  const hadExistingTarget = await pathExists(targetDir);
  const backupDir = join(
    dirname(targetDir),
    `.${basename(targetDir)}.rollback-${randomUUID().slice(0, 8)}`,
  );

  if (hadExistingTarget) {
    await move(targetDir, backupDir);
  }
  try {
    await move(stagingDir, targetDir);
  } catch (error) {
    if (hadExistingTarget) {
      await move(backupDir, targetDir);
    }
    throw error;
  }
  if (hadExistingTarget) {
    await rm(backupDir, { recursive: true, force: true });
  }
}

/**
 * Finalizes a staged release directory. Real releases atomically replace
 * `targetDir`; dry runs promote into a sibling `*-dry-run` directory so any
 * existing notarized release in `targetDir` is never overwritten.
 */
export async function finalizeStagedRelease(
  stagingDir: string,
  targetDir: string,
  options: {
    readonly dryRun: boolean;
    readonly dryRunTargetDir?: string;
    readonly renameImpl?: (from: string, to: string) => Promise<void>;
  },
): Promise<{
  readonly outputDir: string;
  readonly promotedToRelease: boolean;
}> {
  const swapOptions =
    options.renameImpl === undefined
      ? undefined
      : { renameImpl: options.renameImpl };
  if (options.dryRun) {
    const dryRunDir =
      options.dryRunTargetDir ??
      join(dirname(targetDir), `${basename(targetDir)}-dry-run`);
    await atomicSwapDirectory(stagingDir, dryRunDir, swapOptions);
    return { outputDir: dryRunDir, promotedToRelease: false };
  }
  await atomicSwapDirectory(stagingDir, targetDir, swapOptions);
  return { outputDir: targetDir, promotedToRelease: true };
}

// ─── Small process helpers ──────────────────────────────────────────────────

type RunOptions = {
  readonly cwd?: string;
  readonly capture?: boolean;
  readonly includeStderr?: boolean;
};

async function run(
  command: readonly string[],
  options: RunOptions = {},
): Promise<string> {
  const cwd = options.cwd ?? packageRoot;
  if (options.capture === true) {
    return capture(bunRunner, command, {
      cwd,
      includeStderr: options.includeStderr,
    });
  }
  await runCommand(bunRunner, command, { cwd });
  return "";
}

function fail(message: string): never {
  throw new Error(message);
}

// ─── Untyped-data narrowing ─────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readPlist(path: string): Promise<Record<string, unknown>> {
  const text = await run(["plutil", "-convert", "json", "-o", "-", path], {
    capture: true,
  });
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    fail(`${path} did not parse as a property-list dictionary`);
  }
  return parsed;
}

function requireString(
  plist: Record<string, unknown>,
  key: string,
  where: string,
): string {
  const value = plist[key];
  if (typeof value !== "string" || value.length === 0) {
    fail(`${where} is missing a non-empty ${key}`);
  }
  return value;
}

// ─── Configuration ──────────────────────────────────────────────────────────

type ReleaseConfiguration = {
  readonly teamId: string;
  readonly notaryProfile: string;
};

const environmentHelp: ReadonlyMap<string, string> = new Map([
  [
    "TASKNOTES_MAC_TEAM_ID",
    "the 10-character Apple Developer team identifier the Developer ID certificate belongs to",
  ],
  [
    "TASKNOTES_MAC_NOTARY_PROFILE",
    "the notarytool keychain profile name — create it once with " +
      "`xcrun notarytool store-credentials <name> --apple-id <id> --team-id <team>`",
  ],
]);

const UNSET = "UNSET";

function readConfiguration(dryRun: boolean): ReleaseConfiguration {
  const missing = [...environmentHelp.keys()].filter((name) => {
    const value = Bun.env[name];
    return value === undefined || value.length === 0;
  });
  if (missing.length > 0 && !dryRun) {
    const lines = missing.map(
      (name) => `  ${name}\n      ${environmentHelp.get(name) ?? ""}`,
    );
    fail(
      `the release lane needs these environment variables:\n${lines.join("\n")}`,
    );
  }
  if (missing.length > 0) {
    console.log(
      `dry run: ${String(missing.length)} unset variable(s) will print as ` +
        `${UNSET} — ${missing.join(", ")}\n`,
    );
  }
  const teamId = Bun.env["TASKNOTES_MAC_TEAM_ID"] ?? UNSET;
  if (!dryRun) assertTeamId("TASKNOTES_MAC_TEAM_ID", teamId);
  return {
    teamId,
    notaryProfile: Bun.env["TASKNOTES_MAC_NOTARY_PROFILE"] ?? UNSET,
  };
}

// ─── Preflight ──────────────────────────────────────────────────────────────

async function preflight(
  configuration: ReleaseConfiguration,
  dryRun: boolean,
): Promise<void> {
  if (process.platform !== "darwin") {
    fail(`the macOS release lane needs macOS; this is ${process.platform}`);
  }

  const tools: ReadonlyArray<readonly [string, readonly string[], string]> = [
    [
      "xcodebuild",
      ["xcodebuild", "-version"],
      "install Xcode and run xcode-select",
    ],
    [
      "xcodegen",
      ["xcodegen", "--version"],
      "mise install (shared root toolchain)",
    ],
    ["notarytool", xcrunProbe("notarytool"), "ships with Xcode"],
    ["stapler", xcrunProbe("stapler"), "ships with Xcode"],
    ["codesign", xcrunProbe("codesign"), "ships with the command line tools"],
    ["spctl", xcrunProbe("spctl"), "ships with the command line tools"],
    ["ditto", xcrunProbe("ditto"), "ships with the command line tools"],
    ["plutil", xcrunProbe("plutil"), "ships with the command line tools"],
    ["security", xcrunProbe("security"), "ships with the command line tools"],
  ];
  const missingNames = new Set(
    await missingTools(
      bunRunner,
      tools.map(([name, probe]) => ({ name, probe })),
      { cwd: packageRoot },
    ),
  );
  const missingLines = tools
    .filter(([name]) => missingNames.has(name))
    .map(([name, , remedy]) => `  ${name} — ${remedy}`);
  if (missingLines.length > 0) {
    fail(`missing required tools:\n${missingLines.join("\n")}`);
  }

  const credentialChecks = [
    () =>
      readDeveloperIdIdentity(bunRunner, configuration.teamId, {
        cwd: packageRoot,
      }),
    () =>
      assertNotaryProfile(
        bunRunner,
        configuration.notaryProfile,
        configuration.teamId,
        { cwd: packageRoot },
      ),
  ];
  for (const check of credentialChecks) {
    try {
      await check();
    } catch (error) {
      if (!dryRun) throw error;
      console.warn(
        `[dry-run] ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

// ─── Structural checks on the built app ─────────────────────────────────────

async function verifyExportedApp(
  app: string,
  workDirectory: string,
): Promise<{ readonly version: string }> {
  const info = await readPlist(join(app, "Contents", "Info.plist"));

  await assertHardenedRuntime(
    bunRunner,
    app,
    "It is passed as ENABLE_HARDENED_RUNTIME=YES on the archive command " +
      "rather than set in project.yml — deliberately, because it makes an ad-hoc " +
      "local Release build unlaunchable — so check that the archive step still " +
      "passes it.",
    { cwd: packageRoot },
  );

  const entitlementsPath = join(workDirectory, "exported.entitlements");
  await run([
    "codesign",
    "-d",
    "--entitlements",
    entitlementsPath,
    "--xml",
    app,
  ]);
  const entitlements = await readPlist(entitlementsPath);
  if (entitlements["com.apple.security.app-sandbox"] !== true) {
    fail(
      "the exported app is not sandboxed. The app has been sandboxed since commit one " +
        "and its file access is built around that; a build that lost the entitlement is " +
        "a regression in App/TaskNotes.entitlements or in how it was signed, not a " +
        "loosening anybody chose.",
    );
  }
  if (entitlements["com.apple.security.get-task-allow"] === true) {
    fail(
      "the exported app carries com.apple.security.get-task-allow, which notarization " +
        "rejects. It belongs to Debug builds only; this means a Release archive was " +
        "exported with a development profile.",
    );
  }

  return {
    version: requireString(
      info,
      "CFBundleShortVersionString",
      `${app} Info.plist`,
    ),
  };
}

/**
 * Collect every dSYM the archive produced and insist that `TaskNotes.app.dSYM`
 * is present so crash reports can be symbolicated.
 */
async function collectDsyms(
  archivePath: string,
  dsymDirectory: string,
): Promise<readonly string[]> {
  const source = join(archivePath, "dSYMs");
  await run(["rm", "-rf", dsymDirectory]);
  await run(["mkdir", "-p", dsymDirectory]);
  await run(["ditto", source, dsymDirectory]);

  const listed = await run(["ls", dsymDirectory], { capture: true });
  const present = listed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith(".dSYM"));

  const required = ["TaskNotes.app.dSYM"];
  const missing = required.filter((name) => !present.includes(name));
  if (missing.length > 0) {
    fail(
      `the archive is missing required debug symbols: ${missing.join(", ")}\n` +
        `  Found: ${present.join(", ")}`,
    );
  }
  return present;
}

// ─── The lane ───────────────────────────────────────────────────────────────

function announce(step: string): void {
  console.log(`\n── ${step} ${"─".repeat(Math.max(0, 70 - step.length))}`);
}

function wouldRun(command: readonly string[]): void {
  console.log(`[dry-run] would run: ${command.join(" ")}`);
}

async function main(): Promise<void> {
  const args = parseReleaseArgs(Bun.argv.slice(2));
  const configuration = readConfiguration(args.dryRun);

  announce("preflight");
  await preflight(configuration, args.dryRun);

  const originalProjectYml = await Bun.file(projectSpecPath).text();
  const versionPlan = applyProjectVersionUpdates(originalProjectYml, {
    ...(args.version === undefined ? {} : { version: args.version }),
    ...(args.build === undefined ? {} : { build: args.build }),
    bumpBuild: args.bumpBuild,
  });

  let wroteProjectSpec = false;
  const releaseDirectory = join(packageRoot, ".build", "release");
  const stagingDirectory = join(
    packageRoot,
    ".build",
    `release-staging-${randomUUID().slice(0, 8)}`,
  );
  const archivePath = join(stagingDirectory, "TaskNotes.xcarchive");
  const exportDirectory = join(stagingDirectory, "export");
  const exportOptionsPath = join(stagingDirectory, "ExportOptions.plist");
  const dsymDirectory = join(stagingDirectory, "dsyms");
  const exportedApp = join(exportDirectory, "TaskNotes.app");
  const archivedApp = join(
    archivePath,
    "Products",
    "Applications",
    "TaskNotes.app",
  );

  try {
    if (versionPlan.changed) {
      if (args.dryRun) {
        console.log(
          `[dry-run] would update project.yml: version ${versionPlan.previousVersion} -> ${versionPlan.nextVersion}, ` +
            `build ${versionPlan.previousBuild} -> ${versionPlan.nextBuild}`,
        );
      } else {
        announce("updating marketing version and build number");
        await Bun.write(projectSpecPath, versionPlan.updatedText);
        wroteProjectSpec = true;
      }
    }

    announce("generating native third-party license notices");
    await run(["bun", "run", "scripts/generate-native-notices.ts"]);

    announce("regenerating the Xcode project");
    await run(["xcodegen", "generate"]);

    announce("archiving (Release)");
    await run(["mkdir", "-p", stagingDirectory]);
    await run([
      "xcodebuild",
      "archive",
      "-project",
      "TaskNotes.xcodeproj",
      "-scheme",
      "TaskNotes",
      "-configuration",
      "Release",
      "-destination",
      "generic/platform=macOS",
      "-archivePath",
      archivePath,
      "-derivedDataPath",
      join(packageRoot, ".build", "xcode"),
      `MARKETING_VERSION=${versionPlan.nextVersion}`,
      `CURRENT_PROJECT_VERSION=${versionPlan.nextBuild}`,
      // Hardened runtime is enabled on the notarized archive path rather than in
      // project.yml because ad-hoc local Release builds lack a Team ID and would
      // fail dyld library validation at launch.
      "ENABLE_HARDENED_RUNTIME=YES",
    ]);

    announce("collecting debug symbols");
    const dsyms = await collectDsyms(archivePath, dsymDirectory);
    console.log(`  ${dsyms.join("\n  ")}`);

    const exportOptions =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
      '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0">\n' +
      "<dict>\n" +
      "\t<key>method</key><string>developer-id</string>\n" +
      `\t<key>teamID</key><string>${configuration.teamId}</string>\n` +
      "\t<key>signingStyle</key><string>manual</string>\n" +
      "\t<key>signingCertificate</key><string>Developer ID Application</string>\n" +
      "\t<key>manageAppVersionAndBuildNumber</key><false/>\n" +
      "\t<key>destination</key><string>export</string>\n" +
      "</dict>\n" +
      "</plist>\n";
    await Bun.write(exportOptionsPath, exportOptions);
    await run(["plutil", "-lint", exportOptionsPath]);

    const exportCommand = [
      "xcodebuild",
      "-exportArchive",
      "-archivePath",
      archivePath,
      "-exportOptionsPlist",
      exportOptionsPath,
      "-exportPath",
      exportDirectory,
    ];

    if (args.dryRun) {
      announce("structural checks against the *archived* app");
      await verifyExportedApp(archivedApp, stagingDirectory);
      console.log("  hardened runtime, entitlements and sandboxing: ok");

      announce("what the credentialed half would do");
      wouldRun(exportCommand);
      const dryRunZip = join(
        releaseDirectory,
        `notarization-TaskNotes-${versionPlan.nextVersion}.zip`,
      );
      wouldRun(codesignVerifyCommand(exportedApp));
      wouldRun(notarizationArchiveCommand(exportedApp, dryRunZip));
      wouldRun(notarizeCommand(dryRunZip, configuration.notaryProfile));
      wouldRun(stapleCommand(exportedApp));
      wouldRun(stapleValidateCommand(exportedApp));
      wouldRun(assessCommand("app", exportedApp));
      wouldRun(
        notarizationArchiveCommand(
          exportedApp,
          join(releaseDirectory, `TaskNotes-${versionPlan.nextVersion}.zip`),
        ),
      );
      const { outputDir } = await finalizeStagedRelease(
        stagingDirectory,
        releaseDirectory,
        { dryRun: true },
      );
      console.log(`  dry-run output ${outputDir}`);
      console.log(
        "\nUnproven without a Developer ID certificate and App Store Connect " +
          "credentials: the export, the notarization round trip, stapling, and the " +
          "Gatekeeper assessment.",
      );
      return;
    }

    announce("exporting with Developer ID");
    await run(exportCommand);

    announce("checking the exported app");
    const { version } = await verifyExportedApp(exportedApp, stagingDirectory);
    // `--deep` on verification is Apple's documented check for nested code
    // signatures inside the app bundle (it is `--deep` on signing that is banned).
    await verifyCodesign(bunRunner, exportedApp, { cwd: packageRoot });

    const archiveName = `TaskNotes-${version}.zip`;
    const notarizationZip = join(
      stagingDirectory,
      `notarization-${archiveName}`,
    );

    announce("notarizing");
    // `ditto -c -k --sequesterRsrc --keepParent` preserves bundle symlinks and
    // extended attributes so nested code signatures stay intact across upload.
    await notarizeBundle(bunRunner, {
      app: exportedApp,
      archive: notarizationZip,
      profile: configuration.notaryProfile,
      cwd: packageRoot,
    });

    announce("stapling and assessing");
    const options = { cwd: packageRoot };
    await stapleAndValidate(bunRunner, exportedApp, options);
    await assess(bunRunner, "app", exportedApp, options);
    await verifyCodesign(bunRunner, exportedApp, options);

    announce("building the distributable archive");
    const stagedDistributable = join(stagingDirectory, archiveName);
    await run(notarizationArchiveCommand(exportedApp, stagedDistributable));

    announce("promoting staged release atomically");
    await finalizeStagedRelease(stagingDirectory, releaseDirectory, {
      dryRun: false,
    });

    const finalExportedApp = join(releaseDirectory, "export", "TaskNotes.app");
    const finalDistributable = join(releaseDirectory, archiveName);
    const finalDsymDirectory = join(releaseDirectory, "dsyms");

    announce("done");
    console.log(`  app        ${finalExportedApp}`);
    console.log(`  archive    ${finalDistributable}`);
    console.log(`  dSYMs      ${finalDsymDirectory}`);
    console.log(
      `\n${archiveName} is the notarized, stapled build to hand out.\n` +
        `Keep ${basename(finalDsymDirectory)} somewhere permanent to symbolicate ` +
        "crash reports from this build.",
    );
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true });
    if (wroteProjectSpec) {
      await Bun.write(projectSpecPath, originalProjectYml);
      console.error("Rolled back project.yml after release failure.");
    }
    throw error;
  }
}

if (import.meta.main) {
  await main();
}
