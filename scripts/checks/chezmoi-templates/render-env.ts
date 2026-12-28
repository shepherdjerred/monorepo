import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export type RenderTarget = {
  readonly os: "darwin" | "linux" | "windows";
  readonly profile: "workstation" | "agent-host" | "assistant-host";
};

export const UNIX_TARGETS: readonly RenderTarget[] = [
  { os: "darwin", profile: "workstation" },
  { os: "darwin", profile: "agent-host" },
  { os: "darwin", profile: "assistant-host" },
  { os: "linux", profile: "workstation" },
  { os: "linux", profile: "agent-host" },
];

export const WINDOWS_TARGETS: readonly RenderTarget[] = [
  { os: "windows", profile: "workstation" },
];

export type RenderEnv = {
  readonly workDir: string;
  readonly repoRoot: string;
  readonly stubRepoRoot: string;
  readonly renderedDir: string;
  readonly emptyConfig: string;
  readonly stateFile: string;
  readonly cacheDir: string;
  readonly env: Record<string, string>;
  readonly unsetEnv: string[];
};

/** Build stub template data for one OS/profile render target. */
export function stubOverrideData(
  target: RenderTarget,
  isWindows: boolean,
  stubSourceDir: string,
): string {
  const homeDir = isWindows ? String.raw`C:\Users\stub` : "/Users/stub";
  return JSON.stringify({
    chezmoi: {
      os: target.os,
      arch: "arm64",
      homeDir,
      destDir: homeDir,
      sourceDir: stubSourceDir,
      hostname: "stub-host",
      username: "stub",
    },
    profile: target.profile,
    brokeredCredentials: false,
    codespaces: false,
  });
}

/**
 * Create an isolated temporary workspace with a fake `op` binary and stub
 * `scripts/onepassword/with-service-account.sh` wrapper so template rendering
 * never reads real credentials or depends on macOS Keychain.
 */
export async function prepareRenderEnv(repoRoot: string): Promise<RenderEnv> {
  const workDir = await mkdtemp(path.join(tmpdir(), "chezmoi-templates-"));
  try {
    const binDir = path.join(workDir, "bin");
    const stubRepoRoot = path.join(workDir, "stub-repo");
    const renderedDir = path.join(workDir, "rendered");
    const emptyConfig = path.join(workDir, "chezmoi.toml");
    const stateFile = path.join(workDir, "state.boltdb");
    const cacheDir = path.join(workDir, "cache");

    await mkdir(binDir, { recursive: true });
    await mkdir(path.join(stubRepoRoot, "packages"), { recursive: true });
    await mkdir(path.join(stubRepoRoot, "scripts", "onepassword"), {
      recursive: true,
    });
    await mkdir(renderedDir, { recursive: true });

    const fakeOp = path.join(binDir, "op");
    await writeFile(fakeOp, "#!/bin/sh\nprintf '%s\\n' 'stub-secret-value'\n");
    await chmod(fakeOp, 0o755);

    const fakeServiceAccount = path.join(
      stubRepoRoot,
      "scripts",
      "onepassword",
      "with-service-account.sh",
    );
    await writeFile(fakeServiceAccount, '#!/bin/sh\nexec "$@"\n');
    await chmod(fakeServiceAccount, 0o755);

    for (const pkg of ["dotfiles", "dotfiles-windows"]) {
      const targetDir = path.join(repoRoot, "packages", pkg);
      const exists = await lstat(targetDir).then(
        () => true,
        () => false,
      );
      if (exists) {
        await symlink(targetDir, path.join(stubRepoRoot, "packages", pkg));
      }
    }
    await writeFile(emptyConfig, "");

    const shellcheckRc = path.join(repoRoot, ".shellcheckrc");
    if (await Bun.file(shellcheckRc).exists()) {
      await copyFile(shellcheckRc, path.join(renderedDir, ".shellcheckrc"));
    }

    const opSessions = Object.keys(Bun.env).filter((key) =>
      key.startsWith("OP_SESSION_"),
    );
    return {
      workDir,
      repoRoot,
      stubRepoRoot,
      renderedDir,
      emptyConfig,
      stateFile,
      cacheDir,
      env: { PATH: `${binDir}:${Bun.env["PATH"] ?? ""}` },
      unsetEnv: [
        "OP_SERVICE_ACCOUNT_TOKEN",
        "OP_CONNECT_TOKEN",
        "OP_CONNECT_HOST",
        ...opSessions,
      ],
    };
  } catch (error) {
    await rm(workDir, { recursive: true, force: true });
    throw error;
  }
}

/** Run `worker` across `items` with bounded concurrency, waiting for all active workers before rethrowing. */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const state: { failed: boolean } = { failed: false };
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (!state.failed && index < items.length) {
        const current = items[index];
        index += 1;
        if (current !== undefined) {
          try {
            await worker(current);
          } catch (error) {
            state.failed = true;
            throw error;
          }
        }
      }
    },
  );
  const results = await Promise.allSettled(runners);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}
