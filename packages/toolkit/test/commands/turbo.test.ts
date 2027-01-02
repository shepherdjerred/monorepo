import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_TURBO_CACHE_MODE,
  DEFAULT_TURBO_REMOTE_CACHE_TIMEOUT,
  HOMELAB_TURBO_API,
  HOMELAB_TURBO_TEAM,
  isCredentialFreeTurboArgs,
  isHomelabTurboApi,
  isTurboBinaryAlias,
  prepareTurboInvocation,
  turboCacheUsesRemote,
} from "#commands/brokered/turbo.ts";
import {
  findNativeTurboBinary,
  isMonorepoCheckout,
} from "#commands/brokered/turbo-workspace.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function createFakeWorkspace(options: {
  readonly isMonorepo: boolean;
  readonly isolated?: boolean;
  readonly platform?: "darwin" | "windows" | "linux";
  readonly arch?: "arm64" | "64";
}): Promise<{ root: string; nativeBinary: string }> {
  const root = await makeTempDir("toolkit-turbo-test-");
  const turboPlatform = options.platform ?? "darwin";
  const turboArch = options.arch ?? "arm64";
  const ext = turboPlatform === "windows" ? ".exe" : "";

  await writeFile(path.join(root, "turbo.json"), "{}");
  if (options.isMonorepo) {
    const markerDir = path.join(
      root,
      "packages",
      "woodpecker-config-extension",
      "src",
      "pipeline",
    );
    await mkdir(markerDir, { recursive: true });
    await writeFile(path.join(markerDir, "turbo-cache.ts"), "export {};\n");
  }

  if (options.isolated === true) {
    const storeNodeModules = path.join(
      root,
      "node_modules",
      ".bun",
      "turbo@2.11.14",
      "node_modules",
    );
    const realTurboDir = path.join(storeNodeModules, "turbo");
    const nativeDir = path.join(
      storeNodeModules,
      "@turbo",
      `${turboPlatform}-${turboArch}`,
      "bin",
    );
    await mkdir(realTurboDir, { recursive: true });
    await mkdir(nativeDir, { recursive: true });
    await writeFile(
      path.join(realTurboDir, "package.json"),
      '{"name":"turbo"}',
    );
    const nativeBinary = path.join(nativeDir, `turbo${ext}`);
    await writeFile(nativeBinary, "#!/bin/sh\n");
    await chmod(nativeBinary, 0o755);
    await symlink(realTurboDir, path.join(root, "node_modules", "turbo"));
    return { root, nativeBinary };
  }

  const turboDir = path.join(root, "node_modules", "turbo");
  const nativeDir = path.join(
    root,
    "node_modules",
    "@turbo",
    `${turboPlatform}-${turboArch}`,
    "bin",
  );
  await mkdir(turboDir, { recursive: true });
  await mkdir(nativeDir, { recursive: true });
  await writeFile(path.join(turboDir, "package.json"), '{"name":"turbo"}');
  const nativeBinary = path.join(nativeDir, `turbo${ext}`);
  await writeFile(nativeBinary, "#!/bin/sh\n");
  await chmod(nativeBinary, 0o755);
  return { root, nativeBinary };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("turbo broker helpers", () => {
  test("detects turbo multi-call binary aliases across macOS and Windows", () => {
    expect(
      isTurboBinaryAlias("/Users/jerred/.local/share/toolkit/shims/turbo"),
    ).toBe(true);
    expect(
      isTurboBinaryAlias(
        String.raw`C:\Users\Jerred\.local\share\toolkit\shims\turbo.exe`,
      ),
    ).toBe(true);
    expect(isTurboBinaryAlias("TURBO.EXE")).toBe(true);
    expect(isTurboBinaryAlias("/Users/jerred/.local/bin/toolkit")).toBe(false);
    expect(isTurboBinaryAlias("toolkit.exe")).toBe(false);
  });

  test("identifies credential-free arguments including dry runs after subcommands", () => {
    expect(isCredentialFreeTurboArgs([])).toBe(true);
    expect(isCredentialFreeTurboArgs(["--version"])).toBe(true);
    expect(isCredentialFreeTurboArgs(["--help"])).toBe(true);
    expect(isCredentialFreeTurboArgs(["query", "affected"])).toBe(true);
    expect(isCredentialFreeTurboArgs(["prune", "web"])).toBe(true);
    expect(isCredentialFreeTurboArgs(["run", "build", "--dry=json"])).toBe(
      true,
    );
    expect(isCredentialFreeTurboArgs(["run", "build", "--dry-run"])).toBe(true);
    expect(isCredentialFreeTurboArgs(["run", "build", "--", "--help"])).toBe(
      false,
    );
    expect(isCredentialFreeTurboArgs(["run", "build", "typecheck"])).toBe(
      false,
    );
    expect(isCredentialFreeTurboArgs(["build"])).toBe(false);
  });

  test("parses TURBO_CACHE modes for remote access", () => {
    expect(turboCacheUsesRemote(undefined)).toBe(true);
    expect(turboCacheUsesRemote("")).toBe(true);
    expect(turboCacheUsesRemote("local:rw,remote:r")).toBe(true);
    expect(turboCacheUsesRemote("remote:rw")).toBe(true);
    expect(turboCacheUsesRemote("local:rw")).toBe(false);
    expect(turboCacheUsesRemote("local:rw,remote:")).toBe(false);
  });

  test("restricts homelab credentials to ci-cache origin", () => {
    expect(isHomelabTurboApi(undefined)).toBe(true);
    expect(isHomelabTurboApi(HOMELAB_TURBO_API)).toBe(true);
    expect(isHomelabTurboApi(`${HOMELAB_TURBO_API}/`)).toBe(true);
    expect(isHomelabTurboApi("https://vercel.com")).toBe(false);
    expect(isHomelabTurboApi("https://192.0.2.1:443")).toBe(false);
    expect(isHomelabTurboApi("not-a-url")).toBe(false);
  });

  test("resolves native turbo binary from Bun isolated linker store and hoisted node_modules", async () => {
    const isolated = await createFakeWorkspace({
      isMonorepo: true,
      isolated: true,
      platform: "darwin",
      arch: "arm64",
    });
    const nestedDir = path.join(isolated.root, "packages", "toolkit");
    await mkdir(nestedDir, { recursive: true });
    expect(
      await findNativeTurboBinary({
        startDir: nestedDir,
        platform: "darwin",
        arch: "arm64",
      }),
    ).toBe(isolated.nativeBinary);
    expect(await isMonorepoCheckout(nestedDir)).toBe(true);

    const winWorkspace = await createFakeWorkspace({
      isMonorepo: false,
      isolated: false,
      platform: "windows",
      arch: "64",
    });
    expect(
      await findNativeTurboBinary({
        startDir: winWorkspace.root,
        platform: "win32",
        arch: "x64",
      }),
    ).toBe(winWorkspace.nativeBinary);
    expect(await isMonorepoCheckout(winWorkspace.root)).toBe(false);
  });
});

describe("prepareTurboInvocation", () => {
  test("only targeted Storm builds get the Gradle reader, preserving explicit cache settings", async () => {
    const { root } = await createFakeWorkspace({ isMonorepo: true });
    const storm = "--filter=@shepherdjerred/the-storm";
    const prepare = (args: string[], extra: Record<string, string> = {}) =>
      prepareTurboInvocation(["run", ...args], {
        cwd: root,
        platform: "darwin",
        arch: "arm64",
        env: {
          TURBO_TOKEN: "fixture",
          TURBO_REMOTE_CACHE_SIGNATURE_KEY: "fixture",
          ...extra,
        },
        resolveCredentials: async (names) => {
          expect(names).toEqual(["GRADLE_BUILD_CACHE_READER"]);
          return { GRADLE_BUILD_CACHE_READER: "reader" };
        },
      });
    const key = "GRADLE_BUILD_CACHE_READER";
    const result = await prepare(["build", storm]);
    expect(result?.env[key]).toBe("reader");
    expect(result?.env["GRADLE_BUILD_CACHE_WRITE_PASSWORD"]).toBeUndefined();
    const task = await prepare(["@shepherdjerred/the-storm#lint:jvm"]);
    expect(task?.env[key]).toBe("reader");
    for (const args of [
      ["build"],
      ["build", "--", storm],
      ["build", storm, "--dry=json"],
      ["build", storm, "--env-mode=loose"],
      ["build", storm, "--cache=local:rw"],
    ]) {
      const skipped = await prepare(args);
      expect(skipped?.env[key]).toBeUndefined();
    }
    const custom = await prepare(["build", storm], {
      GRADLE_BUILD_CACHE_URL: "https://example.com",
    });
    expect(custom?.env[key]).toBeUndefined();
  });

  test("brokers credentials inside monorepo and strips TURBO_BINARY_PATH, OP token, and Windows Ctrl-C fd", async () => {
    const { root, nativeBinary } = await createFakeWorkspace({
      isMonorepo: true,
      isolated: true,
      platform: "darwin",
      arch: "arm64",
    });
    const requested: string[][] = [];
    const prepared = await prepareTurboInvocation(
      ["run", "typecheck", "--filter=@shepherdjerred/toolkit"],
      {
        cwd: root,
        platform: "darwin",
        arch: "arm64",
        env: {
          PATH: "/usr/bin",
          TURBO_BINARY_PATH: "/Users/jerred/.local/bin/toolkit-turbo",
          OP_SERVICE_ACCOUNT_TOKEN: "secret-sa-token",
          __TURBO_WINDOWS_CTRL_C_FD: "3",
        },
        resolveCredentials: async (names) => {
          requested.push([...names]);
          return {
            TURBO_TOKEN: "brokered-token",
            TURBO_REMOTE_CACHE_SIGNATURE_KEY:
              "brokered-sig-key-32-bytes-minimum",
          };
        },
      },
    );

    expect(prepared).not.toBeNull();
    expect(prepared?.executable).toBe(nativeBinary);
    expect(prepared?.usedBrokeredCredentials).toBe(true);
    expect(requested).toEqual([
      ["TURBO_TOKEN", "TURBO_REMOTE_CACHE_SIGNATURE_KEY"],
    ]);
    expect(prepared?.env["TURBO_BINARY_PATH"]).toBeUndefined();
    expect(prepared?.env["OP_SERVICE_ACCOUNT_TOKEN"]).toBeUndefined();
    expect(prepared?.env["__TURBO_WINDOWS_CTRL_C_FD"]).toBeUndefined();
    expect(prepared?.env["TURBO_API"]).toBe(HOMELAB_TURBO_API);
    expect(prepared?.env["TURBO_TEAM"]).toBe(HOMELAB_TURBO_TEAM);
    expect(prepared?.env["TURBO_CACHE"]).toBe(DEFAULT_TURBO_CACHE_MODE);
    expect(prepared?.env["TURBO_REMOTE_CACHE_TIMEOUT"]).toBe(
      DEFAULT_TURBO_REMOTE_CACHE_TIMEOUT,
    );
    expect(prepared?.env["TURBO_TOKEN"]).toBe("brokered-token");
    expect(prepared?.env["TURBO_REMOTE_CACHE_SIGNATURE_KEY"]).toBe(
      "brokered-sig-key-32-bytes-minimum",
    );
  });

  test("never leaks credentials outside monorepo, on dry-run, when local-only, or for custom TURBO_API", async () => {
    const thirdParty = await createFakeWorkspace({
      isMonorepo: false,
      platform: "darwin",
      arch: "arm64",
    });
    const mono = await createFakeWorkspace({
      isMonorepo: true,
      platform: "darwin",
      arch: "arm64",
    });
    let called = 0;
    const resolveCredentials = async () => {
      called += 1;
      return { TURBO_TOKEN: "should-not-resolve" };
    };

    const cases = [
      { cwd: thirdParty.root, args: ["run", "build"], env: {} },
      { cwd: mono.root, args: ["run", "build", "--dry=json"], env: {} },
      {
        cwd: mono.root,
        args: ["run", "build"],
        env: { TURBO_CACHE: "local:rw" },
      },
      {
        cwd: mono.root,
        args: ["run", "build"],
        env: { TURBO_API: "https://192.0.2.1:443" },
      },
    ];

    for (const c of cases) {
      const prepared = await prepareTurboInvocation(c.args, {
        cwd: c.cwd,
        platform: "darwin",
        arch: "arm64",
        env: c.env,
        resolveCredentials,
      });
      expect(prepared?.usedBrokeredCredentials).toBe(false);
      expect(prepared?.env["TURBO_TOKEN"]).toBeUndefined();
    }
    expect(called).toBe(0);
  });

  test("falls back gracefully to local:rw with a warning if credential resolution fails", async () => {
    const { root } = await createFakeWorkspace({
      isMonorepo: true,
      platform: "darwin",
      arch: "arm64",
    });
    const warnings: string[] = [];
    const prepared = await prepareTurboInvocation(["run", "lint"], {
      cwd: root,
      platform: "darwin",
      arch: "arm64",
      env: {},
      resolveCredentials: async () => {
        throw new Error("Keychain locked");
      },
      warn: (msg) => warnings.push(msg),
    });

    expect(prepared?.usedBrokeredCredentials).toBe(false);
    expect(prepared?.env["TURBO_CACHE"]).toBe("local:rw");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Keychain locked");
  });
});
