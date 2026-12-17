import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isWslHost, readLinuxProcVersion } from "./desktop-preflight.ts";

export const TEN_GIB_BYTES = 10n * 1024n * 1024n * 1024n;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

export type StatFsReading = {
  readonly bsize: bigint | number;
  readonly bavail: bigint | number;
};

export type StatFsProbe = (targetPath: string) => Promise<StatFsReading>;

export type DiskTarget = {
  readonly label: string;
  readonly path: string;
};

export type CheckedDiskTarget = DiskTarget & {
  readonly availableBytes: bigint;
  readonly availableGib: string;
  readonly sufficient: boolean;
};

export type DockerDiskPreflightResult = {
  readonly ok: boolean;
  readonly minRequiredBytes: bigint;
  readonly checked: readonly CheckedDiskTarget[];
  readonly failures: readonly CheckedDiskTarget[];
  readonly message: string;
};

export type DockerDiskPreflightOptions = {
  readonly scratchPath?: string;
  readonly minRequiredBytes?: bigint;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly procVersion?: string;
  readonly statfs?: StatFsProbe;
};

function dedupeTargets(
  targets: readonly DiskTarget[],
  platform: NodeJS.Platform,
): DiskTarget[] {
  const seen = new Set<string>();
  const unique: DiskTarget[] = [];
  for (const target of targets) {
    const normalized =
      platform === "win32"
        ? path.win32.normalize(target.path).toLowerCase()
        : path.posix.normalize(target.path);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      unique.push(target);
    }
  }
  return unique;
}

export function selectDockerDiskTargets(options: {
  readonly platform: NodeJS.Platform;
  readonly isWsl2: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly scratchPath: string;
}): DiskTarget[] {
  if (options.platform === "linux" && options.isWsl2) {
    // WSL2's / reports the sparse ext4 VHDX virtual ceiling rather than the
    // physical Windows host disk backing Docker Desktop and WSL2 storage.
    return [{ label: "WSL2 Windows host drive", path: "/mnt/c" }];
  }

  if (options.platform === "win32") {
    const targets: DiskTarget[] = [];
    const localAppData = options.env["LOCALAPPDATA"]?.trim();
    if (localAppData !== undefined && localAppData !== "") {
      targets.push({
        label: "Docker Desktop data drive (LOCALAPPDATA)",
        path: localAppData,
      });
    }
    targets.push({
      label: "scratch drive",
      path: options.scratchPath,
    });
    return dedupeTargets(targets, options.platform);
  }

  return [{ label: "host scratch filesystem", path: options.scratchPath }];
}

function isEnoent(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function defaultStatFsWithAncestorFallback(
  targetPath: string,
  platform: NodeJS.Platform,
): Promise<StatFsReading> {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let candidate = pathApi.resolve(targetPath);
  for (;;) {
    try {
      return await statfs(candidate, { bigint: true });
    } catch (error: unknown) {
      const parent = pathApi.dirname(candidate);
      if (parent === candidate || !isEnoent(error)) {
        throw error;
      }
      candidate = parent;
    }
  }
}

function formatGib(bytes: bigint): string {
  const gib = Number(bytes) / BYTES_PER_GIB;
  return `${gib.toFixed(1)} GiB`;
}

export async function checkDockerDiskSpace(
  options: DockerDiskPreflightOptions = {},
): Promise<DockerDiskPreflightResult> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? Bun.env;
  const minRequiredBytes = options.minRequiredBytes ?? TEN_GIB_BYTES;
  const scratchPath = options.scratchPath ?? tmpdir();
  const procVersion = await readLinuxProcVersion(platform, options.procVersion);
  const wsl2 = isWslHost(platform, env, procVersion);
  const targets = selectDockerDiskTargets({
    platform,
    isWsl2: wsl2,
    env,
    scratchPath,
  });

  const statfsFn: StatFsProbe =
    options.statfs ??
    ((target) => defaultStatFsWithAncestorFallback(target, platform));

  const checked: CheckedDiskTarget[] = [];
  for (const target of targets) {
    const reading = await statfsFn(target.path);
    const availableBytes = BigInt(reading.bavail) * BigInt(reading.bsize);
    checked.push({
      ...target,
      availableBytes,
      availableGib: formatGib(availableBytes),
      sufficient: availableBytes >= minRequiredBytes,
    });
  }

  const failures = checked.filter((entry) => !entry.sufficient);
  if (failures.length === 0) {
    return {
      ok: true,
      minRequiredBytes,
      checked,
      failures: [],
      message: `Docker host disk preflight passed (${checked.map((c) => `${c.path}: ${c.availableGib}`).join(", ")}).`,
    };
  }

  const minGib = formatGib(minRequiredBytes);
  const details = failures
    .map(
      (entry) =>
        `- ${entry.label} (${entry.path}): ${entry.availableGib} free (< ${minGib} required)`,
    )
    .join("\n");
  const hint =
    platform === "win32" || wsl2
      ? "Free disk space on the Windows host drive or prune unused Docker images/volumes (`docker system prune -af` / `docker builder prune`) and compact Docker Desktop's VHDX before retrying."
      : "Free disk space or prune unused Docker artifacts (`docker system prune -af` / `docker builder prune`) before retrying.";

  return {
    ok: false,
    minRequiredBytes,
    checked,
    failures,
    message: `Insufficient free disk space for Docker run (minimum ${minGib} required):\n${details}\nHint: ${hint}`,
  };
}

export async function assertDockerDiskSpace(
  options: DockerDiskPreflightOptions = {},
): Promise<DockerDiskPreflightResult> {
  const result = await checkDockerDiskSpace(options);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
}

if (import.meta.main) {
  try {
    const scratchPath = process.argv[2] ?? tmpdir();
    await assertDockerDiskSpace({ scratchPath });
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
