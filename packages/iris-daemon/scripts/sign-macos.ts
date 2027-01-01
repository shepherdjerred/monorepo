import { chmod, copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

export const IRIS_DAEMON_BUNDLE_ID = "com.jerred.iris-daemon";
export const IRIS_DAEMON_APP_NAME = "IrisDaemon.app";
export const IRIS_APPLE_DATA_BUNDLE_ID = "com.jerred.iris.apple-data";
export const IRIS_APPLE_DATA_APP_NAME = "AppleData.app";

const DEVELOPER_ID_RE = /"(Developer ID Application:[^"]+)"/u;

const BUN_ENTITLEMENTS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
  <key>com.apple.security.automation.apple-events</key>
  <true/>
</dict>
</plist>
`;

function buildIrisDaemonInfoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${IRIS_DAEMON_BUNDLE_ID}</string>
  <key>CFBundleName</key>
  <string>IrisDaemon</string>
  <key>CFBundleDisplayName</key>
  <string>Iris Daemon</string>
  <key>CFBundleExecutable</key>
  <string>iris-daemon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSDocumentsFolderUsageDescription</key>
  <string>Iris reads and writes your Obsidian vaults with your approval.</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>Iris sends approved emails, iMessages, and calendar changes through Apple Mail, Messages, and Calendar.</string>
</dict>
</plist>
`;
}

async function runOrThrow(cmd: readonly string[]): Promise<{
  readonly stdout: string;
  readonly stderr: string;
}> {
  const res = await spawnAndCapture(cmd);
  if (res.exitCode !== 0) {
    throw new Error(
      `Command failed (${String(res.exitCode)}): ${cmd.join(" ")}\n${res.stderr || res.stdout}`,
    );
  }
  return { stdout: res.stdout, stderr: res.stderr };
}

export async function resolveSigningIdentity(): Promise<string> {
  const explicit = Bun.env["IRIS_SIGN_IDENTITY"]?.trim();
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }
  const { stdout } = await runOrThrow([
    "security",
    "find-identity",
    "-v",
    "-p",
    "codesigning",
  ]);
  const first = DEVELOPER_ID_RE.exec(stdout)?.[1];
  if (first === undefined) {
    throw new Error(
      "No valid 'Developer ID Application' certificate found in Keychain. " +
        "Install the Developer ID certificate or set IRIS_SIGN_IDENTITY.",
    );
  }
  return first;
}

export async function writeBunEntitlements(distDir: string): Promise<string> {
  const entitlementsPath = path.join(distDir, "bun-entitlements.plist");
  await writeFile(entitlementsPath, BUN_ENTITLEMENTS_PLIST, "utf8");
  return entitlementsPath;
}

async function verifySignedAppBundle(
  appDir: string,
  expectedBundleId: string,
): Promise<void> {
  await runOrThrow([
    "codesign",
    "--verify",
    "--deep",
    "--strict",
    "--verbose=2",
    appDir,
  ]);
  const reqOut = await runOrThrow(["codesign", "-d", "-r", "-", appDir]);
  const combined = `${reqOut.stdout}\n${reqOut.stderr}`;
  if (
    !combined.includes(`identifier "${expectedBundleId}"`) ||
    !combined.includes("subject.OU")
  ) {
    throw new Error(
      `Expected stable Developer ID designated requirement (${expectedBundleId}) on ${appDir}, got:\n${combined}`,
    );
  }
}

/** The commands Iris's shell can run that talk to the daemon. */
export const SIGNED_CLI_NAMES = [
  "iris-approve",
  "iris-guard",
  "iris-cred",
  "iris-send",
  "iris-ask",
  "iris-chats",
  "iris-proxy",
  "iris-heartbeat",
  "iris-obsidian",
  "iris-sync-apps",
  "iris-vault-req",
] as const;

export async function packageAndSignDaemonApp(options: {
  readonly daemonBinaryPath: string;
  readonly distDir: string;
  readonly identity: string;
  readonly entitlementsPath: string;
}): Promise<string> {
  const appDir = path.join(options.distDir, IRIS_DAEMON_APP_NAME);
  const contentsDir = path.join(appDir, "Contents");
  const macOsDir = path.join(contentsDir, "MacOS");
  const bundledBin = path.join(macOsDir, "iris-daemon");

  await rm(appDir, { recursive: true, force: true });
  await mkdir(macOsDir, { recursive: true });
  await writeFile(
    path.join(contentsDir, "Info.plist"),
    buildIrisDaemonInfoPlist(),
    "utf8",
  );
  await copyFile(options.daemonBinaryPath, bundledBin);
  await chmod(bundledBin, 0o755);

  await runOrThrow([
    "codesign",
    "--force",
    "--options",
    "runtime",
    "--timestamp",
    "--entitlements",
    options.entitlementsPath,
    "--sign",
    options.identity,
    appDir,
  ]);
  await verifySignedAppBundle(appDir, IRIS_DAEMON_BUNDLE_ID);
  return appDir;
}

export async function signStandaloneBinary(options: {
  readonly binaryPath: string;
  readonly identifier: string;
  readonly identity: string;
  readonly entitlementsPath: string;
}): Promise<void> {
  await chmod(options.binaryPath, 0o755);
  await runOrThrow([
    "codesign",
    "--force",
    "--options",
    "runtime",
    "--timestamp",
    "--entitlements",
    options.entitlementsPath,
    "--identifier",
    options.identifier,
    "--sign",
    options.identity,
    options.binaryPath,
  ]);
  await runOrThrow([
    "codesign",
    "--verify",
    "--strict",
    "--verbose=2",
    options.binaryPath,
  ]);
}

export async function buildAndSignAppleDataApp(options: {
  readonly appleDataSourceDir: string;
  readonly distDir: string;
  readonly identity: string;
}): Promise<string> {
  const appDir = path.join(options.distDir, IRIS_APPLE_DATA_APP_NAME);
  const contentsDir = path.join(appDir, "Contents");
  const macOsDir = path.join(contentsDir, "MacOS");
  const bundledBin = path.join(macOsDir, "apple-data");

  await rm(appDir, { recursive: true, force: true });
  await mkdir(macOsDir, { recursive: true });
  await copyFile(
    path.join(options.appleDataSourceDir, "Info.plist"),
    path.join(contentsDir, "Info.plist"),
  );
  await runOrThrow([
    "swiftc",
    "-O",
    "-target",
    "arm64-apple-macosx14.0",
    "-o",
    bundledBin,
    path.join(options.appleDataSourceDir, "main.swift"),
  ]);
  await chmod(bundledBin, 0o755);
  await runOrThrow(["xattr", "-cr", appDir]);
  await runOrThrow([
    "codesign",
    "--force",
    "--options",
    "runtime",
    "--timestamp",
    "--sign",
    options.identity,
    appDir,
  ]);
  await verifySignedAppBundle(appDir, IRIS_APPLE_DATA_BUNDLE_ID);
  return appDir;
}
