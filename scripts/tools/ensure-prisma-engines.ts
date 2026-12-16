#!/usr/bin/env bun

/**
 * Ensure Prisma's schema-engine binary is downloaded once serially before
 * Turbo runs concurrent `prisma generate` tasks across workspace packages.
 *
 * When `bun install` skips `@prisma/engines` postinstall or runs on a fresh
 * checkout, parallel `prisma generate` invocations race to download and rename
 * `schema-engine-windows.exe` into the shared `.bun/@prisma+engines@...`
 * directory, failing with `EPERM`.
 */

import { mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { z } from "zod";

export const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");
export const PRISMA_ENGINE_LOCK_RELATIVE_PATH = path.join(
  "node_modules",
  ".prisma-engine.lock",
);

const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const DEFAULT_STALE_AGE_MS = 300_000;
const DEFAULT_EMPTY_GRACE_MS = 1000;
const DEFAULT_POLL_INTERVAL_MS = 100;

const LockPayloadSchema = z.object({
  pid: z.number().int().positive(),
  createdAt: z.number().nonnegative(),
});

type LockPayload = z.infer<typeof LockPayloadSchema>;

export type LockOptions = {
  readonly waitTimeoutMs?: number;
  readonly staleAgeMs?: number;
  readonly emptyGraceMs?: number;
  readonly pollIntervalMs?: number;
  readonly isProcessAlive?: (pid: number) => boolean;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
};

type PrismaEnginesModule = {
  readonly ensureNeededBinariesExist: (options: {
    readonly download: unknown;
  }) => Promise<void>;
  readonly getEnginesPath: () => string;
};

type PrismaFetchEngineModule = {
  readonly download: unknown;
};

const PrismaEnginesModuleSchema = z.object({
  ensureNeededBinariesExist: z.custom<
    (options: { readonly download: unknown }) => Promise<void>
  >((value) => typeof value === "function"),
  getEnginesPath: z.custom<() => string>(
    (value) => typeof value === "function",
  ),
});

const PrismaFetchEngineModuleSchema = z.object({
  download: z.custom<unknown>((value) => typeof value === "function"),
});

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const { code } = error;
  return typeof code === "string" ? code : undefined;
}

export function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // On Windows/POSIX, EPERM means the process exists without signal permission.
    return getErrorCode(error) !== "ESRCH";
  }
}

async function inspectStaleLock(
  lockPath: string,
  options: {
    readonly now: number;
    readonly staleAgeMs: number;
    readonly emptyGraceMs: number;
    readonly isProcessAlive: (pid: number) => boolean;
  },
): Promise<string | undefined> {
  let raw: string;
  let mtimeMs: number;
  try {
    [raw, { mtimeMs }] = await Promise.all([
      readFile(lockPath, "utf8"),
      stat(lockPath),
    ]);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return undefined;
    }
    throw error;
  }

  const trimmed = raw.trim();
  if (trimmed === "") {
    return options.now - mtimeMs >= options.emptyGraceMs
      ? "empty lockfile exceeded grace window"
      : undefined;
  }

  let parsedPayload: LockPayload | undefined;
  try {
    const parsed = LockPayloadSchema.safeParse(JSON.parse(trimmed));
    parsedPayload = parsed.success ? parsed.data : undefined;
  } catch {
    parsedPayload = undefined;
  }

  if (parsedPayload === undefined) {
    return options.now - mtimeMs >= options.emptyGraceMs
      ? "corrupt lockfile payload"
      : undefined;
  }

  if (!options.isProcessAlive(parsedPayload.pid)) {
    return `process ${String(parsedPayload.pid)} is dead (ESRCH)`;
  }

  if (options.now - parsedPayload.createdAt > options.staleAgeMs) {
    return `lock age ${String(options.now - parsedPayload.createdAt)}ms exceeded stale limit`;
  }

  return undefined;
}

/**
 * Acquire an atomic lockfile via `open(path, "wx")` with stale-PID eviction
 * and age-based / wait-based timeout recovery.
 */
export async function acquirePrismaEngineLock(
  lockPath: string,
  options: LockOptions = {},
): Promise<() => Promise<void>> {
  const waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const staleAgeMs = options.staleAgeMs ?? DEFAULT_STALE_AGE_MS;
  const emptyGraceMs = options.emptyGraceMs ?? DEFAULT_EMPTY_GRACE_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
  const now = options.now ?? (() => Date.now());
  const warn =
    options.warn ??
    ((message: string) => {
      console.warn(message);
    });

  await mkdir(path.dirname(lockPath), { recursive: true });
  const startedAt = now();

  for (;;) {
    try {
      const handle = await open(lockPath, "wx");
      try {
        const payload: LockPayload = {
          pid: process.pid,
          createdAt: now(),
        };
        await handle.writeFile(JSON.stringify(payload), "utf8");
      } finally {
        await handle.close();
      }

      const cleanupSync = () => {
        void (async () => {
          try {
            await rm(lockPath, { force: true });
          } finally {
            process.exit(1);
          }
        })();
      };
      process.on("SIGINT", cleanupSync);
      process.on("SIGTERM", cleanupSync);

      let released = false;
      return async () => {
        if (released) return;
        released = true;
        process.off("SIGINT", cleanupSync);
        process.off("SIGTERM", cleanupSync);
        await rm(lockPath, { force: true });
      };
    } catch (error) {
      if (getErrorCode(error) !== "EEXIST") {
        throw error;
      }

      const staleReason = await inspectStaleLock(lockPath, {
        now: now(),
        staleAgeMs,
        emptyGraceMs,
        isProcessAlive,
      });
      if (staleReason !== undefined) {
        warn(`Removing stale Prisma engine lock (${staleReason})`);
        await rm(lockPath, { force: true });
        continue;
      }

      if (now() - startedAt >= waitTimeoutMs) {
        throw new Error(
          `Timed out after ${String(waitTimeoutMs)}ms waiting for Prisma engine lock at ${lockPath}`,
          { cause: error },
        );
      }
      await Bun.sleep(pollIntervalMs);
    }
  }
}

export async function withPrismaEngineLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const release = await acquirePrismaEngineLock(lockPath, options);
  try {
    return await fn();
  } finally {
    await release();
  }
}

/**
 * Locate every `@prisma/engines` installation in the Bun store (or hoisted
 * `node_modules/@prisma/engines` fallback).
 */
export async function findPrismaEnginePackages(
  repositoryRoot: string = REPOSITORY_ROOT,
): Promise<string[]> {
  const discovered: string[] = [];
  const bunStoreDir = path.join(repositoryRoot, "node_modules", ".bun");

  try {
    const entries = await readdir(bunStoreDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("@prisma+engines@")) {
        continue;
      }
      const engineDir = path.join(
        bunStoreDir,
        entry.name,
        "node_modules",
        "@prisma",
        "engines",
      );
      if (await Bun.file(path.join(engineDir, "package.json")).exists()) {
        discovered.push(engineDir);
      }
    }
  } catch (error) {
    if (getErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }

  if (discovered.length === 0) {
    const hoistedDir = path.join(
      repositoryRoot,
      "node_modules",
      "@prisma",
      "engines",
    );
    if (await Bun.file(path.join(hoistedDir, "package.json")).exists()) {
      discovered.push(hoistedDir);
    }
  }

  return discovered.toSorted((left, right) => left.localeCompare(right));
}

async function ensureSingleEnginePackage(engineDir: string): Promise<void> {
  const requireFromEngine = createRequire(path.join(engineDir, "package.json"));
  const rawEngines: unknown = requireFromEngine("@prisma/engines");
  const rawFetchEngine: unknown = requireFromEngine("@prisma/fetch-engine");
  const enginesMod: PrismaEnginesModule =
    PrismaEnginesModuleSchema.parse(rawEngines);
  const fetchEngineMod: PrismaFetchEngineModule =
    PrismaFetchEngineModuleSchema.parse(rawFetchEngine);

  await enginesMod.ensureNeededBinariesExist({
    download: fetchEngineMod.download,
  });
}

export type EnsurePrismaEnginesOptions = {
  readonly repositoryRoot?: string;
  readonly lockOptions?: LockOptions;
  readonly ensurePackage?: (engineDir: string) => Promise<void>;
};

export async function ensurePrismaEngines(
  options: EnsurePrismaEnginesOptions = {},
): Promise<string[]> {
  const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT;
  const lockPath = path.join(repositoryRoot, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
  const ensurePackage = options.ensurePackage ?? ensureSingleEnginePackage;

  return withPrismaEngineLock(
    lockPath,
    async () => {
      const engineDirs = await findPrismaEnginePackages(repositoryRoot);
      for (const engineDir of engineDirs) {
        await ensurePackage(engineDir);
      }
      return engineDirs;
    },
    options.lockOptions,
  );
}

if (import.meta.main) {
  const ensured = await ensurePrismaEngines();
  console.log(
    `ensure-prisma-engines: verified ${String(ensured.length)} @prisma/engines package(s)`,
  );
}
