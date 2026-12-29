import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  ensurePrismaEngines,
  findPrismaEnginePackages,
  PRISMA_ENGINE_LOCK_RELATIVE_PATH,
  REPOSITORY_ROOT,
  withPrismaEngineLock,
} from "./ensure-prisma-engines.ts";

describe("withPrismaEngineLock", () => {
  test("releases the transaction after successful and failed work", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "prisma-lock-basic-"));
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    try {
      await withPrismaEngineLock(lockPath, async () => {
        expect(await Bun.file(lockPath).exists()).toBe(true);
      });

      await expect(
        withPrismaEngineLock(lockPath, () => Promise.reject(new Error("boom"))),
      ).rejects.toThrow("boom");
      await expect(
        withPrismaEngineLock(lockPath, async () => "released", {
          waitTimeoutMs: 40,
        }),
      ).resolves.toBe("released");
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
              // Prove another connection cannot enter while this one owns the lock.
              await expect(
                withPrismaEngineLock(lockPath, async () => "unexpected", {
                  waitTimeoutMs: 0,
                }),
              ).rejects.toThrow(
                /Timed out after 0ms waiting for Prisma engine lock/u,
              );
              active -= 1;
            },
            { pollIntervalMs: 10 },
          ),
        ),
      );

      expect(peak).toBe(1);
      expect(active).toBe(0);
      expect(order).toHaveLength(4);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("an active process keeps the lock until it exits", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "prisma-lock-exit-"));
    const lockPath = path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH);
    const script = `
      const { withPrismaEngineLock } = await import(process.argv[1]);
      await withPrismaEngineLock(process.argv[2], async () => {
        console.log("locked");
        await Bun.stdin.text();
      });
    `;
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        script,
        new URL("ensure-prisma-engines.ts", import.meta.url).href,
        lockPath,
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true },
    );
    try {
      const reader = child.stdout.getReader();
      const ready = await reader.read();
      reader.releaseLock();
      expect(new TextDecoder().decode(ready.value).trim()).toBe("locked");

      const options = { waitTimeoutMs: 40, pollIntervalMs: 10 };
      await expect(
        withPrismaEngineLock(lockPath, async () => "unexpected", options),
      ).rejects.toThrow(/Timed out after 40ms waiting for Prisma engine lock/u);

      child.kill("SIGKILL");
      await child.exited;
      await expect(
        withPrismaEngineLock(lockPath, async () => "reacquired", options),
      ).resolves.toBe("reacquired");
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("ensurePrismaEngines", () => {
  test("uses the repository root for the shared install and lock", () => {
    expect(path.join(REPOSITORY_ROOT, "packages", "script-kit", "src")).toBe(
      import.meta.dir,
    );
  });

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
      await expect(
        withPrismaEngineLock(
          path.join(tempDir, PRISMA_ENGINE_LOCK_RELATIVE_PATH),
          async () => "released",
          { waitTimeoutMs: 40 },
        ),
      ).resolves.toBe("released");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
