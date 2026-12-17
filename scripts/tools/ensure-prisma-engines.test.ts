import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  acquirePrismaEngineLock,
  ensurePrismaEngines,
  findPrismaEnginePackages,
  PRISMA_ENGINE_LOCK_RELATIVE_PATH,
  withPrismaEngineLock,
} from "./ensure-prisma-engines.ts";

describe("withPrismaEngineLock", () => {
  test("creates and removes the atomic lockfile around work, even on failure", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "prisma-lock-basic-"));
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    try {
      await withPrismaEngineLock(lockPath, async () => {
        expect(await Bun.file(lockPath).exists()).toBe(true);
      });
      expect(await Bun.file(lockPath).exists()).toBe(false);

      await expect(
        withPrismaEngineLock(lockPath, () => Promise.reject(new Error("boom"))),
      ).rejects.toThrow("boom");
      expect(await Bun.file(lockPath).exists()).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("serializes concurrent callers without overlap", async () => {
    const tempDir = await mkdtemp(
      path.join(os.tmpdir(), "prisma-lock-serial-"),
    );
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    try {
      let active = 0;
      let peak = 0;
      const order: number[] = [];

      await Promise.all(
        [1, 2, 3, 4].map((id) =>
          withPrismaEngineLock(
            lockPath,
            async () => {
              active += 1;
              peak = Math.max(peak, active);
              order.push(id);
              await Bun.sleep(15);
              active -= 1;
            },
            { pollIntervalMs: 10 },
          ),
        ),
      );

      expect(peak).toBe(1);
      expect(active).toBe(0);
      expect(order).toHaveLength(4);
      expect(await Bun.file(lockPath).exists()).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("evicts a stale lockfile whose PID is dead", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "prisma-lock-stale-"));
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    try {
      await mkdir(path.dirname(lockPath), { recursive: true });
      await Bun.write(
        lockPath,
        JSON.stringify({ pid: 999_999, createdAt: Date.now() }),
      );
      const warnings: string[] = [];

      const release = await acquirePrismaEngineLock(lockPath, {
        isProcessAlive: (pid) => pid !== 999_999,
        warn: (message) => warnings.push(message),
      });
      try {
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("999999");
        const content = z
          .object({ pid: z.number() })
          .parse(JSON.parse(await Bun.file(lockPath).text()));
        expect(content.pid).toBe(process.pid);
      } finally {
        await release();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("recovers from an expired lockfile whose age exceeds staleAgeMs", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "prisma-lock-age-"));
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    try {
      await mkdir(path.dirname(lockPath), { recursive: true });
      await Bun.write(
        lockPath,
        JSON.stringify({ pid: process.pid, createdAt: 1000 }),
      );
      const warnings: string[] = [];

      const release = await acquirePrismaEngineLock(lockPath, {
        staleAgeMs: 5000,
        now: () => 20_000,
        isProcessAlive: () => true,
        warn: (message) => warnings.push(message),
      });
      try {
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("exceeded stale limit");
      } finally {
        await release();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("throws a clear timeout error when an active lock is not released", async () => {
    const tempDir = await mkdtemp(
      path.join(os.tmpdir(), "prisma-lock-timeout-"),
    );
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    try {
      await mkdir(path.dirname(lockPath), { recursive: true });
      await Bun.write(
        lockPath,
        JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
      );

      await expect(
        acquirePrismaEngineLock(lockPath, {
          waitTimeoutMs: 40,
          pollIntervalMs: 10,
          staleAgeMs: 60_000,
          isProcessAlive: () => true,
        }),
      ).rejects.toThrow(/Timed out after 40ms waiting for Prisma engine lock/u);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("ensurePrismaEngines", () => {
  test("discovers @prisma/engines in the Bun store and invokes ensure serially under the lock", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "prisma-ensure-"));
    try {
      const engineDir = path.join(
        tempDir,
        "node_modules",
        ".bun",
        "@prisma+engines@7.10.1",
        "node_modules",
        "@prisma",
        "engines",
      );
      await mkdir(engineDir, { recursive: true });
      await Bun.write(
        path.join(engineDir, "package.json"),
        JSON.stringify({ name: "@prisma/engines", version: "7.10.1" }),
      );

      expect(await findPrismaEnginePackages(tempDir)).toEqual([engineDir]);

      const ensured: string[] = [];
      let lockObserved = false;
      const result = await ensurePrismaEngines({
        repositoryRoot: tempDir,
        ensurePackage: async (dir) => {
          lockObserved = await Bun.file(
            path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH),
          ).exists();
          ensured.push(dir);
        },
      });

      expect(lockObserved).toBe(true);
      expect(result).toEqual([engineDir]);
      expect(ensured).toEqual([engineDir]);
      expect(
        await Bun.file(
          path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH),
        ).exists(),
      ).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
