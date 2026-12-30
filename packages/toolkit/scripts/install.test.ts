import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { useTempDirectories } from "#test/support/temp-directories.ts";
import {
  TOOLKIT_BUILD_INPUT_PATHS,
  buildDefineFlags,
  computeInputTreeDigest,
  isToolkitBuildInputFile,
  resolveToolkitBuildStamp,
} from "#lib/version/build-stamp.ts";
import { buildSteps } from "./install-build.ts";
import {
  codesignArgv,
  developerIdIdentity,
  installBinary,
  installPaths,
  installPlatform,
  replaceInstalledFile,
  syncTurboShimHardlink,
  windowsTurboShimPath,
} from "./install-core.ts";
import { verifySignedToolkit } from "./install-signed.ts";
import {
  assertInstallSourceUnchanged,
  installedStampMatches,
  parseInstallMode,
  verifiedInstallStamp,
} from "./install-source.ts";

const makeTempDir = useTempDirectories("toolkit-install-test-");

test("install modes are mutually exclusive and signed artifacts are Mac-only", () => {
  expect(parseInstallMode([], "win32")).toEqual({ kind: "build" });
  expect(parseInstallMode(["--if-stale"], "win32")).toEqual({
    kind: "if-stale",
  });
  expect(parseInstallMode(["--preview"], "darwin")).toEqual({
    kind: "preview",
  });
  expect(
    parseInstallMode(["--from-signed-artifact", "/toolkit"], "darwin"),
  ).toEqual({ kind: "signed-artifact", file: "/toolkit" });
  expect(() => parseInstallMode(["--preview", "--if-stale"], "darwin")).toThrow(
    "Usage:",
  );
  expect(() =>
    parseInstallMode(["--from-signed-artifact", "/toolkit"], "win32"),
  ).toThrow("requires macOS");
});

const testStamp = {
  commit: "full-git-commit",
  inputDigest: "git-input-tree-digest",
  builtAt: "2026-12-28T00:00:00Z",
};

test("rebuild is skipped only for the same committed revision and input digest", () => {
  const version = {
    exitCode: 0,
    stderr: "",
    stdout: JSON.stringify(testStamp),
  };
  expect(installedStampMatches(version, testStamp)).toBe(true);
  expect(
    installedStampMatches(version, { ...testStamp, commit: "older" }),
  ).toBe(false);
  expect(
    installedStampMatches(version, { ...testStamp, inputDigest: "older" }),
  ).toBe(false);
  expect(installedStampMatches({ ...version, exitCode: 1 }, testStamp)).toBe(
    false,
  );
  expect(
    installedStampMatches(
      { ...version, stdout: '{"version":"0.1.0"}' },
      testStamp,
    ),
  ).toBe(false);
  expect(
    installedStampMatches({ ...version, stdout: "toolkit 0.1.0" }, testStamp),
  ).toBe(false);
  const preview = buildSteps("/Users/test", "darwin", null);
  expect(preview[0]?.argv).not.toContain("--define");
});

test("refuses to stamp the current HEAD over an older index or changed source", async () => {
  const root = await makeTempDir();
  const git = (args: readonly string[]): string => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: root,
      windowsHide: true,
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  git(["init", "-q"]);
  git(["config", "user.email", "toolkit-test@example.com"]);
  git(["config", "user.name", "Toolkit test"]);
  const source = path.join(root, "packages", "toolkit", "src", "entry.ts");
  await Bun.write(source, "export const version = 1;\n");
  git(["add", "."]);
  git(["commit", "-qm", "First"]);
  const old = verifiedInstallStamp(root);
  await Bun.write(source, "export const version = 2;\n");
  expect(() => verifiedInstallStamp(root)).toThrow("does not match");
  git(["add", "."]);
  git(["commit", "-qm", "Second"]);
  const newer = verifiedInstallStamp(root);
  expect(() => assertInstallSourceUnchanged(root, old)).toThrow(
    "changed during installation",
  );

  git(["checkout", "--detach", "-q", old.commit]);
  git(["update-ref", "HEAD", newer.commit]);
  expect(() => verifiedInstallStamp(root)).toThrow("does not match");
  expect(() => assertInstallSourceUnchanged(root, newer)).toThrow(
    "does not match",
  );
});

test.each(["darwin", "win32"] as const)(
  "keeps the installed %s binary when the source changes before the swap",
  async (platform) => {
    const root = await makeTempDir();
    const source = path.join(root, "new");
    const destination = path.join(root, "installed");
    await writeFile(source, "new");
    await writeFile(destination, "previous");

    await expect(
      installBinary(source, destination, platform, {
        beforeReplace: () => {
          throw new Error("source changed");
        },
      }),
    ).rejects.toThrow("source changed");
    expect(await readFile(destination, "utf8")).toBe("previous");
    const entries = await readdir(root);
    expect(entries.toSorted()).toEqual(["installed", "new"]);
  },
);

test("verified artifact is executed only after signature and architecture checks pass", async () => {
  const invocations: (readonly string[])[] = [];
  await verifySignedToolkit(
    "/staged",
    testStamp,
    async (argv) => {
      invocations.push(argv);
      return { exitCode: 0, stdout: JSON.stringify(testStamp), stderr: "" };
    },
    "arm64",
  );
  expect(invocations.map((argv) => argv[0])).toEqual([
    "/usr/bin/codesign",
    "/usr/bin/lipo",
    "/staged",
  ]);
  expect(invocations[0]?.join(" ")).toContain('identifier "red.sjer.toolkit"');
  expect(invocations[1]).toContain("arm64");
  expect(invocations[2]).toEqual(["/staged", "--version", "--json"]);
});

test.each([
  {
    rejectCommand: "/usr/bin/codesign",
    message: "signature verification failed",
    calls: 1,
  },
  { rejectCommand: "/usr/bin/lipo", message: "must support x86_64", calls: 2 },
  { rejectCommand: "/staged", message: "Could not read verified", calls: 3 },
])(
  "signed installer rejects a failed $rejectCommand check",
  async ({ rejectCommand, message, calls }) => {
    const invoked: string[] = [];
    await expect(
      verifySignedToolkit(
        "/staged",
        testStamp,
        async ([command]) => {
          invoked.push(command ?? "");
          return {
            exitCode: command === rejectCommand ? 1 : 0,
            stdout: "",
            stderr: "",
          };
        },
        "x64",
      ),
    ).rejects.toThrow(message);
    expect(invoked).toHaveLength(calls);
  },
);

test.each([
  { ...testStamp, commit: "different-commit" },
  { ...testStamp, inputDigest: "different-tree" },
])(
  "signed installer rejects a build from a different checkout",
  async (build) => {
    await expect(
      verifySignedToolkit(
        "/staged",
        testStamp,
        async () => ({
          exitCode: 0,
          stdout: JSON.stringify(build),
          stderr: "",
        }),
        "arm64",
      ),
    ).rejects.toThrow("does not match checkout");
  },
);

test("installation remains scoped below the supplied home directory", () => {
  expect(installPaths("/home/test")).toEqual({
    binary: "/home/test/.local/bin/toolkit",
    legacyBinary: "/home/test/.local/bin/tools",
  });
});

test("Windows installs native toolkit.exe under the user profile", () => {
  const home = String.raw`C:\Users\Test User`;
  const steps = buildSteps(home, "win32");
  expect(steps).toEqual([
    {
      argv: [
        "bun",
        "build",
        "./scripts/windows-cli.ts",
        "--compile",
        "--target=bun-windows-x64",
        "--external",
        "ffmpeg-static",
        "--outfile=dist/toolkit.exe",
      ],
      output: "dist/toolkit.exe",
      destination: String.raw`C:\Users\Test User\.local\bin\toolkit.exe`,
    },
    {
      argv: [
        "mise",
        "exec",
        "bun@1.5.0",
        "--",
        "bun",
        "build",
        "./scripts/agent-launch.ts",
        "--compile",
        "--aot",
        "--trim",
        "--no-compile-autoload-dotenv",
        "--no-compile-autoload-bunfig",
        "--outfile=dist/agent-launch.exe",
      ],
      output: "dist/agent-launch.exe",
      destination: String.raw`C:\Users\Test User\.local\bin\agent-launch.exe`,
    },
  ]);
  expect(installPaths(home, "win32").legacyBinary).toBe(
    String.raw`C:\Users\Test User\.local\bin\tools.exe`,
  );
  expect(windowsTurboShimPath(home)).toBe(
    String.raw`C:\Users\Test User\.local\share\toolkit\shims\turbo.exe`,
  );
});

test("syncTurboShimHardlink creates and refreshes a hardlink for Windows and POSIX paths", async () => {
  const ops: string[] = [];
  await syncTurboShimHardlink(
    String.raw`C:\Users\Test\.local\bin\toolkit.exe`,
    String.raw`C:\Users\Test\.local\share\toolkit\shims\turbo.exe`,
    {
      mkdir: async (dir) => {
        ops.push(`mkdir:${dir}`);
      },
      rm: async (filePath) => {
        ops.push(`rm:${filePath}`);
      },
      rename: async (oldPath, newPath) => {
        ops.push(`rename:${oldPath}->${newPath}`);
      },
      link: async (src, dst) => {
        ops.push(`link:${src}->${dst}`);
      },
    },
  );
  expect(ops).toEqual([
    String.raw`mkdir:C:\Users\Test\.local\share\toolkit\shims`,
    String.raw`rm:C:\Users\Test\.local\share\toolkit\shims\turbo.exe`,
    String.raw`link:C:\Users\Test\.local\bin\toolkit.exe->C:\Users\Test\.local\share\toolkit\shims\turbo.exe`,
  ]);

  const tmp = await mkdtemp(path.join(os.tmpdir(), "toolkit-install-shim-"));
  try {
    const src = path.join(tmp, "toolkit");
    const dst = path.join(tmp, "shims", "turbo");
    await writeFile(src, "binary-v1");
    await syncTurboShimHardlink(src, dst);
    expect(await readFile(dst, "utf8")).toBe("binary-v1");
    const [srcStat, dstStat] = await Promise.all([stat(src), stat(dst)]);
    expect(dstStat.ino).toBe(srcStat.ino);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("replaceInstalledFile renames aside locked Windows binaries and rolls back on failure", async () => {
  const ops: string[] = [];
  await replaceInstalledFile(
    String.raw`C:\Users\Test\.local\bin\toolkit.exe`,
    async () => {
      ops.push("place");
    },
    {
      rm: async (filePath) => {
        ops.push(`rm:${filePath}`);
        throw new Error("EFAULT");
      },
      rename: async (oldPath, newPath) => {
        ops.push(`rename:${oldPath}->${newPath}`);
      },
    },
    4242,
  );
  expect(ops).toEqual([
    String.raw`rm:C:\Users\Test\.local\bin\toolkit.exe`,
    String.raw`rename:C:\Users\Test\.local\bin\toolkit.exe->C:\Users\Test\.local\bin\toolkit.exe.4242.old`,
    "place",
    String.raw`rm:C:\Users\Test\.local\bin\toolkit.exe.4242.old`,
  ]);

  const rollbackOps: string[] = [];
  await expect(
    replaceInstalledFile(
      String.raw`C:\Users\Test\.local\bin\toolkit.exe`,
      async () => {
        rollbackOps.push("place-fail");
        throw new Error("disk full");
      },
      {
        rm: async () => {
          throw new Error("EFAULT");
        },
        rename: async (oldPath, newPath) => {
          rollbackOps.push(`rename:${oldPath}->${newPath}`);
        },
      },
      99,
    ),
  ).rejects.toThrow("disk full");
  expect(rollbackOps).toEqual([
    String.raw`rename:C:\Users\Test\.local\bin\toolkit.exe->C:\Users\Test\.local\bin\toolkit.exe.99.old`,
    "place-fail",
    String.raw`rename:C:\Users\Test\.local\bin\toolkit.exe.99.old->C:\Users\Test\.local\bin\toolkit.exe`,
  ]);
});

test("macOS builds toolkit", () => {
  expect(
    buildSteps("/Users/test", "darwin").map((step) => step.destination),
  ).toEqual(["/Users/test/.local/bin/toolkit"]);
});

test("unsupported platforms fail loudly", () => {
  expect(installPlatform("win32")).toBe("win32");
  expect(() => installPlatform("aix")).toThrow(/does not support/);
});

const IDENTITY_OUTPUT = `  1) 1111111111111111111111111111111111111111 "Apple Development: Jerred (AAAAAAAAAA)"
  2) 2222222222222222222222222222222222222222 "Developer ID Application: Jerred Shepherd (BBBBBBBBBB)"
     2 valid identities found`;

test("installed binaries sign with the single Developer ID identity", () => {
  expect(developerIdIdentity(IDENTITY_OUTPUT)).toBe(
    "2222222222222222222222222222222222222222",
  );
  expect(
    codesignArgv(
      "2222222222222222222222222222222222222222",
      "/Users/test/.local/bin/toolkit",
    ),
  ).toEqual([
    "codesign",
    "--force",
    "--sign",
    "2222222222222222222222222222222222222222",
    "--identifier",
    "red.sjer.toolkit",
    "--timestamp=none",
    "/Users/test/.local/bin/toolkit",
  ]);
});

test("signing fails loudly without exactly one Developer ID identity", () => {
  expect(() => developerIdIdentity("     0 valid identities found")).toThrow(
    /needs a "Developer ID Application"/,
  );
  const twice = `${IDENTITY_OUTPUT}\n  3) 3333333333333333333333333333333333333333 "Developer ID Application: Other (CCCCCCCCCC)"`;
  expect(() => developerIdIdentity(twice)).toThrow(/found 2/);
});

test("embeds compile-time commit, input digest, and timestamp defines", () => {
  expect(buildDefineFlags()).toEqual([]);
  expect(TOOLKIT_BUILD_INPUT_PATHS).toContain("packages/toolkit/src");
  expect(TOOLKIT_BUILD_INPUT_PATHS).toContain("packages/delivery/src/shared");
  expect(TOOLKIT_BUILD_INPUT_PATHS).toContain("packages/ops-model/src");
  expect(TOOLKIT_BUILD_INPUT_PATHS).toContain(
    "packages/mc-harness/src/protocol",
  );
  expect(TOOLKIT_BUILD_INPUT_PATHS).not.toContain("packages/delivery");
  expect(TOOLKIT_BUILD_INPUT_PATHS).not.toContain("packages/tracker");
  expect(TOOLKIT_BUILD_INPUT_PATHS).not.toContain("packages/browser");

  expect(isToolkitBuildInputFile("packages/toolkit/src/index.ts")).toBe(true);
  expect(
    isToolkitBuildInputFile("packages/toolkit/skills/example/SKILL.md"),
  ).toBe(true);
  expect(isToolkitBuildInputFile("packages/toolkit/src/index.test.ts")).toBe(
    false,
  );
  expect(
    isToolkitBuildInputFile("packages/delivery/src/shared/contract.test.ts"),
  ).toBe(false);
  expect(isToolkitBuildInputFile("packages/ops-model/src/README.md")).toBe(
    false,
  );
  expect(
    isToolkitBuildInputFile("packages/ops-model/src/fixtures/sample.json"),
  ).toBe(false);

  const baseTree =
    "100644 blob abc123\tpackages/toolkit/src/index.ts\n100644 blob def456\tpackages/toolkit/src/index.test.ts\n";
  const testOnlyChangeTree =
    "100644 blob abc123\tpackages/toolkit/src/index.ts\n100644 blob 999999\tpackages/toolkit/src/index.test.ts\n";
  const digest = computeInputTreeDigest(baseTree);
  expect(digest).toMatch(/^[0-9a-f]{64}$/u);
  expect(computeInputTreeDigest(testOnlyChangeTree)).toBe(digest);

  const stamp = {
    commit: "1111111111111111111111111111111111111111",
    inputDigest: digest,
    builtAt: "2026-11-24T17:00:00.000Z",
  };
  const darwinSteps = buildSteps("/Users/test", "darwin", stamp);
  expect(darwinSteps[0]?.argv).toEqual([
    "bun",
    "build",
    "./src/index.ts",
    "--compile",
    "--define",
    'TOOLKIT_BUILD_COMMIT="1111111111111111111111111111111111111111"',
    "--define",
    `TOOLKIT_BUILD_INPUT_DIGEST=${JSON.stringify(digest)}`,
    "--define",
    'TOOLKIT_BUILT_AT="2026-11-24T17:00:00.000Z"',
    "--external",
    "ffmpeg-static",
    "--outfile=dist/toolkit",
  ]);
  const winSteps = buildSteps(String.raw`C:\Users\Test`, "win32", stamp);
  expect(winSteps[0]?.argv).toContain(
    'TOOLKIT_BUILD_COMMIT="1111111111111111111111111111111111111111"',
  );
});

test("resolves live git build stamp from checkout and returns null on git failures", () => {
  const fixedNow = new Date("2026-11-24T18:00:00.000Z");
  const liveStamp = resolveToolkitBuildStamp(import.meta.dir, {
    now: fixedNow,
  });
  expect(liveStamp).not.toBeNull();
  expect(liveStamp?.commit).toMatch(/^[0-9a-f]{40}$/u);
  expect(liveStamp?.inputDigest).toMatch(/^[0-9a-f]{64}$/u);
  expect(liveStamp?.builtAt).toBe("2026-11-24T18:00:00.000Z");

  expect(
    resolveToolkitBuildStamp("/nonexistent", {
      runGit: () => ({ exitCode: 128, stdout: "" }),
    }),
  ).toBeNull();
  expect(
    resolveToolkitBuildStamp("/repo", {
      runGit: (args) =>
        args[1] === "--show-toplevel"
          ? { exitCode: 0, stdout: "/repo\n" }
          : { exitCode: 128, stdout: "" },
    }),
  ).toBeNull();
  expect(
    resolveToolkitBuildStamp("/repo", {
      runGit: (args) => {
        if (args[1] === "--show-toplevel") {
          return { exitCode: 0, stdout: "/repo\n" };
        }
        return args[0] === "rev-parse"
          ? { exitCode: 0, stdout: "deadbeef\n" }
          : { exitCode: 1, stdout: "" };
      },
    }),
  ).toBeNull();
});

test("installBinary performs win32 rename-swap, cleans stale .old files, and handles locked .old removal", async () => {
  const dir = await makeTempDir();
  const source = path.join(dir, "dist-toolkit.exe");
  const destDir = path.join(dir, "bin");
  const destination = path.join(destDir, "toolkit.exe");
  await writeFile(source, "new-binary-v2");

  // Initial install when destination does not exist yet
  await installBinary(source, destination, "win32", { pid: 100 });
  expect(await readFile(destination, "utf8")).toBe("new-binary-v2");

  // Seed stale .old files and unrelated files; simulate locked .old on unlink
  await writeFile(path.join(destDir, "toolkit.exe.old"), "stale-1");
  await writeFile(path.join(destDir, "toolkit.exe.99.old"), "stale-2");
  await writeFile(path.join(destDir, "other.exe.old"), "keep-me");
  await writeFile(source, "new-binary-v3");

  const rmCalls: string[] = [];
  await installBinary(source, destination, "win32", {
    pid: 200,
    fs: {
      rm: async (target, opts) => {
        const p = String(target);
        rmCalls.push(p);
        if (p.endsWith(".200.old")) {
          throw Object.assign(new Error("EBUSY: locked running old binary"), {
            code: "EBUSY",
          });
        }
        await rm(target, opts);
      },
    },
  });

  expect(await readFile(destination, "utf8")).toBe("new-binary-v3");
  expect(rmCalls).toContain(path.join(destDir, "toolkit.exe.old"));
  expect(rmCalls).toContain(path.join(destDir, "toolkit.exe.99.old"));
  expect(rmCalls).toContain(path.join(destDir, "toolkit.exe.200.old"));
  const entries = await readdir(destDir);
  expect(entries).toContain("other.exe.old");
  expect(entries).toContain("toolkit.exe.200.old");
  expect(entries).not.toContain("toolkit.exe.old");
  expect(entries).not.toContain("toolkit.exe.99.old");
  expect(entries.some((e) => e.endsWith(".tmp"))).toBe(false);
});

test("installBinary restores .old and removes .tmp when win32 swap rename fails", async () => {
  const dir = await makeTempDir();
  const source = path.join(dir, "dist-toolkit.exe");
  const destination = path.join(dir, "toolkit.exe");
  await writeFile(destination, "existing-v1");
  await writeFile(source, "broken-v2");

  let renameCount = 0;
  await expect(
    installBinary(source, destination, "win32", {
      pid: 300,
      fs: {
        rename: async (from, to) => {
          renameCount += 1;
          if (renameCount === 2) {
            throw Object.assign(new Error("EACCES: swap failed"), {
              code: "EACCES",
            });
          }
          const { rename } = await import("node:fs/promises");
          await rename(from, to);
        },
      },
    }),
  ).rejects.toThrow(/EACCES/);

  expect(await readFile(destination, "utf8")).toBe("existing-v1");
  const entries = await readdir(dir);
  expect(entries.some((e) => e.endsWith(".tmp"))).toBe(false);
  expect(entries.some((e) => e.endsWith(".old"))).toBe(false);
});

test("installBinary stages, chmods, codesigns with final basename, and renames on POSIX", async () => {
  const dir = await makeTempDir();
  const source = path.join(dir, "dist-toolkit");
  const destination = path.join(dir, "toolkit");
  await writeFile(source, "posix-binary");

  const signCalls: { stagedPath: string; identifierName: string }[] = [];
  const chmodCalls: number[] = [];
  await installBinary(source, destination, "darwin", {
    pid: 400,
    sign: async (stagedPath, identifierName) => {
      signCalls.push({ stagedPath, identifierName });
      expect(codesignArgv("DEV_ID", stagedPath, identifierName)).toEqual([
        "codesign",
        "--force",
        "--sign",
        "DEV_ID",
        "--identifier",
        "red.sjer.toolkit",
        "--timestamp=none",
        stagedPath,
      ]);
    },
    fs: {
      chmod: async (target, mode) => {
        chmodCalls.push(Number(mode));
        const { chmod } = await import("node:fs/promises");
        await chmod(target, mode);
      },
    },
  });

  expect(chmodCalls).toEqual([0o755]);
  expect(signCalls).toEqual([
    {
      stagedPath: `${destination}.400.tmp`,
      identifierName: "toolkit",
    },
  ]);
  expect(await readFile(destination, "utf8")).toBe("posix-binary");
  const destinationStat = await stat(destination);
  expect(destinationStat.isFile()).toBe(true);
  const entries = await readdir(dir);
  expect(entries.some((e) => e.endsWith(".tmp"))).toBe(false);

  // Signing failure cleans up staged .tmp without replacing destination
  await writeFile(source, "bad-binary");
  await expect(
    installBinary(source, destination, "darwin", {
      pid: 401,
      sign: () => Promise.reject(new Error("codesign failed")),
    }),
  ).rejects.toThrow("codesign failed");
  expect(await readFile(destination, "utf8")).toBe("posix-binary");
  const postFailEntries = await readdir(dir);
  expect(postFailEntries.some((e) => e.endsWith(".tmp"))).toBe(false);
});
