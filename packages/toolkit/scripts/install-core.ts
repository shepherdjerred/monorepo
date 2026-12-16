import {
  chmod,
  copyFile,
  link,
  mkdir,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  buildDefineFlags,
  type ToolkitBuildStamp,
} from "#lib/version/build-stamp.ts";

export type InstallPlatform = "darwin" | "linux" | "win32";

export type InstallPaths = {
  readonly binary: string;
  readonly legacyBinary: string;
  readonly brimBinary: string;
};

function pathFor(platform: InstallPlatform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

export function installPaths(
  home: string,
  platform: InstallPlatform = "darwin",
): InstallPaths {
  const bin = pathFor(platform).join(home, ".local", "bin");
  const exe = platform === "win32" ? ".exe" : "";
  return {
    binary: pathFor(platform).join(bin, `toolkit${exe}`),
    legacyBinary: pathFor(platform).join(bin, `tools${exe}`),
    brimBinary: pathFor(platform).join(bin, `brim${exe}`),
  };
}

export type BuildStep = {
  readonly argv: readonly string[];
  /** The compiled file, relative to the package root. */
  readonly output: string;
  /** Where the compiled file is installed. */
  readonly destination: string;
};

/**
 * What `install:local` compiles on each platform. Windows installs native
 * toolkit.exe and brim.exe; the Scheduled Task keeps using brim.exe sync push.
 */
export function buildSteps(
  home: string,
  platform: InstallPlatform,
  stamp?: ToolkitBuildStamp | null,
): BuildStep[] {
  const paths = installPaths(home, platform);
  const defines = buildDefineFlags(stamp);
  if (platform === "win32") {
    return [
      {
        argv: [
          "bun",
          "build",
          "./src/index.ts",
          "--compile",
          ...defines,
          "--target=bun-windows-x64",
          "--external",
          "ffmpeg-static",
          "--outfile=dist/toolkit.exe",
        ],
        output: "dist/toolkit.exe",
        destination: paths.binary,
      },
      {
        argv: [
          "bun",
          "build",
          "./src/brim.ts",
          "--compile",
          "--target=bun-windows-x64",
          "--outfile=dist/brim.exe",
        ],
        output: "dist/brim.exe",
        destination: paths.brimBinary,
      },
    ];
  }
  return [
    {
      argv: [
        "bun",
        "build",
        "./src/index.ts",
        "--compile",
        ...defines,
        "--external",
        "ffmpeg-static",
        "--outfile=dist/toolkit",
      ],
      output: "dist/toolkit",
      destination: paths.binary,
    },
    {
      argv: [
        "bun",
        "build",
        "./src/brim.ts",
        "--compile",
        "--outfile=dist/brim",
      ],
      output: "dist/brim",
      destination: paths.brimBinary,
    },
  ];
}

export function installPlatform(platform: string): InstallPlatform {
  if (platform === "darwin" || platform === "linux" || platform === "win32") {
    return platform;
  }
  throw new Error(`install:local does not support platform ${platform}`);
}

/**
 * The SHA-1 of the one Developer ID Application identity in
 * `security find-identity -v -p codesigning` output.
 *
 * Installed binaries carry this stable signature, not an ad-hoc one: the
 * credential cache's Keychain items trust toolkit by its code signature, and
 * an ad-hoc identity changes on every build, which would block unattended
 * agents on an access prompt. Zero or several matches fail loudly.
 */
export function developerIdIdentity(findIdentityOutput: string): string {
  const matches = findIdentityOutput
    .split("\n")
    .filter((line) => line.includes('"Developer ID Application: '))
    .flatMap((line) => {
      const hash = /\b([0-9A-F]{40})\b/.exec(line)?.[1];
      return hash === undefined ? [] : [hash];
    });
  const unique = [...new Set(matches)];
  if (unique.length === 1 && unique[0] !== undefined) return unique[0];
  throw new Error(
    unique.length === 0
      ? 'install:local needs a "Developer ID Application" signing identity in the login Keychain; see packages/dotfiles/MACOS_FRESH_INSTALL.md'
      : `install:local found ${String(unique.length)} "Developer ID Application" identities; keep exactly one in the login Keychain`,
  );
}

/** Path where Windows installs the 0-byte NTFS hardlink to `toolkit.exe` for `TURBO_BINARY_PATH`. */
export function windowsTurboShimPath(home: string): string {
  return path.win32.join(
    home,
    ".local",
    "share",
    "toolkit",
    "shims",
    "turbo.exe",
  );
}

export type InstallReplaceFs = {
  readonly rm: (filePath: string) => Promise<void>;
  readonly rename: (oldPath: string, newPath: string) => Promise<void>;
};

export type TurboShimFs = InstallReplaceFs & {
  readonly mkdir: (dir: string) => Promise<void>;
  readonly link: (existingPath: string, newPath: string) => Promise<void>;
};

const defaultInstallReplaceFs: InstallReplaceFs = {
  rm: async (filePath) => {
    await rm(filePath, { force: true });
  },
  rename: async (oldPath, newPath) => {
    await rename(oldPath, newPath);
  },
};

const defaultTurboShimFs: TurboShimFs = {
  ...defaultInstallReplaceFs,
  mkdir: async (dir) => {
    await mkdir(dir, { recursive: true });
  },
  link: async (existingPath, newPath) => {
    await link(existingPath, newPath);
  },
};

/**
 * Replace an installed executable or hardlink safely even when Windows holds
 * an image lock on the existing `.exe` (NTFS permits renaming a running binary
 * aside, whereas `rm` fails with `EFAULT`/`EBUSY`). Restores the renamed
 * backup if placing the replacement fails.
 */
export async function replaceInstalledFile(
  destination: string,
  place: () => Promise<void>,
  fsOps: InstallReplaceFs = defaultInstallReplaceFs,
  pid: number = process.pid,
): Promise<void> {
  let backup: string | null = null;
  try {
    await fsOps.rm(destination);
  } catch {
    backup = `${destination}.${String(pid)}.old`;
    await fsOps.rename(destination, backup);
  }
  try {
    await place();
  } catch (error: unknown) {
    if (backup !== null) {
      try {
        await fsOps.rename(backup, destination);
      } catch {
        // Preserve the original placement error if restoring backup also fails.
      }
    }
    throw error;
  }
  if (backup !== null) {
    try {
      await fsOps.rm(backup);
    } catch {
      // Running Windows processes keep the `.old` handle until exit.
    }
  }
}

/**
 * Create or refresh the hardlink from `sourceBinary` to `shimPath` so
 * `TURBO_BINARY_PATH` executes the multi-call `turbo.exe` alias with zero extra
 * disk bytes and no admin privileges on Windows.
 */
export async function syncTurboShimHardlink(
  sourceBinary: string,
  shimPath: string,
  fsOps: TurboShimFs = defaultTurboShimFs,
  pid: number = process.pid,
): Promise<void> {
  const dir = shimPath.includes("\\")
    ? path.win32.dirname(shimPath)
    : path.posix.dirname(shimPath);
  await fsOps.mkdir(dir);
  await replaceInstalledFile(
    shimPath,
    () => fsOps.link(sourceBinary, shimPath),
    fsOps,
    pid,
  );
}

/** codesign argv for an installed binary, e.g. identifier `red.sjer.toolkit`. */
export function codesignArgv(
  identity: string,
  destination: string,
  identifierName?: string,
): string[] {
  const name = identifierName ?? destination.split("/").at(-1) ?? "toolkit";
  return [
    "codesign",
    "--force",
    "--sign",
    identity,
    "--identifier",
    `red.sjer.${name}`,
    "--timestamp=none",
    destination,
  ];
}

export type InstallBinaryFs = {
  readonly chmod: typeof chmod;
  readonly copyFile: typeof copyFile;
  readonly mkdir: typeof mkdir;
  readonly readdir: typeof readdir;
  readonly rename: typeof rename;
  readonly rm: typeof rm;
};

export type InstallBinaryOptions = {
  readonly pid?: number | undefined;
  readonly sign?:
    | ((stagedPath: string, identifierName: string) => Promise<void>)
    | undefined;
  readonly fs?: Partial<InstallBinaryFs> | undefined;
};

const ErrnoSchema = z.looseObject({ code: z.string() });
const IGNORED_STALE_CODES = new Set([
  "ENOENT",
  "EPERM",
  "EBUSY",
  "EACCES",
  "EFAULT",
]);

function errorCode(error: unknown): string | undefined {
  const parsed = ErrnoSchema.safeParse(error);
  return parsed.success ? parsed.data.code : undefined;
}

function isIgnoredStaleError(error: unknown): boolean {
  const code = errorCode(error);
  return code !== undefined && IGNORED_STALE_CODES.has(code);
}

function isStaleOldEntry(entry: string, basename: string): boolean {
  return (
    entry === `${basename}.old` ||
    (entry.startsWith(`${basename}.`) && entry.endsWith(".old"))
  );
}

async function cleanStaleWindowsBinaries(
  dir: string,
  basename: string,
  fsOps: InstallBinaryFs,
): Promise<void> {
  let entries: string[];
  try {
    entries = await fsOps.readdir(dir);
  } catch (error) {
    if (isIgnoredStaleError(error)) return;
    throw error;
  }
  for (const entry of entries) {
    if (!isStaleOldEntry(entry, basename)) continue;
    try {
      await fsOps.rm(path.join(dir, entry), { force: true });
    } catch (error) {
      if (!isIgnoredStaleError(error)) throw error;
    }
  }
}

async function bestEffortRm(
  targetPath: string,
  fsOps: InstallBinaryFs,
): Promise<void> {
  try {
    await fsOps.rm(targetPath, { force: true });
  } catch {
    // Best-effort cleanup of staged temporary files.
  }
}

async function bestEffortRestore(
  oldPath: string,
  destination: string,
  fsOps: InstallBinaryFs,
): Promise<void> {
  try {
    await fsOps.rename(oldPath, destination);
  } catch {
    // Best-effort rollback when swap rename fails.
  }
}

async function moveExistingBinaryToOld(
  destination: string,
  oldPath: string,
  tmpPath: string,
  fsOps: InstallBinaryFs,
): Promise<boolean> {
  try {
    await fsOps.rename(destination, oldPath);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    await bestEffortRm(tmpPath, fsOps);
    throw error;
  }
}

async function installWindowsBinary(params: {
  readonly source: string;
  readonly destination: string;
  readonly tmpPath: string;
  readonly oldPath: string;
  readonly fsOps: InstallBinaryFs;
}): Promise<void> {
  const { source, destination, tmpPath, oldPath, fsOps } = params;
  await cleanStaleWindowsBinaries(
    path.dirname(destination),
    path.basename(destination),
    fsOps,
  );
  await fsOps.copyFile(source, tmpPath);
  const movedOld = await moveExistingBinaryToOld(
    destination,
    oldPath,
    tmpPath,
    fsOps,
  );
  try {
    await fsOps.rename(tmpPath, destination);
  } catch (error) {
    if (movedOld) {
      await bestEffortRestore(oldPath, destination, fsOps);
    }
    await bestEffortRm(tmpPath, fsOps);
    throw error;
  }
  if (movedOld) {
    try {
      await fsOps.rm(oldPath, { force: true });
    } catch (error) {
      if (!isIgnoredStaleError(error)) throw error;
    }
  }
}

async function installPosixBinary(params: {
  readonly source: string;
  readonly destination: string;
  readonly tmpPath: string;
  readonly options: InstallBinaryOptions;
  readonly fsOps: InstallBinaryFs;
}): Promise<void> {
  const { source, destination, tmpPath, options, fsOps } = params;
  await fsOps.copyFile(source, tmpPath);
  try {
    await fsOps.chmod(tmpPath, 0o755);
    if (options.sign !== undefined) {
      await options.sign(tmpPath, path.basename(destination));
    }
    await fsOps.rename(tmpPath, destination);
  } catch (error) {
    await bestEffortRm(tmpPath, fsOps);
    throw error;
  }
}

/**
 * Install a compiled binary to `destination`.
 *
 * On Windows, a running binary cannot be overwritten or unlinked directly, so
 * we clean stale `.old` files best-effort, stage to `.tmp`, rename the live
 * binary to `.old`, rename `.tmp` into place (rolling back on error), and
 * best-effort remove `.old`. On POSIX, we stage, `chmod(0o755)`, optionally
 * codesign with the final basename identifier, and atomically `rename`.
 */
export async function installBinary(
  source: string,
  destination: string,
  platform: InstallPlatform,
  options: InstallBinaryOptions = {},
): Promise<void> {
  const fsOps: InstallBinaryFs = {
    chmod: options.fs?.chmod ?? chmod,
    copyFile: options.fs?.copyFile ?? copyFile,
    mkdir: options.fs?.mkdir ?? mkdir,
    readdir: options.fs?.readdir ?? readdir,
    rename: options.fs?.rename ?? rename,
    rm: options.fs?.rm ?? rm,
  };
  const pid = options.pid ?? process.pid;
  await fsOps.mkdir(path.dirname(destination), { recursive: true });
  const tmpPath = `${destination}.${String(pid)}.tmp`;

  if (platform === "win32") {
    const oldPath = `${destination}.${String(pid)}.old`;
    await installWindowsBinary({
      source,
      destination,
      tmpPath,
      oldPath,
      fsOps,
    });
    return;
  }

  await installPosixBinary({ source, destination, tmpPath, options, fsOps });
}
