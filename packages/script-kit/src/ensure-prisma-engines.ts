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

import { Database, SQLiteError } from "bun:sqlite";
import { mkdir, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { z } from "zod";

export const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
export const PRISMA_ENGINE_LOCK_RELATIVE_PATH = path.join(
  "node_modules",
  ".prisma-engine-lock.sqlite",
);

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

type LockOptions = {
  readonly waitTimeoutMs?: number;
  readonly pollIntervalMs?: number;
};

async function beginPrismaEngineTransaction(
  db: Database,
  lockPath: string,
  options: LockOptions,
): Promise<void> {
  const waitTimeoutMs = options.waitTimeoutMs ?? 120_000;
  const pollIntervalMs = options.pollIntervalMs ?? 100;
  const deadline = performance.now() + waitTimeoutMs;

  for (;;) {
    try {
      db.run("BEGIN EXCLUSIVE");
      return;
    } catch (error) {
      if (!(error instanceof SQLiteError) || error.code !== "SQLITE_BUSY") {
        throw error;
      }
      const remainingMs = deadline - performance.now();
      if (remainingMs <= 0) {
        throw new Error(
          `Timed out after ${String(waitTimeoutMs)}ms waiting for Prisma engine lock at ${lockPath}`,
          { cause: error },
        );
      }
      await Bun.sleep(Math.min(pollIntervalMs, remainingMs));
    }
  }
}

/**
 * Hold an exclusive SQLite transaction without writing data. SQLite releases
 * the OS lock when the connection closes or the owner process exits. Keep the
 * database path stable so every contender acquires the same file's lock.
 */
export async function withPrismaEngineLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  await mkdir(path.dirname(lockPath), { recursive: true });
  const db = new Database(lockPath);
  try {
    await beginPrismaEngineTransaction(db, lockPath, options);
    return await fn();
  } finally {
    db.close();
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
  await Bun.write(
    Bun.stdout,
    `ensure-prisma-engines: verified ${String(ensured.length)} @prisma/engines package(s)\n`,
  );
}
