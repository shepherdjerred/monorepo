#!/usr/bin/env bun

import { chmod, cp, mkdir, rename, rm, stat, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  HERMES_REPO_URL,
  buildLightEnv,
  defaultPaths,
  parseCliArgs,
  selectPnpmArtifact,
  unpackedOutputDir,
  verifyInstallStamp,
  type SupportedArch,
  type SupportedPlatform,
} from "./hermes_light_core.ts";

function resolvePlatform(): SupportedPlatform {
  if (process.platform === "darwin" || process.platform === "win32") {
    return process.platform;
  }
  throw new Error(
    `install-hermes-light supports macOS and Windows only (got ${process.platform})`,
  );
}

function resolveArch(): SupportedArch {
  if (process.arch === "arm64" || process.arch === "x64") {
    return process.arch;
  }
  throw new Error(`Unsupported architecture: ${process.arch}`);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function runCmd(
  argv: readonly string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<void> {
  const proc = Bun.spawn([...argv], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(
      `Command failed (exit ${code.toString()}): ${argv.join(" ")}`,
    );
  }
}

async function syncCheckout(sourceDir: string, ref: string): Promise<void> {
  const gitDir = path.join(sourceDir, ".git");
  if (await pathExists(gitDir)) {
    console.log(`[hermes-light] Fetching ${ref} in ${sourceDir}`);
    await runCmd([
      "git",
      "-C",
      sourceDir,
      "fetch",
      "--depth",
      "1",
      "origin",
      ref,
    ]);
    await runCmd(["git", "-C", sourceDir, "checkout", "-f", "FETCH_HEAD"]);
    return;
  }
  await mkdir(path.dirname(sourceDir), { recursive: true });
  console.log(
    `[hermes-light] Cloning ${HERMES_REPO_URL} (${ref}) into ${sourceDir}`,
  );
  await runCmd([
    "git",
    "clone",
    "--depth",
    "1",
    "--branch",
    ref,
    HERMES_REPO_URL,
    sourceDir,
  ]);
}

async function ensurePinnedPnpm(
  sourceDir: string,
  pnpmDir: string,
  platform: SupportedPlatform,
  arch: SupportedArch,
): Promise<string> {
  const rawLock: unknown = await Bun.file(
    path.join(sourceDir, "pm", "lock.json"),
  ).json();
  const artifact = selectPnpmArtifact(rawLock, platform, arch);
  await mkdir(pnpmDir, { recursive: true });
  const versionedBin = path.join(
    pnpmDir,
    platform === "win32"
      ? `pnpm-${artifact.version}.exe`
      : `pnpm-${artifact.version}`,
  );

  if (!(await pathExists(versionedBin))) {
    console.log(
      `[hermes-light] Downloading pinned pnpm ${artifact.version} (${platform}-${arch})`,
    );
    const response = await fetch(artifact.url);
    if (!response.ok) {
      throw new Error(
        `Failed to download pnpm ${artifact.version}: HTTP ${response.status.toString()}`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    const actualSha = hasher.digest("hex");
    if (actualSha !== artifact.sha256) {
      throw new Error(
        `pnpm sha256 mismatch: expected ${artifact.sha256}, got ${actualSha}`,
      );
    }
    const archivePath = path.join(pnpmDir, `pnpm-${artifact.version}.tgz`);
    const extractDir = path.join(pnpmDir, `.extract-${artifact.version}`);
    try {
      await Bun.write(archivePath, bytes);
      await rm(extractDir, { recursive: true, force: true });
      await mkdir(extractDir, { recursive: true });
      await runCmd([
        "tar",
        "-xzf",
        archivePath,
        "-C",
        extractDir,
        artifact.archiveMember,
      ]);
      const extracted = path.join(extractDir, artifact.archiveMember);
      await cp(extracted, versionedBin, { force: true });
      if (platform !== "win32") {
        await chmod(versionedBin, 0o755);
      }
    } finally {
      await rm(archivePath, { force: true });
      await rm(extractDir, { recursive: true, force: true });
    }
  }

  const activeBin = path.join(pnpmDir, artifact.binaryName);
  await rm(activeBin, { force: true });
  await (platform === "win32"
    ? cp(versionedBin, activeBin, { force: true })
    : symlink(path.basename(versionedBin), activeBin));
  return activeBin;
}

async function installMacApp(
  builtApp: string,
  installDir: string,
): Promise<void> {
  const stagingDir = `${installDir}.staging`;
  await rm(stagingDir, { recursive: true, force: true });
  await runCmd(["ditto", builtApp, stagingDir]);
  await rm(installDir, { recursive: true, force: true });
  await rename(stagingDir, installDir);
  console.log(`[hermes-light] Installed ${installDir}`);
}

async function installWindowsApp(
  builtDir: string,
  installDir: string,
): Promise<void> {
  const stagingDir = `${installDir}.staging`;
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(path.dirname(installDir), { recursive: true });
  await cp(builtDir, stagingDir, { recursive: true, force: true });
  await rm(installDir, { recursive: true, force: true });
  await rename(stagingDir, installDir);

  const exePath = path.win32.join(installDir, "Hermes Light.exe");
  const appData = Bun.env["APPDATA"];
  if (appData !== undefined && appData.length > 0) {
    const shortcutPath = path.win32.join(
      appData,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Hermes Light.lnk",
    );
    const psScript = [
      "$sh = New-Object -ComObject WScript.Shell",
      "$lnk = $sh.CreateShortcut($env:HERMES_SHORTCUT_PATH)",
      "$lnk.TargetPath = $env:HERMES_EXE_PATH",
      "$lnk.WorkingDirectory = $env:HERMES_INSTALL_DIR",
      "$lnk.Save()",
    ].join("; ");
    const psEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(Bun.env)) {
      if (value !== undefined) {
        psEnv[key] = value;
      }
    }
    psEnv["HERMES_SHORTCUT_PATH"] = shortcutPath;
    psEnv["HERMES_EXE_PATH"] = exePath;
    psEnv["HERMES_INSTALL_DIR"] = installDir;
    await runCmd(["powershell", "-NoProfile", "-Command", psScript], {
      env: psEnv,
    });
    console.log(`[hermes-light] Updated Start Menu shortcut ${shortcutPath}`);
  }
  console.log(`[hermes-light] Installed ${installDir}`);
}

export async function main(
  argv: readonly string[] = Bun.argv.slice(2),
): Promise<void> {
  const options = parseCliArgs(argv);
  const platform = resolvePlatform();
  const arch = resolveArch();
  const defaults = defaultPaths(platform, homedir(), Bun.env["LOCALAPPDATA"]);
  const sourceDir = options.sourceDir ?? defaults.sourceDir;
  const installDir = options.installDir ?? defaults.installDir;
  const pnpmDir = defaults.pnpmDir;

  if (options.dryRun) {
    console.log(
      JSON.stringify(
        {
          ref: options.ref,
          platform,
          arch,
          sourceDir,
          pnpmDir,
          installDir,
          skipFetch: options.skipFetch,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (!options.skipFetch) {
    await syncCheckout(sourceDir, options.ref);
  }

  const pnpmBin = await ensurePinnedPnpm(sourceDir, pnpmDir, platform, arch);
  const env = buildLightEnv(Bun.env, pnpmDir, platform);

  await runCmd([pnpmBin, "install", "--frozen-lockfile"], {
    cwd: sourceDir,
    env,
  });
  await runCmd(
    [
      "node",
      path.join(sourceDir, "scripts", "build", "electron-runtime.mjs"),
      "--source",
      sourceDir,
    ],
    { cwd: sourceDir, env },
  );
  await runCmd([pnpmBin, "--dir", "apps/desktop", "run", "pack"], {
    cwd: sourceDir,
    env,
  });

  const builtOutput = unpackedOutputDir(sourceDir, platform, arch);
  const stampPath =
    platform === "darwin"
      ? path.join(builtOutput, "Contents", "Resources", "install-stamp.json")
      : path.join(builtOutput, "resources", "install-stamp.json");
  const stamp = verifyInstallStamp(await Bun.file(stampPath).json());
  console.log(
    `[hermes-light] Verified light build (${stamp.commit.slice(0, 12)}, built ${stamp.builtAt})`,
  );

  await (platform === "darwin"
    ? installMacApp(builtOutput, installDir)
    : installWindowsApp(builtOutput, installDir));
}

if (import.meta.main) {
  await main();
}
