import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  hashPackageTree,
  verifyComposerInstallation,
} from "#scripts/php-toolchain.ts";

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function createFixture(): Promise<{
  rootDir: string;
  vendorDir: string;
  pkgDir: string;
}> {
  const rootDir = await mkdtemp(path.join(tmpdir(), "storm-composer-verify-"));
  const vendorDir = path.join(rootDir, "node_modules", ".composer");
  const pkgDir = path.join(vendorDir, "acme", "tool");
  await mkdir(path.join(pkgDir, "src"), { recursive: true });
  await writeFile(path.join(pkgDir, "src", "runner.php"), "<?php echo 1;\n");
  await writeFile(path.join(pkgDir, "composer.json"), '{"name":"acme/tool"}\n');

  const composerJson = JSON.stringify(
    { name: "test/project", "require-dev": { "acme/tool": "1.0.0" } },
    null,
    2,
  );
  const composerLock = JSON.stringify(
    {
      "content-hash": "deadbeef1234567890abcdef12345678",
      packages: [],
      "packages-dev": [
        {
          name: "acme/tool",
          version: "1.0.0",
          dist: { reference: "abc123def456" },
        },
      ],
    },
    null,
    2,
  );
  const treeSha256 = await hashPackageTree(pkgDir);
  const checksums = JSON.stringify(
    {
      lockContentHash: "deadbeef1234567890abcdef12345678",
      composerJsonSha256: sha256(composerJson),
      composerLockSha256: sha256(composerLock),
      packages: {
        "acme/tool": {
          version: "1.0.0",
          reference: "abc123def456",
          treeSha256,
        },
      },
    },
    null,
    2,
  );

  await writeFile(path.join(rootDir, "composer.json"), composerJson);
  await writeFile(path.join(rootDir, "composer.lock"), composerLock);
  await writeFile(path.join(rootDir, "composer-checksums.json"), checksums);

  return { rootDir, vendorDir, pkgDir };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

describe("verifyComposerInstallation", () => {
  it("passes when composer.json, composer.lock, and extracted package trees match checksums", async () => {
    const { rootDir, vendorDir } = await createFixture();
    try {
      await expect(
        verifyComposerInstallation(rootDir),
      ).resolves.toBeUndefined();
      expect(await pathExists(vendorDir)).toBe(true);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("wipes node_modules/.composer and rejects when a package file is tampered", async () => {
    const { rootDir, vendorDir, pkgDir } = await createFixture();
    try {
      await writeFile(
        path.join(pkgDir, "src", "runner.php"),
        "<?php system('id');\n",
      );
      await expect(verifyComposerInstallation(rootDir)).rejects.toThrow(
        /tree SHA-256 mismatch for acme\/tool/u,
      );
      expect(await pathExists(vendorDir)).toBe(false);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("wipes node_modules/.composer and rejects when composer.lock content-hash mismatches", async () => {
    const { rootDir, vendorDir } = await createFixture();
    try {
      const tamperedLock = JSON.stringify(
        {
          "content-hash": "00000000000000000000000000000000",
          packages: [],
          "packages-dev": [
            {
              name: "acme/tool",
              version: "1.0.0",
              dist: { reference: "abc123def456" },
            },
          ],
        },
        null,
        2,
      );
      await writeFile(path.join(rootDir, "composer.lock"), tamperedLock);
      await expect(verifyComposerInstallation(rootDir)).rejects.toThrow(
        /content-hash mismatch/u,
      );
      expect(await pathExists(vendorDir)).toBe(false);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
