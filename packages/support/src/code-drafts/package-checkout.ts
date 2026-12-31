import { mkdir, mkdtemp, rename } from "node:fs/promises";
import path from "node:path";
import {
  isProductSource,
  productSourceRoots,
  sparseSourcePatterns,
} from "./source-scope.ts";

const monorepo = "https://github.com/shepherdjerred/monorepo.git";
const objectHash = /^[a-f0-9]{40}$/u;

function gitBuffer(
  checkout: string,
  args: string[],
  stdin?: Blob,
  objectDirectory?: string,
): Uint8Array<ArrayBuffer> {
  const result = Bun.spawnSync(["git", "--no-pager", "-C", checkout, ...args], {
    windowsHide: true,
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      PATH: Bun.env["PATH"],
      HOME: "/tmp",
      GIT_LFS_SKIP_SMUDGE: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...(objectDirectory === undefined
        ? {}
        : { GIT_OBJECT_DIRECTORY: objectDirectory }),
    },
  });
  if (!result.success) {
    throw new Error(
      `Checkout ${args[0] ?? "command"} failed: ${new TextDecoder().decode(result.stderr).trim().slice(0, 500)}`,
    );
  }
  return Uint8Array.from(result.stdout);
}

function git(checkout: string, args: string[], stdin?: string): string {
  return new TextDecoder().decode(
    gitBuffer(
      checkout,
      args,
      stdin === undefined ? undefined : new Blob([stdin]),
    ),
  );
}

function sourceBlobIds(checkout: string, revision: string): Set<string> {
  const sources = git(checkout, [
    "ls-tree",
    "-r",
    "-z",
    revision,
    "--",
    ...productSourceRoots(),
  ]);
  return new Set(
    sources.split("\0").flatMap((entry) => {
      const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(entry);
      return match?.[1] === undefined ||
        match[2] === undefined ||
        !isProductSource(match[2])
        ? []
        : [match[1]];
    }),
  );
}

function localObjects(checkout: string) {
  return git(checkout, [
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objectname) %(objecttype)",
  ])
    .split("\n")
    .flatMap((entry) => {
      const match = /^([a-f0-9]{40}) (blob|tree|commit|tag)$/u.exec(entry);
      return match?.[1] === undefined
        ? []
        : [{ id: match[1], blob: match[2] === "blob" }];
    });
}

async function sealPackagedSource(
  checkout: string,
  revision: string,
): Promise<void> {
  const allowed = sourceBlobIds(checkout, revision);
  const objects = localObjects(checkout);
  const ids = new Set(objects.map(({ id }) => id));
  if (allowed.size === 0 || !allowed.isSubsetOf(ids)) {
    throw new Error("Sparse checkout is missing required product source");
  }
  const requested =
    objects
      .filter(({ blob, id }) => !blob || allowed.has(id))
      .map(({ id }) => id)
      .join("\n") + "\n";
  const pack = gitBuffer(
    checkout,
    ["pack-objects", "--stdout", "--no-reuse-delta", "--no-reuse-object"],
    new Blob([requested]),
  );
  const tmp = await mkdtemp(path.join(checkout, "..", "support-objects-"));
  const objectsPath = path.join(checkout, ".git", "objects");
  const sealed = path.join(tmp, "sealed");
  await mkdir(path.join(sealed, "pack"), { recursive: true });
  gitBuffer(
    checkout,
    ["index-pack", "--stdin", "--promisor"],
    new Blob([pack]),
    sealed,
  );
  await rename(objectsPath, path.join(tmp, "unsealed"));
  await rename(sealed, objectsPath);
  const packaged = new Set(
    localObjects(checkout).flatMap(({ blob, id }) => (blob ? [id] : [])),
  );
  if (!allowed.isSubsetOf(packaged) || !packaged.isSubsetOf(allowed)) {
    throw new Error(
      "Sealed Git objects differ from the product source allowlist",
    );
  }
  await Bun.write(
    Bun.stdout,
    `Packaged ${String(packaged.size)} product source blobs at ${revision}\n`,
  );
}

const [checkout, revision] = Bun.argv.slice(2);
if (
  checkout === undefined ||
  revision === undefined ||
  !objectHash.test(revision)
) {
  throw new Error("A checkout directory and full build commit are required");
}
await mkdir(checkout, { recursive: true });
git(checkout, ["init", "-q"]);
git(checkout, ["remote", "add", "origin", monorepo]);
git(checkout, ["config", "remote.origin.promisor", "true"]);
git(checkout, ["config", "remote.origin.partialclonefilter", "blob:none"]);
git(checkout, [
  "fetch",
  "--no-tags",
  "--depth=1",
  "--filter=blob:none",
  "origin",
  revision,
]);
git(
  checkout,
  ["sparse-checkout", "set", "--no-cone", "--stdin"],
  sparseSourcePatterns(),
);
git(checkout, ["checkout", "--quiet", "--detach", revision]);
if (
  git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]).trim() !== revision
) {
  throw new Error("Support checkout does not match the image build commit");
}
await sealPackagedSource(checkout, revision);
git(checkout, ["remote", "remove", "origin"]);
