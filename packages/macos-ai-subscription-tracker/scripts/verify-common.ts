import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";

export const packageRoot = resolve(import.meta.dir, "..");

const EXPECTED_PLIST_VALUES: readonly (readonly [string, string])[] = [
  ["CFBundleIdentifier", "com.sjerred.QuotaBar"],
  ["CFBundleExecutable", "QuotaBar"],
  ["CFBundleDisplayName", "Brim"],
  ["CFBundleName", "Brim"],
  ["CFBundleIconFile", "Brim"],
  ["CFBundleIconName", "Brim"],
  ["CFBundlePackageType", "APPL"],
  ["LSApplicationCategoryType", "public.app-category.developer-tools"],
  ["LSMinimumSystemVersion", "15.0"],
  ["LSUIElement", "true"],
];

const EXPECTED_BUNDLE_ASSETS: readonly string[] = [
  "claude.svg",
  "codex.svg",
  "antigravity.svg",
  "cursor.svg",
  "kimi.svg",
  "grok.svg",
  "muse.svg",
  "brim-mark-light.svg",
  "brim-menubar-full.svg",
  "brim-menubar-low.svg",
  "brim-menubar-critical.svg",
  "brim-menubar-unavailable.svg",
  "NOTICE.md",
];

export function runCommand(command: string[], capture = false): string {
  const result = Bun.spawnSync(command, {
    cwd: packageRoot,
    stdout: capture ? "pipe" : "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  if (result.exitCode !== 0) process.exit(result.exitCode);
  return capture ? result.stdout.toString().trim() : "";
}

export async function verifyCommonBundleMetadata(
  appPath: string,
): Promise<string> {
  const plist = join(appPath, "Contents", "Info.plist");
  const resources = join(appPath, "Contents", "Resources");

  await access(join(appPath, "Contents", "MacOS", "QuotaBar"), constants.X_OK);
  await access(join(resources, "Brim.icns"));
  runCommand(["plutil", "-lint", plist]);
  for (const [key, expected] of EXPECTED_PLIST_VALUES) {
    const actual = runCommand(
      ["/usr/libexec/PlistBuddy", "-c", `Print :${key}`, plist],
      true,
    );
    if (actual !== expected) {
      throw new Error(`Unexpected ${key}: ${actual || "<missing>"}`);
    }
  }
  return resources;
}

export async function verifyBundleAssets(
  resourceDirectory: string,
): Promise<void> {
  for (const asset of EXPECTED_BUNDLE_ASSETS) {
    await access(join(resourceDirectory, asset));
  }
}
