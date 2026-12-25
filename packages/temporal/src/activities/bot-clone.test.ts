import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  ClassifiedCommandError,
  type CommandFailureReason,
} from "./command-failure.ts";
import { runCommand } from "./data-dragon/data-dragon-shell.ts";
import { createScratchWorkspace } from "./remediation/codex-pr-remediation-git.ts";
import {
  cleanupOrphanedBotCloneTempDirs,
  cloneMonorepoForAutomation,
  installScoutWorkspace,
  withInstallRetry,
  withTemporaryMonorepoClone,
  type BotCloneCommandRunner,
} from "./bot-clone.ts";

const REPO_DIR = "/tmp/scout-refresh-test/monorepo";
const CACHE_DIR = `${REPO_DIR}/../bun-install-cache`;

type RecordedCommand = {
  command: string[];
  options: Parameters<BotCloneCommandRunner>[1];
};

describe("installScoutWorkspace", () => {
  test("owns install, backend generation, and Scout's llm-models producer", async () => {
    const calls: RecordedCommand[] = [];
    const commandRunner: BotCloneCommandRunner = (command, options) => {
      calls.push({ command, options });
      return Promise.resolve("");
    };

    await installScoutWorkspace(REPO_DIR, commandRunner);

    expect(calls).toEqual([
      {
        command: ["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
        options: {
          cwd: REPO_DIR,
          env: { BUN_INSTALL_CACHE_DIR: CACHE_DIR },
        },
      },
      {
        command: ["bun", "run", "db:generate"],
        options: {
          cwd: `${REPO_DIR}/packages/scout-for-lol/packages/backend`,
          env: { BUN_INSTALL_CACHE_DIR: CACHE_DIR },
        },
      },
      {
        command: ["bun", "run", "build"],
        options: {
          cwd: `${REPO_DIR}/packages/llm-models`,
          env: { BUN_INSTALL_CACHE_DIR: CACHE_DIR },
        },
      },
    ]);
  });
});

describe("withInstallRetry", () => {
  test("retries a transient failure and eventually succeeds", async () => {
    let calls = 0;
    await withInstallRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new Error("ECONNRESET");
        }
        await Promise.resolve();
      },
      3,
      0,
    );

    expect(calls).toBe(3);
  });

  test("throws immediately on a non-transient failure without retrying", async () => {
    let calls = 0;
    await expect(
      withInstallRetry(
        async () => {
          calls += 1;
          await Promise.resolve();
          throw new Error("lockfile is out of date");
        },
        3,
        0,
      ),
    ).rejects.toThrow("lockfile is out of date");

    expect(calls).toBe(1);
  });

  test("throws after exhausting all attempts on a persistent transient failure", async () => {
    let calls = 0;
    await expect(
      withInstallRetry(
        async () => {
          calls += 1;
          await Promise.resolve();
          throw new Error("ETIMEDOUT");
        },
        3,
        0,
      ),
    ).rejects.toThrow("ETIMEDOUT");

    expect(calls).toBe(3);
  });
});

describe("withInstallRetry with classified failures", () => {
  test.each<[CommandFailureReason, number]>([
    ["network", 3],
    ["disk-full", 1],
    ["frozen-lockfile", 1],
    ["authentication", 1],
    ["killed", 1],
    ["unknown", 1],
  ])("%s runs the install %i time(s)", async (reason, expected) => {
    const failure = new ClassifiedCommandError("bun install", 1, reason);
    let calls = 0;
    await expect(
      withInstallRetry(
        () => {
          calls += 1;
          return Promise.reject(failure);
        },
        3,
        0,
      ),
    ).rejects.toBe(failure);
    expect(calls).toBe(expected);
  });
});

describe("Scout activity setup ownership", () => {
  for (const filename of [
    "scout/scout-queue-windows.ts",
    "scout/scout-showcase-refresh.ts",
  ]) {
    test(`${filename} delegates its only install to installScoutWorkspace`, async () => {
      const source = await Bun.file(`${import.meta.dir}/${filename}`).text();
      const rootInstallReferences =
        source.match(/\brootInstallWithoutHooks\b/g) ?? [];
      const scoutInstallCalls =
        source.match(/\binstallScoutWorkspace\(repoDir\)/g) ?? [];

      expect(rootInstallReferences).toHaveLength(0);
      expect(scoutInstallCalls).toHaveLength(1);
    });
  }
});

async function exists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

const TEST_GIT_ENV = {
  GIT_AUTHOR_NAME: "Test User",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test User",
  GIT_COMMITTER_EMAIL: "test@example.com",
} as const;

async function runGit(args: readonly string[], cwd: string): Promise<string> {
  return await runCommand(["git", ...args], { cwd, env: TEST_GIT_ENV });
}

describe("cloneMonorepoForAutomation and withTemporaryMonorepoClone", () => {
  test("clones shallow blobless sparse checkout excluding sandbox/", async () => {
    const calls: RecordedCommand[] = [];
    const commandRunner: BotCloneCommandRunner = (command, options) => {
      calls.push({ command, options });
      return Promise.resolve("");
    };

    await cloneMonorepoForAutomation({
      repoUrl: "https://github.com/shepherdjerred/monorepo.git",
      repoDir: REPO_DIR,
      branch: "main",
      commandRunner,
    });

    expect(calls).toEqual([
      {
        command: [
          "git",
          "clone",
          "--depth",
          "1",
          "--filter=blob:none",
          "--single-branch",
          "--no-checkout",
          "--branch",
          "main",
          "--",
          "https://github.com/shepherdjerred/monorepo.git",
          REPO_DIR,
        ],
        options: { cwd: "/tmp/scout-refresh-test" },
      },
      {
        command: [
          "git",
          "sparse-checkout",
          "set",
          "--no-cone",
          "/*",
          "!/sandbox/",
        ],
        options: { cwd: REPO_DIR },
      },
      {
        command: ["git", "checkout"],
        options: { cwd: REPO_DIR },
      },
    ]);
  });

  test("excludes sandbox/ from real checkout and removes tempDir on success and error", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bot-clone-sparse-test-"));
    try {
      const bareDir = path.join(root, "remote.git");
      const seedDir = path.join(root, "seed");
      const cloneRoot = path.join(root, "clones");
      await mkdir(cloneRoot, { recursive: true });

      await runGit(["init", "--bare", "--initial-branch=main", bareDir], root);
      await runGit(["config", "uploadpack.allowFilter", "true"], bareDir);
      await runGit(["init", "--initial-branch=main", seedDir], root);
      await mkdir(path.join(seedDir, "sandbox"), { recursive: true });
      await mkdir(path.join(seedDir, "packages/app"), { recursive: true });
      await writeFile(
        path.join(seedDir, "sandbox/notebook.ipynb"),
        "large notebook\n",
      );
      await writeFile(
        path.join(seedDir, "packages/app/index.ts"),
        "export const ok = true;\n",
      );
      await writeFile(path.join(seedDir, "package.json"), '{"name":"test"}\n');
      await runGit(["add", "."], seedDir);
      await runGit(["commit", "-m", "initial"], seedDir);
      await runGit(["remote", "add", "origin", bareDir], seedDir);
      await runGit(["push", "-u", "origin", "main"], seedDir);

      let capturedTempDir = "";
      const result = await withTemporaryMonorepoClone(
        {
          prefix: "dpp-data-refresh-",
          rootDir: cloneRoot,
          repoUrl: `file://${bareDir}`,
          branch: "main",
        },
        async ({ tempDir, repoDir }) => {
          capturedTempDir = tempDir;
          expect(await exists(path.join(repoDir, "package.json"))).toBe(true);
          expect(
            await exists(path.join(repoDir, "packages/app/index.ts")),
          ).toBe(true);
          expect(await exists(path.join(repoDir, "sandbox"))).toBe(false);
          expect(await runGit(["status", "--porcelain"], repoDir)).toBe("");
          return "done";
        },
      );

      expect(result).toBe("done");
      expect(capturedTempDir).not.toBe("");
      expect(await exists(capturedTempDir)).toBe(false);

      let failedTempDir = "";
      await expect(
        withTemporaryMonorepoClone(
          {
            prefix: "renovate-ranking-",
            rootDir: cloneRoot,
            repoDirName: "repo",
            repoUrl: `file://${bareDir}`,
            branch: "main",
          },
          async ({ tempDir }) => {
            failedTempDir = tempDir;
            await Promise.resolve();
            throw new Error("simulated activity failure");
          },
        ),
      ).rejects.toThrow("simulated activity failure");

      expect(failedTempDir).not.toBe("");
      expect(await exists(failedTempDir)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("cleanupOrphanedBotCloneTempDirs", () => {
  test("removes what a killed remediation job leaves", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bot-clone-orphan-test-"));
    const scratch = await createScratchWorkspace("season-refresh");
    try {
      // Only the name comes from the real workspace. The sweep gets its own root.
      const orphan = path.join(root, path.basename(scratch.tempDir));
      await mkdir(path.join(orphan, "monorepo"), { recursive: true });
      expect(await cleanupOrphanedBotCloneTempDirs(root)).toEqual([
        path.basename(orphan),
      ]);
      expect(await exists(orphan)).toBe(false);
    } finally {
      await scratch.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("removes known bot-clone prefix directories while keeping unrelated entries", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bot-clone-orphan-test-"));
    try {
      const orphanA = path.join(root, "dpp-data-refresh-deadbeef");
      const orphanB = path.join(root, "scout-queue-windows-1234");
      const unrelatedDir = path.join(root, "keep-me-dir");
      const unrelatedFile = path.join(root, "dpp-data-refresh-file.txt");
      await mkdir(orphanA, { recursive: true });
      await mkdir(orphanB, { recursive: true });
      await mkdir(unrelatedDir, { recursive: true });
      await writeFile(path.join(orphanA, "stale.txt"), "stale");
      await writeFile(unrelatedFile, "not a dir");

      const removed = await cleanupOrphanedBotCloneTempDirs(root);
      expect(removed.toSorted()).toEqual([
        "dpp-data-refresh-deadbeef",
        "scout-queue-windows-1234",
      ]);
      expect(await exists(orphanA)).toBe(false);
      expect(await exists(orphanB)).toBe(false);
      expect(await exists(unrelatedDir)).toBe(true);
      expect(await exists(unrelatedFile)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
