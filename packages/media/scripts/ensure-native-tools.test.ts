import { chmod, mkdtemp, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { verifyImageNativeToolsInputs } from "./ensure-native-tools.ts";
import {
  acquireKernelLock,
  acquirePidFileLock,
  dotnetRuntimeIdentifier,
  resolveLinkedToolPaths,
  resolveRegexOracleBinary,
  resolveVenvPaths,
} from "./native-tools-support.ts";
import {
  assertRegexOracleOutput,
  verifyRegexOracle,
} from "./regex-oracle/self-check.ts";

const LockPayloadSchema = z.object({
  pid: z.number().int().positive(),
  createdAt: z.string(),
});

const evidencePaths = [
  "packages/media/scripts/regex-oracle/RegexOracle.csproj",
  "packages/media/scripts/regex-oracle/Program.cs",
  "packages/media/scripts/regex-oracle/ProtocolValidator.cs",
  "packages/media/src/automation/resolved-evidence/regex-protocol.schema.json",
  "packages/media/scripts/subtitle-build-requirements.txt",
  "packages/media/scripts/subtitle-requirements.txt",
];

function regexOutput(
  overrides: Record<string, unknown> = {},
  results: readonly string[] = ["match", "no_match", "unknown"],
) {
  return JSON.stringify({
    protocolVersion: 1,
    engine: "dotnet-ignorecase",
    runtimeVersion: "11.0.1",
    culture: "en-US",
    observations: [
      { pattern: "(?<=Movie[ .])2160p", value: "Movie.2160P.WEB" },
      { pattern: "(?<!HD)TV", value: "HDTV" },
      { pattern: "(", value: "invalid" },
    ].map((item, index) => ({ ...item, result: results[index] })),
    ...overrides,
  });
}

describe("packaged RegexOracle self-check", () => {
  test("accepts the canonical response for any .NET patch version", () => {
    expect(() => {
      assertRegexOracleOutput(regexOutput());
      assertRegexOracleOutput(regexOutput({ runtimeVersion: "10.0.99" }));
    }).not.toThrow();
  });

  test.each([
    ["engine", regexOutput({ engine: "javascript" })],
    ["culture", regexOutput({ culture: "" })],
    ["protocol version", regexOutput({ protocolVersion: 2 })],
    ["runtime version", regexOutput({ runtimeVersion: "" })],
    ["missing observation", regexOutput({ observations: [] })],
    ["first result", regexOutput({}, ["unknown", "no_match", "unknown"])],
    ["second result", regexOutput({}, ["match", "match", "unknown"])],
    ["third result", regexOutput({}, ["match", "no_match", "no_match"])],
  ])("rejects a wrong %s and prints the output", (_name, stdout) => {
    expect(() => {
      assertRegexOracleOutput(stdout);
    }).toThrow(`RegexOracle protocol mismatch: ${stdout}`);
  });

  test("prints output that is not JSON", () => {
    expect(() => {
      assertRegexOracleOutput("Segmentation fault");
    }).toThrow("RegexOracle output is not JSON: Segmentation fault");
  });

  // The fake helper is a shell script, which Windows cannot spawn directly.
  describe.runIf(process.platform !== "win32")("helper process", () => {
    let tempDir: string;
    let helper: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(path.join(tmpdir(), "media-regex-helper-"));
      helper = path.join(tempDir, "RegexOracle");
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
    });

    async function writeHelper(body: string): Promise<void> {
      await Bun.write(helper, `#!/bin/sh\ncat >/dev/null\n${body}\n`);
      await chmod(helper, 0o755);
    }

    test("is called with only --self-check", async () => {
      await writeHelper(
        `printf '%s\\n' "$@" >"$0.args"\ncat <<'EOF'\n${regexOutput()}\nEOF`,
      );
      verifyRegexOracle(helper);
      expect(await readFile(`${helper}.args`, "utf8")).toBe("--self-check\n");
    });

    test("fails on a non-zero exit even when the output is correct", async () => {
      await writeHelper(
        `cat <<'EOF'\n${regexOutput()}\nEOF\necho 'match timed out' >&2\nexit 7`,
      );
      expect(() => {
        verifyRegexOracle(helper);
      }).toThrow("RegexOracle self-check failed (7): match timed out");
    });
  });
});

describe("image evidence for Media native test tools", () => {
  let tempDir: string;
  let checkoutRoot: string;
  let imageRoot: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "media-native-evidence-"));
    checkoutRoot = path.join(tempDir, "checkout");
    imageRoot = path.join(tempDir, "image");
    await Promise.all(
      [checkoutRoot, imageRoot].flatMap((root) => [
        Bun.write(
          path.join(root, ".mise.toml"),
          '[tools]\ndotnet = "10.0.404"\n',
        ),
        ...evidencePaths.map((file) =>
          Bun.write(path.join(root, file), `${file}\n`),
        ),
      ]),
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("accepts identical fixture inputs and an unchanged .NET pin", async () => {
    await Bun.write(
      path.join(checkoutRoot, ".mise.toml"),
      '[tools]\ndotnet = "10.0.404"\njava = "25"\n',
    );
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).resolves.toBeUndefined();
  });

  test.each(evidencePaths)("rejects a byte change in %s", async (file) => {
    await Bun.write(path.join(checkoutRoot, file), `${file}\r\n`);
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).rejects.toThrow(`Media native tool image input differs: ${file}`);
  });

  test("rejects a different .NET pin with identical fixture inputs", async () => {
    await Bun.write(
      path.join(checkoutRoot, ".mise.toml"),
      '[tools]\ndotnet = "10.0.405"\n',
    );
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).rejects.toThrow("Media native tool image .NET pin differs: .mise.toml");
  });

  test("requires immutable image evidence", async () => {
    const file = "packages/media/scripts/subtitle-requirements.txt";
    await rm(path.join(imageRoot, file));
    await expect(
      verifyImageNativeToolsInputs(checkoutRoot, imageRoot),
    ).rejects.toThrow(file);
  });
});

describe("PID-file lock (Windows)", () => {
  let lockDir: string;

  beforeEach(async () => {
    lockDir = await mkdtemp(path.join(tmpdir(), "media-native-lock-"));
  });

  afterEach(async () => {
    await rm(lockDir, { recursive: true, force: true });
  });

  test("acquires lock with pid/createdAt metadata and removes lockfile on release", async () => {
    const lockFile = path.join(lockDir, ".lock");
    const release = await acquirePidFileLock(lockFile);
    const payload = LockPayloadSchema.parse(
      JSON.parse(await readFile(lockFile, "utf8")),
    );
    expect(payload.pid).toBe(process.pid);
    expect(Number.isNaN(Date.parse(payload.createdAt))).toBe(false);

    await release();
    expect(await Bun.file(lockFile).exists()).toBe(false);
  });

  test("waits during contention and acquires once the holder releases", async () => {
    const lockFile = path.join(lockDir, ".lock");
    const releaseFirst = await acquirePidFileLock(lockFile);

    let acquiredSecond = false;
    const waitSecond = async () => {
      const release = await acquirePidFileLock(lockFile, {
        timeoutMs: 2000,
        pollIntervalMs: 10,
        isProcessAlive: () => true,
      });
      acquiredSecond = true;
      return release;
    };
    const secondPromise = waitSecond();

    await Bun.sleep(40);
    expect(acquiredSecond).toBe(false);

    await releaseFirst();
    const releaseSecond = await secondPromise;
    expect(acquiredSecond).toBe(true);
    await releaseSecond();
  });

  test("times out when held by an active process", async () => {
    const lockFile = path.join(lockDir, ".lock");
    const release = await acquirePidFileLock(lockFile);
    try {
      await expect(
        acquirePidFileLock(lockFile, {
          timeoutMs: 40,
          pollIntervalMs: 10,
          isProcessAlive: () => true,
        }),
      ).rejects.toThrow(`Timed out waiting for native tools lock ${lockFile}`);
    } finally {
      await release();
    }
  });

  test.each([
    // A non-existent PID, so real process.kill(pid, 0) fails with ESRCH.
    [
      "whose holder PID is dead (ESRCH)",
      JSON.stringify({ pid: 2_000_000_001, createdAt: "2020-01-01T00:00:00Z" }),
    ],
    // The pre-#6328 kernel lock left this on the shared CI cache volume.
    ["left empty by the pre-#6328 kernel lock", ""],
  ])("evicts a stale lockfile %s", async (_, content) => {
    const lockFile = path.join(lockDir, ".lock");
    await Bun.write(lockFile, content);
    const legacyMtime = new Date("2026-11-22T10:17:48Z");
    await utimes(lockFile, legacyMtime, legacyMtime);

    const release = await acquirePidFileLock(lockFile, {
      timeoutMs: 1000,
      pollIntervalMs: 10,
    });
    try {
      const payload = LockPayloadSchema.parse(
        JSON.parse(await readFile(lockFile, "utf8")),
      );
      expect(payload.pid).toBe(process.pid);
    } finally {
      await release();
    }
  });

  test("does not evict a just-created lock whose payload is not written yet", async () => {
    const lockFile = path.join(lockDir, ".lock");
    await Bun.write(lockFile, "");
    await expect(
      acquirePidFileLock(lockFile, { timeoutMs: 60, pollIntervalMs: 10 }),
    ).rejects.toThrow(`Timed out waiting for native tools lock ${lockFile}`);
    expect(await readFile(lockFile, "utf8")).toBe("");
  });
});

async function settlesWithin(
  promise: Promise<unknown>,
  ms: number,
): Promise<boolean> {
  const settled = async () => {
    await promise;
    return true;
  };
  const timedOut = async () => {
    await Bun.sleep(ms);
    return false;
  };
  return Promise.race([settled(), timedOut()]);
}

describe.skipIf(process.platform === "win32")("kernel lock (POSIX)", () => {
  let lockDir: string;

  beforeEach(async () => {
    lockDir = await mkdtemp(path.join(tmpdir(), "media-native-flock-"));
  });

  afterEach(async () => {
    await rm(lockDir, { recursive: true, force: true });
  });

  test("acquires over an empty lock file left on a shared cache volume", async () => {
    const lockFile = path.join(lockDir, ".lock");
    await Bun.write(lockFile, "");
    const legacyMtime = new Date("2026-11-22T10:17:48Z");
    await utimes(lockFile, legacyMtime, legacyMtime);

    const release = await acquireKernelLock(lockFile);
    expect(await Bun.file(lockFile).exists()).toBe(true);
    await expect(release()).resolves.toBeUndefined();
  });

  test("a second acquirer waits until the holder releases", async () => {
    const lockFile = path.join(lockDir, ".lock");
    const releaseFirst = await acquireKernelLock(lockFile);
    const second = acquireKernelLock(lockFile);
    expect(await settlesWithin(second, 200)).toBe(false);

    await releaseFirst();
    const releaseSecond = await second;
    await releaseSecond();
  });

  test("the lock frees when its holder process is killed", async () => {
    const lockFile = path.join(lockDir, ".lock");
    const holder = Bun.spawn(
      [
        "python3",
        "-c",
        "import fcntl, os, sys; fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR); fcntl.flock(fd, fcntl.LOCK_EX); print('locked', flush=True); sys.stdin.read()",
        lockFile,
      ],
      { stdin: "pipe", stdout: "pipe", windowsHide: true },
    );
    const reader = holder.stdout.getReader();
    const { value } = await reader.read();
    reader.releaseLock();
    expect(new TextDecoder().decode(value)).toContain("locked");

    const waiter = acquireKernelLock(lockFile);
    expect(await settlesWithin(waiter, 200)).toBe(false);

    holder.kill("SIGKILL");
    await holder.exited;
    const release = await waiter;
    await release();
  });
});

describe("cross-platform native tool path resolution", () => {
  test("maps Windows, macOS, and Linux architectures to .NET RIDs", () => {
    expect(dotnetRuntimeIdentifier("win32", "x64")).toBe("win-x64");
    expect(dotnetRuntimeIdentifier("win32", "arm64")).toBe("win-arm64");
    expect(dotnetRuntimeIdentifier("darwin", "arm64")).toBe("osx-arm64");
    expect(dotnetRuntimeIdentifier("darwin", "x64")).toBe("osx-x64");
    expect(dotnetRuntimeIdentifier("linux", "arm64")).toBe("linux-arm64");
    expect(dotnetRuntimeIdentifier("linux", "x64")).toBe("linux-x64");
    expect(() => dotnetRuntimeIdentifier("win32", "ia32")).toThrow(
      "Unsupported platform/arch for Media native tools: win32/ia32",
    );
  });

  test("resolves Windows .exe/.cmd paths and POSIX bin paths", () => {
    const winPublish = String.raw`C:\cache\publish`;
    expect(resolveRegexOracleBinary(winPublish, "win32")).toBe(
      path.join(winPublish, "RegexOracle.exe"),
    );
    expect(resolveRegexOracleBinary("/cache/publish", "linux")).toBe(
      path.join("/cache/publish", "RegexOracle"),
    );

    const winVenv = String.raw`C:\cache\venv`;
    expect(resolveVenvPaths(winVenv, "win32")).toEqual({
      venvPython: path.join(winVenv, "Scripts", "python.exe"),
      ffsubsyncBin: path.join(winVenv, "Scripts", "ffsubsync.exe"),
    });
    expect(resolveVenvPaths("/cache/venv", "linux")).toEqual({
      venvPython: path.join("/cache/venv", "bin", "python"),
      ffsubsyncBin: path.join("/cache/venv", "bin", "ffsubsync"),
    });

    const winBin = String.raw`C:\repo\bin`;
    expect(resolveLinkedToolPaths(winBin, "win32")).toEqual({
      regexOracle: path.join(winBin, "RegexOracle.cmd"),
      ffsubsync: path.join(winBin, "ffsubsync.cmd"),
      mediaSubtitleAnalysis: path.join(winBin, "media-subtitle-analysis.cmd"),
    });
    expect(resolveLinkedToolPaths("/repo/bin", "linux")).toEqual({
      regexOracle: path.join("/repo/bin", "RegexOracle"),
      ffsubsync: path.join("/repo/bin", "ffsubsync"),
      mediaSubtitleAnalysis: path.join("/repo/bin", "media-subtitle-analysis"),
    });
  });
});
