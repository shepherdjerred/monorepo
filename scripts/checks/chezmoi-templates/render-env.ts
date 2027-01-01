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

export type RenderEnv = {
  readonly workDir: string;
  readonly repoRoot: string;
  readonly env: Record<string, string>;
  readonly unsetEnv: string[];
};

export async function prepareRenderEnv(repoRoot: string): Promise<RenderEnv> {
  const workDir = await mkdtemp(path.join(tmpdir(), "chezmoi-templates-"));
  const p = (...parts: string[]) => path.join(workDir, ...parts);
  try {
    const dirs = [
      p("bin"),
      p("stub-repo/packages"),
      p("stub-repo/scripts/onepassword"),
      p("rendered"),
    ];
    await Promise.all(dirs.map((d) => mkdir(d, { recursive: true })));
    const fakeOp = p("bin/op");
    const fakeWrapper = p(
      "stub-repo/scripts/onepassword/with-service-account.sh",
    );
    await Promise.all([
      writeFile(fakeOp, "#!/bin/sh\nprintf '%s\\n' 'stub-secret-value'\n"),
      writeFile(fakeWrapper, '#!/bin/sh\nexec "$@"\n'),
      writeFile(p("chezmoi.toml"), ""),
    ]);
    await Promise.all([chmod(fakeOp, 0o755), chmod(fakeWrapper, 0o755)]);

    for (const pkg of ["dotfiles", "dotfiles-windows"]) {
      const targetDir = path.join(repoRoot, "packages", pkg);
      if (
        await lstat(targetDir).then(
          () => true,
          () => false,
        )
      ) {
        await symlink(targetDir, p("stub-repo/packages", pkg));
      }
    }
    const shellcheckRc = path.join(repoRoot, ".shellcheckrc");
    if (await Bun.file(shellcheckRc).exists()) {
      await copyFile(shellcheckRc, p("rendered/.shellcheckrc"));
    }
    const opSessions = Object.keys(Bun.env).filter((key) =>
      key.startsWith("OP_SESSION_"),
    );
    return {
      workDir,
      repoRoot,
      env: { PATH: `${p("bin")}:${Bun.env["PATH"] ?? ""}` },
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
