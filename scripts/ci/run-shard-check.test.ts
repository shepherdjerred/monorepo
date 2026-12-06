import { describe, expect, test } from "vitest";
import {
  changedFilesForShard,
  parseCheckName,
  runShardCheck,
} from "./run-shard-check.ts";

type RanCommand = string[];

function recordingRunner(ran: RanCommand[]) {
  return async (cmd: string[]) => {
    ran.push(cmd);
    return { stdout: "", stderr: "", exitCode: 0 };
  };
}

describe("parseCheckName", () => {
  test("accepts the sharded checks", () => {
    expect(parseCheckName("line-endings")).toBe("line-endings");
    expect(parseCheckName("large-files")).toBe("large-files");
  });

  test("rejects unknown checks with the valid list", () => {
    expect(() => parseCheckName("gitleaks")).toThrow(/line-endings/);
  });
});

describe("runShardCheck", () => {
  test("git-index checks receive the shard pathspecs verbatim", async () => {
    const ran: RanCommand[] = [];
    await runShardCheck("line-endings", "packages", {
      runner: recordingRunner(ran),
    });
    expect(ran).toEqual([
      [
        "bun",
        "--no-install",
        "scripts/checks/check-line-endings.ts",
        "packages",
        ":(exclude)packages/scout-for-lol",
        ":(exclude)packages/homelab",
      ],
    ]);
  });

  test("large-files targets its own script", async () => {
    const ran: RanCommand[] = [];
    await runShardCheck("large-files", "homelab", {
      runner: recordingRunner(ran),
    });
    expect(ran).toEqual([
      [
        "bun",
        "--no-install",
        "scripts/checks/check-large-files.ts",
        "packages/homelab",
      ],
    ]);
  });

  test("git-index checks receive only changed files when a base is available", async () => {
    const ran: RanCommand[] = [];
    await runShardCheck("line-endings", "packages", {
      runner: recordingRunner(ran),
      changedFileResolver: async () => [
        "packages/alert-dashboard/src/index.ts",
      ],
    });
    expect(ran).toEqual([
      [
        "bun",
        "--no-install",
        "scripts/checks/check-line-endings.ts",
        "packages/alert-dashboard/src/index.ts",
      ],
    ]);
  });

  test("a shard with no changed files performs no work", async () => {
    const ran: RanCommand[] = [];
    await runShardCheck("large-files", "homelab", {
      runner: recordingRunner(ran),
      changedFileResolver: async () => [],
    });
    expect(ran).toEqual([]);
  });
});

describe("changedFilesForShard", () => {
  test("an unusable base selects the whole shard", () => {
    expect(changedFilesForShard("line-endings", "root", {})).toBeNull();
    expect(
      changedFilesForShard("line-endings", "root", {
        CI_CHANGED_BASE: "0".repeat(40),
      }),
    ).toBeNull();
  });

  test("HEAD as the base changes nothing in any shard", () => {
    for (const shard of ["scout", "homelab", "packages", "root"] as const) {
      expect(
        changedFilesForShard("line-endings", shard, {
          CI_CHANGED_BASE: "HEAD",
        }),
      ).toEqual([]);
    }
  });
});
