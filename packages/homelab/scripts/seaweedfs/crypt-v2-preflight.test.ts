import { describe, expect, test } from "vitest";
import { inspectKey } from "./crypt-v2-preflight.ts";
import { parseBackupPolicy } from "#scripts/seaweedfs-backup-policy.ts";

function parse(paths: string) {
  return parseBackupPolicy([
    "-filerPath=/buckets",
    `-filerExcludePaths=${paths}`,
  ]);
}

describe("SeaweedFS rclone crypt v2 preflight", () => {
  test("reads both whole-bucket and scoped exclusions and rejects unknown scope", () => {
    const old = parse("/buckets/ci-handoff");
    expect(old.excludes("ci-handoff")).toBe(true);
    expect(old.excludes("delivery-artifacts", "sites/site/file")).toBe(false);
    for (const path of [
      "/buckets/delivery-artifacts",
      "/buckets/delivery-artifacts/sites-other",
      "/buckets/another/sites",
      "/buckets/delivery-artifacts/sites/..",
    ]) {
      expect(() => parse(path)).toThrow("Unexpected filer backup exclusion");
    }
  });

  test("measures the complete persisted path including temporary upload names", () => {
    // Three 26-character encrypted directories and the encrypted staging
    // UUID leaf, which is larger than the final filename for short keys.
    expect(inspectKey("data", "a")).toEqual({
      fits: true,
      invalidShape: false,
      versionSuffix: false,
      maxStoredPath: 193,
      maxStoredSegment: 103,
    });
    expect(inspectKey("data", "x/".repeat(35) + "a").fits).toBe(false);
  });

  test("applies Backblaze's per-segment limit in UTF-8 bytes", () => {
    expect(inspectKey("data", "é".repeat(71)).fits).toBe(true);
    expect(inspectKey("data", "é".repeat(72)).fits).toBe(false);
    expect(inspectKey("data", "é".repeat(72), "base64").fits).toBe(true);
  });

  test("rejects path aliases, directory markers and reserved staging names", () => {
    for (const key of [
      "",
      "/file",
      "dir/",
      "dir//file",
      "a/../file",
      "a/./file",
      "a/.rclone_temp_x",
    ]) {
      expect(inspectKey("data", key).invalidShape).toBe(true);
    }
  });

  test("flags version timestamps retained by rclone standard name encryption", () => {
    expect(
      inspectKey("data", "file-v2026-12-28-120000-001.json").versionSuffix,
    ).toBe(true);
    expect(
      inspectKey("data", "file-v2026-12-28-120000-001/child").versionSuffix,
    ).toBe(false);
  });
});
