import { describe, expect, test } from "vitest";
import {
  assertDockerDiskSpace,
  checkDockerDiskSpace,
  selectDockerDiskTargets,
  TEN_GIB_BYTES,
} from "./docker-disk-preflight.ts";

const GIB = 1024n * 1024n * 1024n;

describe("selectDockerDiskTargets", () => {
  test("uses /mnt/c instead of virtual / when WSL2 is detected", () => {
    const targets = selectDockerDiskTargets({
      platform: "linux",
      isWsl2: true,
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      scratchPath: "/tmp/e2e",
    });
    expect(targets).toEqual([
      { label: "WSL2 Windows host drive", path: "/mnt/c" },
    ]);
  });

  test("checks both LOCALAPPDATA and scratch drive on win32 when distinct", () => {
    const targets = selectDockerDiskTargets({
      platform: "win32",
      isWsl2: false,
      env: { LOCALAPPDATA: String.raw`C:\Users\Jerred\AppData\Local` },
      scratchPath: String.raw`D:\temp\e2e-linux`,
    });
    expect(targets).toEqual([
      {
        label: "Docker Desktop data drive (LOCALAPPDATA)",
        path: String.raw`C:\Users\Jerred\AppData\Local`,
      },
      { label: "scratch drive", path: String.raw`D:\temp\e2e-linux` },
    ]);
  });
});

describe("checkDockerDiskSpace", () => {
  test("checks /mnt/c on WSL2 even when / would appear spacious", async () => {
    const probed: string[] = [];
    const result = await checkDockerDiskSpace({
      platform: "linux",
      env: {},
      procVersion: "Linux version 5.15.153.1-microsoft-standard-WSL2",
      scratchPath: "/tmp/scratch",
      statfs: async (target) => {
        probed.push(target);
        return target === "/mnt/c"
          ? { bsize: 4096n, bavail: (4n * GIB) / 4096n }
          : { bsize: 4096n, bavail: (500n * GIB) / 4096n };
      },
    });

    expect(probed).toEqual(["/mnt/c"]);
    expect(result.ok).toBe(false);
    expect(result.failures[0]?.path).toBe("/mnt/c");
    expect(result.message).toContain("docker system prune");
  });

  test("aborts below 10 GiB on win32 LOCALAPPDATA or scratch drive with remediation hint", async () => {
    await expect(
      assertDockerDiskSpace({
        platform: "win32",
        env: { LOCALAPPDATA: String.raw`C:\Users\Jerred\AppData\Local` },
        scratchPath: String.raw`D:\scratch`,
        statfs: async (target) =>
          target.startsWith("C:")
            ? { bsize: 4096n, bavail: (25n * GIB) / 4096n }
            : { bsize: 4096n, bavail: (6n * GIB) / 4096n },
      }),
    ).rejects.toThrow("6.0 GiB free (< 10.0 GiB required)");
  });

  test("passes at or above 10 GiB", async () => {
    const result = await assertDockerDiskSpace({
      platform: "darwin",
      env: {},
      scratchPath: "/tmp/e2e",
      statfs: async () => ({
        bsize: 4096n,
        bavail: TEN_GIB_BYTES / 4096n,
      }),
    });
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
  });
});
