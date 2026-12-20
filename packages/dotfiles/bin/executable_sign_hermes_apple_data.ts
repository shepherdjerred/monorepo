#!/usr/bin/env bun

import { chmod, cp, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";

const IDENTITY =
  "Developer ID Application: JERRED ARTHUR SHEPHERD (63ZAG7X889)";
const TEAM_ID = "63ZAG7X889";
const BUNDLE_ID = "com.jerred.hermes.apple-data";
const EXECUTABLE = "apple-data";

const dotfilesRoot = path.resolve(import.meta.dir, "..");
const source = path.join(dotfilesRoot, "hermes-apple-data", "main.swift");
const infoPlist = path.join(dotfilesRoot, "hermes-apple-data", "Info.plist");
const app = path.join(dotfilesRoot, "private_dot_hermes", "AppleData.app");

type CommandOutput = {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

function command(binary: string, args: readonly string[]): CommandOutput {
  const result = Bun.spawnSync([binary, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    status: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function run(binary: string, args: readonly string[]): string {
  const result = command(binary, args);
  if (result.status !== 0) {
    const detail = `${result.stderr}${result.stdout}`.trim();
    const status = result.status === null ? "signal" : String(result.status);
    throw new Error(
      `${binary} ${args.join(" ")} failed (${status}): ${detail}`,
    );
  }
  return result.stdout;
}

function assertDeveloperIdAvailable(): void {
  const identities = run("security", [
    "find-identity",
    "-v",
    "-p",
    "codesigning",
  ]);
  if (!identities.includes(`"${IDENTITY}"`)) {
    throw new Error(
      `Refusing to sign. ${IDENTITY} is not a valid codesigning identity.`,
    );
  }
}

function assertSignature(appPath: string): void {
  const result = command("codesign", ["-dv", "--verbose=4", appPath]);
  const detail = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0) {
    throw new Error(`codesign -dv failed: ${detail.trim()}`);
  }
  const identifier = /^Identifier=(.*)$/m.exec(detail)?.[1];
  const team = /^TeamIdentifier=(.*)$/m.exec(detail)?.[1];
  const flags = /^CodeDirectory\b.* flags=0x[0-9a-fA-F]+\(([^)]*)\)/m.exec(
    detail,
  )?.[1];
  const authority = /^Authority=(.*)$/m.exec(detail)?.[1];
  if (identifier !== BUNDLE_ID) {
    throw new Error(
      `Identifier is ${identifier ?? "missing"}, expected ${BUNDLE_ID}`,
    );
  }
  if (team !== TEAM_ID) {
    throw new Error(
      `TeamIdentifier is ${team ?? "missing"}, expected ${TEAM_ID}`,
    );
  }
  if (flags?.split(",").includes("runtime") !== true) {
    throw new Error(
      `Hardened runtime flag is missing (${flags ?? "no flags"})`,
    );
  }
  if (authority !== IDENTITY) {
    throw new Error(
      `Authority is ${authority ?? "missing"}, expected ${IDENTITY}`,
    );
  }
}

async function sign(): Promise<void> {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error(
      "sign-hermes-apple-data builds an arm64 macOS bundle (this host is " +
        `${process.platform}/${process.arch})`,
    );
  }
  assertDeveloperIdAvailable();
  const sdk = run("xcrun", ["--show-sdk-path"]).trim();
  const staging = `${app}.staging`;
  await rm(staging, { recursive: true, force: true });
  const macos = path.join(staging, "Contents", "MacOS");
  await mkdir(macos, { recursive: true });
  const binary = path.join(macos, EXECUTABLE);
  run("swiftc", [
    "-O",
    "-target",
    "arm64-apple-macosx14.0",
    "-sdk",
    sdk,
    "-o",
    binary,
    source,
  ]);
  await chmod(binary, 0o755);
  await cp(infoPlist, path.join(staging, "Contents", "Info.plist"));
  run("xattr", ["-cr", staging]);
  run("codesign", [
    "--force",
    "--sign",
    IDENTITY,
    "--options",
    "runtime",
    "--timestamp",
    staging,
  ]);
  assertSignature(staging);
  await rm(app, { recursive: true, force: true });
  await cp(staging, app, { recursive: true });
  await rm(staging, { recursive: true, force: true });
  assertSignature(app);
  // Chezmoi sets the executable bit only for an executable_ source name, then
  // strips that prefix. The installed path stays Contents/MacOS/apple-data.
  await rename(
    path.join(app, "Contents", "MacOS", EXECUTABLE),
    path.join(app, "Contents", "MacOS", `executable_${EXECUTABLE}`),
  );
  process.stdout.write(`${app}\n`);
}

if (import.meta.main) {
  try {
    await sign();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
