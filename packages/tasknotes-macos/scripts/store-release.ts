import { readdir } from "node:fs/promises";
import path from "node:path";
import { validateNativeLicenseResources } from "./native-license-resources.ts";
import { writeLine } from "./script-io.ts";

/** Local archive/export only. This lane never uploads or changes Store records. */
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const platform = args.includes("--ios") ? "ios" : "macos";
const teamIndex = args.indexOf("--team-id");
const optionsIndex = args.indexOf("--export-options");

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

const team = teamIndex === -1 ? undefined : nonEmpty(args[teamIndex + 1]);
const options =
  optionsIndex === -1 ? undefined : nonEmpty(args[optionsIndex + 1]);
const repo = path.resolve(import.meta.dir, "../../..");
const root =
  platform === "ios"
    ? path.join(repo, "packages/tasks-for-obsidian/ios")
    : path.resolve(import.meta.dir, "..");
const name = platform === "ios" ? "TasksForObsidian" : "TaskNotes";
const identity =
  platform === "ios"
    ? "org.reactjs.native.example.TasksForObsidian"
    : "red.sjer.tasknotes.mac";
const output = path.join(root, ".build/store-release");
const archive = path.join(output, `${name}.xcarchive`);

async function run(command: string[], cwd = root): Promise<string> {
  const child = Bun.spawn(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if ((await child.exited) !== 0)
    throw new Error(`${command.join(" ")} failed.\n${stdout}\n${stderr}`);
  return stdout;
}

async function plist(file: string): Promise<Record<string, unknown>> {
  const result: unknown = JSON.parse(
    await run(["plutil", "-convert", "json", "-o", "-", file]),
  );
  if (typeof result !== "object" || result === null || Array.isArray(result))
    throw new Error("Expected a plist dictionary.");
  return Object.fromEntries(Object.entries(result));
}

async function validateArchitectures(
  executable: string,
  watchBundle: boolean,
): Promise<void> {
  const lipoOutput = await run(["lipo", "-archs", executable]);
  const archs = lipoOutput.trim().split(/\s+/);
  const hasWatchArch = archs.includes("arm64") || archs.includes("arm64_32");
  if (
    (watchBundle && !hasWatchArch) ||
    (!watchBundle && !archs.includes("arm64")) ||
    (platform === "macos" && !archs.includes("x86_64"))
  )
    throw new Error("Store archive architecture set is incomplete.");
}

async function validateSignature(
  app: string,
  extension: boolean,
  expectedTeam: string,
): Promise<void> {
  await run(["codesign", "--verify", "--deep", "--strict", app]);
  const signature = await run(["codesign", "-d", "--entitlements", ":-", app]);
  const entitlementFile = path.join(
    output,
    extension ? "widget-entitlements.plist" : "app-entitlements.plist",
  );
  await Bun.write(entitlementFile, signature);
  const entitlements = await plist(entitlementFile);
  if (
    entitlements["get-task-allow"] === true ||
    entitlements["com.apple.security.get-task-allow"] === true
  )
    throw new Error("Store executable allows debugging.");
  if (
    platform === "macos" &&
    entitlements["com.apple.security.app-sandbox"] !== true
  )
    throw new Error("Mac App Store executable must be sandboxed.");
  if (
    platform === "ios" &&
    (!Array.isArray(entitlements["com.apple.security.application-groups"]) ||
      !entitlements["com.apple.security.application-groups"].includes(
        "group.com.tasksforobsidian",
      ))
  )
    throw new Error("App and widget AppGroup capability is missing.");
  if (entitlements["com.apple.developer.team-identifier"] !== expectedTeam)
    throw new Error("Signed executable belongs to a different developer team.");
}

async function validateBundle(
  app: string,
  expected: string,
  extension = false,
  watchBundle = false,
): Promise<void> {
  const content =
    platform === "macos" && !extension ? path.join(app, "Contents") : app;
  const info = await plist(path.join(content, "Info.plist"));
  const executableName = info["CFBundleExecutable"];
  if (
    typeof executableName !== "string" ||
    info["CFBundleIdentifier"] !== expected
  )
    throw new Error("Archive has the wrong bundle identity or executable.");
  await validateArchitectures(
    path.join(
      content,
      platform === "macos" && !extension ? "MacOS" : "",
      executableName,
    ),
    watchBundle,
  );
  const resources =
    platform === "macos" && !extension
      ? path.join(content, "Resources")
      : content;
  const privacy = await plist(path.join(resources, "PrivacyInfo.xcprivacy"));
  if (
    privacy["NSPrivacyTracking"] !== false ||
    !Array.isArray(privacy["NSPrivacyAccessedAPITypes"])
  )
    throw new Error("Archive is missing its reviewed native privacy manifest.");
  await validateNativeLicenseResources(
    resources,
    path.join(repo, "packages/tasknotes-macos/Resources", platform),
    path.join(repo, "LICENSE"),
  );
  if (signing !== undefined)
    await validateSignature(app, extension, signing.team);
}

if (process.platform !== "darwin")
  throw new Error("Native Apple archive/export requires macOS and Xcode.");

function requireSigningInputs(): { team: string; options: string } {
  if (
    team === undefined ||
    options === undefined ||
    !/^[A-Z0-9]{10}$/.test(team) ||
    !args.includes("--encryption-reviewed")
  ) {
    throw new Error(
      "Signed export requires --team-id, a reviewed --export-options plist and --encryption-reviewed after owner export-compliance review.",
    );
  }
  return { team, options };
}

/** Present only for a real export; a dry run never signs. */
const signing = dryRun ? undefined : requireSigningInputs();
if (options !== undefined) {
  const exportOptions = await plist(path.resolve(options));
  if (
    exportOptions["method"] !== "app-store-connect" ||
    exportOptions["destination"] !== "export" ||
    exportOptions["teamID"] !== team
  )
    throw new Error(
      "Export options must select app-store-connect, local export and the exact developer team.",
    );
}
if (platform === "macos") await run(["swift", "package", "resolve"]);
await run([
  path.join(repo, "bin/mise"),
  "exec",
  "--",
  "bun",
  path.join(
    repo,
    "packages/tasknotes-macos/scripts/generate-native-notices.ts",
  ),
  ...(platform === "ios" ? ["--ios"] : []),
]);
await run([path.join(repo, "bin/mise"), "exec", "--", "xcodegen", "generate"]);
await run([
  "xcodebuild",
  "-project",
  `${name}.xcodeproj`,
  "-scheme",
  name,
  "-configuration",
  "Release",
  "-destination",
  platform === "ios" ? "generic/platform=iOS" : "generic/platform=macOS",
  "-archivePath",
  archive,
  "archive",
  "ONLY_ACTIVE_ARCH=NO",
  ...(platform === "macos" ? ["ARCHS=arm64 x86_64"] : []),
  ...(signing === undefined
    ? ["CODE_SIGNING_ALLOWED=NO"]
    : [
        `DEVELOPMENT_TEAM=${signing.team}`,
        "CODE_SIGN_STYLE=Automatic",
        "CODE_SIGN_IDENTITY=Apple Distribution",
      ]),
]);
const app = path.join(archive, "Products/Applications", `${name}.app`);
await validateBundle(app, identity);
if (platform === "ios") {
  const expectedExtensions: readonly (readonly [string, string])[] = [
    ["FacetShareExtension.appex", `${identity}.ShareExtension`],
    ["TasksWidget.appex", `${identity}.TasksWidget`],
  ];
  const extensionEntries = await readdir(path.join(app, "PlugIns"));
  const extensions = extensionEntries.toSorted();
  if (
    extensions.length !== expectedExtensions.length ||
    expectedExtensions.some(
      ([bundleName], index) => extensions[index] !== bundleName,
    )
  ) {
    throw new Error(
      `Registered iOS extensions do not match expected set (found: ${extensions.join(", ")}).`,
    );
  }
  for (const [bundleName, extensionIdentity] of expectedExtensions) {
    await validateBundle(
      path.join(app, "PlugIns", bundleName),
      extensionIdentity,
      true,
    );
  }
  const watchAppEntries = await readdir(path.join(app, "Watch"));
  const watchApps = watchAppEntries.toSorted();
  if (watchApps.length !== 1 || watchApps[0] !== "FacetWatch.app") {
    throw new Error(
      `Registered watchOS companion app does not match expected set (found: ${watchApps.join(", ")}).`,
    );
  }
  const watchApp = path.join(app, "Watch", "FacetWatch.app");
  await validateBundle(watchApp, `${identity}.watchkitapp`, false, true);
  const watchPlugInEntries = await readdir(path.join(watchApp, "PlugIns"));
  const watchPlugIns = watchPlugInEntries.toSorted();
  if (
    watchPlugIns.length !== 1 ||
    watchPlugIns[0] !== "FacetWatchWidgets.appex"
  ) {
    throw new Error(
      `Registered watchOS widget extensions do not match expected set (found: ${watchPlugIns.join(", ")}).`,
    );
  }
  await validateBundle(
    path.join(watchApp, "PlugIns", "FacetWatchWidgets.appex"),
    `${identity}.watchkitapp.widgets`,
    true,
    true,
  );
}
if (signing === undefined)
  writeLine(
    `Unsigned native archive validated: ${archive}. Signing, profile capability, export and Store acceptance remain unverified.`,
  );
else {
  await run([
    "xcodebuild",
    "-exportArchive",
    "-archivePath",
    archive,
    "-exportPath",
    path.join(output, "export"),
    "-exportOptionsPlist",
    path.resolve(signing.options),
  ]);
  const exported = await readdir(path.join(output, "export"));
  if (
    !exported.some((file) =>
      file.endsWith(platform === "ios" ? ".ipa" : ".pkg"),
    )
  )
    throw new Error("Local Store export artifact is missing.");
  writeLine(
    `Native Store artifact exported locally: ${path.join(output, "export")}. Nothing was submitted.`,
  );
}
