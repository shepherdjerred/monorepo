import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const REPOSITORY = "https://github.com/shepherdjerred/monorepo.git";
const TOOLCHAIN_FILES = [".mise.toml", "mise.lock"] as const;
/** Everything git and mise need, and no provider or Delivery credential. */
const ENVIRONMENT = [
  "PATH",
  "HOME",
  "TMPDIR",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "MISE_DATA_DIR",
  "MISE_SHARED_INSTALL_DIRS",
] as const;

async function output(
  argv: readonly string[],
  cwd: string,
  environment: Record<string, string>,
) {
  const child = Bun.spawn([...argv], {
    cwd,
    env: environment,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 5 * 60_000,
    windowsHide: true,
  });
  const stdout = await new Response(child.stdout).text();
  if ((await child.exited) !== 0)
    throw new Error(
      `Frozen OpenTofu toolchain is unavailable (${argv.slice(0, 2).join(" ")} failed)`,
    );
  return stdout;
}

/**
 * The OpenTofu binary the frozen source locked. A saved plan opens only in
 * the exact version that wrote it, while the recovery harness runs from a
 * newer source with its own pin.
 */
export async function frozenTofuBinary(
  sourceRevision: string,
  workspace: string,
): Promise<string> {
  const revision = z
    .string()
    .regex(/^[a-f0-9]{40}$/u)
    .parse(sourceRevision);
  const directory = path.join(workspace, "frozen-toolchain");
  const environment: Record<string, string> = {
    MISE_LOCKED: "1",
    MISE_TRUSTED_CONFIG_PATHS: directory,
  };
  for (const name of ENVIRONMENT) {
    const value = Bun.env[name];
    if (value !== undefined) environment[name] = value;
  }
  await mkdir(directory, { mode: 0o700 });
  const git = async (...args: string[]) =>
    await output(["git", ...args], directory, environment);
  await git("init", "--quiet");
  await git("remote", "add", "origin", REPOSITORY);
  await git(
    "fetch",
    "--quiet",
    "--no-tags",
    "--depth=1",
    "--filter=blob:none",
    "origin",
    revision,
  );
  for (const file of TOOLCHAIN_FILES)
    await Bun.write(
      path.join(directory, file),
      await git("show", `${revision}:${file}`),
    );
  const mise = async (...args: string[]) =>
    await output(["mise", ...args], directory, environment);
  await mise("install", "--yes", "opentofu");
  const paths = await mise("bin-paths", "opentofu");
  const [directoryPath, ...others] = paths.trim().split("\n");
  if (directoryPath === undefined || directoryPath === "" || others.length > 0)
    throw new Error("Frozen OpenTofu toolchain has no single binary path");
  return path.join(directoryPath, "tofu");
}
