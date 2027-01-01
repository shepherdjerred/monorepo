import { createHash } from "node:crypto";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { MC_RUNTIME_DIR } from "#src/node/gates/mc-host-env.ts";

type Run = (
  cmd: readonly string[],
  options?: { readonly cwd?: string; readonly stdin?: string },
) => Promise<string>;

/** The code behind everything the guard runs. */
const ENTRY_POINTS = [
  "packages/iris-daemon/src/cli/iris-guard.ts",
  "packages/mc-harness/src/daemon/main.ts",
  "packages/toolkit/src/handlers/mc.ts",
  "packages/toolkit/src/handlers/discord.ts",
  "packages/toolkit/src/commands/ha/handler.ts",
  "packages/toolkit/src/lib/credentials.ts",
  "packages/ops-clients/src/storm-forum/cli.ts",
];

const INSTALLED = "/usr/local/libexec/iris-guard/current";
const STAGED = ".iris/app/iris-guard.tar.staged";

/** Homebrew's copy belongs to Iris's own user, who could replace it. */
function findKubectl(): string {
  const kubectl = Bun.which("kubectl");
  if (kubectl === null) throw new Error("Deploying the guard needs kubectl");
  return kubectl;
}

/**
 * Hashes every file that ends up in the guard's programs, npm packages
 * included. A deploy that changes none of them needs no approval.
 */
export async function guardVersion(repoRoot: string): Promise<string> {
  const { metafile } = await Bun.build({
    entrypoints: ENTRY_POINTS.map((entry) => path.join(repoRoot, entry)),
    root: repoRoot,
    target: "bun",
    metafile: true,
    // Optional native add-ons of discord.js, which the toolkit build skips too.
    external: ["zlib-sync", "bufferutil", "utf-8-validate"],
  });
  if (metafile === undefined) throw new Error("The guard's files are unknown");
  const files = Object.keys(metafile.inputs)
    .map((file) => path.resolve(file))
    .toSorted((a, b) => a.localeCompare(b, "en"));
  const hash = createHash("sha256").update(Bun.version);
  for (const file of [...files, import.meta.path, findKubectl()]) {
    hash.update(`\0${path.relative(repoRoot, file)}\0`);
    hash.update(await readFile(file));
  }
  return hash.digest("hex");
}

/** Lays out a release: the guard and every program it runs. */
async function packRelease(options: {
  readonly repoRoot: string;
  readonly version: string;
  readonly run: Run;
}): Promise<string> {
  const { repoRoot, version, run } = options;
  const dist = path.join(repoRoot, "packages", "iris-daemon", "dist");
  const root = path.join(dist, "guard-release");
  const bin = path.join(root, "app", "bin");
  const daemon = path.join(
    root,
    "app",
    MC_RUNTIME_DIR,
    "packages/mc-harness/src/daemon",
  );
  await rm(root, { recursive: true, force: true });
  await mkdir(bin, { recursive: true });
  await mkdir(daemon, { recursive: true });
  await cp(path.join(dist, "bin", "iris-guard"), path.join(root, "iris-guard"));
  await cp(
    path.join(repoRoot, "packages/toolkit/dist/toolkit"),
    path.join(root, "app", "toolkit"),
  );
  await cp(
    path.join(repoRoot, "packages/mc-harness/dist/daemon/main.js"),
    path.join(daemon, "main.ts"),
  );
  await cp(findKubectl(), path.join(bin, "kubectl"), { dereference: true });
  // toolkit starts the mc daemon with `bun`. A compiled program can act as it.
  const bun = path.join(bin, "bun");
  await writeFile(
    bun,
    `#!/bin/sh\nBUN_BE_BUN=1 exec ${INSTALLED}/iris-guard "$@"\n`,
  );
  await chmod(bun, 0o755);
  await writeFile(path.join(root, "VERSION"), `${version}\n`);
  const archive = path.join(dist, "iris-guard.tar");
  await run([
    "/usr/bin/tar",
    "--no-mac-metadata",
    "--uid=0",
    "--gid=0",
    "-cf",
    archive,
    "-C",
    root,
    "iris-guard",
    "app",
    "VERSION",
  ]);
  return archive;
}

/**
 * Leaves a new guard for the vault to install. Iris asks for a passkey when it
 * starts. Call after signing, with everything built.
 */
export async function stageGuard(options: {
  readonly repoRoot: string;
  readonly remoteHost: string;
  readonly remoteHome: string;
  readonly run: Run;
}): Promise<void> {
  const { repoRoot, remoteHost, remoteHome, run } = options;
  const version = await guardVersion(repoRoot);
  const installed = await run(
    ["ssh", "-o", "BatchMode=yes", remoteHost, "bash", "-s"],
    {
      stdin: `if [ -e ${INSTALLED} ]; then cat ${INSTALLED}/VERSION; else echo MISSING; fi\n`,
    },
  );
  await run([
    "rsync",
    "-az",
    path.join(import.meta.dir, "install-iris-guard.sh"),
    `${remoteHost}:~/.iris/app/install-iris-guard.sh`,
  ]);
  if (installed.trim() === version) {
    process.stderr.write("iris-guard already up to date.\n");
    return;
  }
  const archive = await packRelease({ repoRoot, version, run });
  await run(["rsync", "-az", archive, `${remoteHost}:~/${STAGED}`]);
  process.stderr.write(
    installed.trim() === "MISSING"
      ? `\n[ACTION REQUIRED — One-time iris-guard install on ${remoteHost}, after any iris-vault upgrade]\n` +
          `  ssh -t ${remoteHost} "sudo bash ${remoteHome}/.iris/app/install-iris-guard.sh"\n\n`
      : "Iris asks for a passkey to update iris-guard when it starts.\n",
  );
}
