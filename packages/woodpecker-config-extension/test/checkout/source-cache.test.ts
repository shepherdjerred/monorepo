import { afterEach, expect, test } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { parse } from "yaml";
import { git } from "#src/checkout/git.ts";
import { cloneTree } from "#src/checkout/clone-tree.ts";
import { checkoutSource } from "#src/checkout/snapshot.ts";
import {
  clearWorkspace,
  GOLDEN_MARKER,
  replaceTree,
} from "#src/checkout/golden.ts";
import {
  collectPreparedSeeds,
  publishPreparedSeed,
} from "#src/checkout/prepared.ts";
import {
  cacheSourceSteps,
  SOURCE_CACHE_PREPARATION_IMAGE,
} from "#src/pipeline/source-cache.ts";
import { emitWorkflow } from "#src/pipeline/emit.ts";
import { TEST_IDENTITY, testPipelineSteps } from "#test-identity";
const { join } = path;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ci-source-cache-test-"));
  roots.push(root);
  const repository = join(root, "origin");
  await mkdir(repository);
  await git(repository, ["init", "--quiet"]);
  await Bun.write(join(repository, "run.sh"), "#!/bin/sh\necho checked\n");
  await chmod(join(repository, "run.sh"), 0o755);
  await symlink("run.sh", join(repository, "link"));
  await git(repository, ["add", "run.sh", "link"]);
  await git(repository, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "fixture",
  ]);
  const commit = await git(repository, ["rev-parse", "HEAD"]);
  return {
    root,
    repository,
    commit,
    cache: join(root, "cache"),
    tier: "main" as const,
  };
}

test("checkout limits Git pack mappings without writing repository settings", async () => {
  const { repository } = await fixture();
  const config = Bun.file(join(repository, ".git", "config"));
  const before = await config.text();
  for (const [name, mib] of [
    ["core.packedGitWindowSize", 64],
    ["core.packedGitLimit", 512],
  ] as const) {
    expect(await git(repository, ["config", "--int", "--get", name])).toBe(
      String(mib * 1024 * 1024),
    );
  }
  expect(await config.text()).toBe(before);
});

test.each(["shared", "private"])(
  "an incremental %s-cache miss retains exact source integrity",
  async (destination) => {
    const input = await fixture();
    const first = join(input.root, "first");
    await mkdir(first);
    await checkoutSource({ ...input, workspace: first });
    await Bun.write(join(input.repository, "added.txt"), "second revision\n");
    await git(input.repository, ["add", "added.txt"]);
    await git(input.repository, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "next",
    ]);
    const commit = await git(input.repository, ["rev-parse", "HEAD"]);
    const second = join(input.root, "second");
    await mkdir(second);
    const cache =
      destination === "private"
        ? join(second, ".git", "ci-cold-source-cache")
        : input.cache;
    const result = await checkoutSource({
      ...input,
      cache,
      seedCache: input.cache,
      commit,
      workspace: second,
      incremental: true,
    });
    expect(result.seedSha).toBe(input.commit);
    expect(await git(second, ["rev-parse", "HEAD"])).toBe(commit);
    expect(await git(second, ["status", "--porcelain"])).toBe("");
    expect(await git(second, ["for-each-ref", "refs/heads/cache-seed"])).toBe(
      "",
    );
    await git(second, ["fsck", "--full"]);
    if (destination === "private") {
      const parent = join(
        input.cache,
        "v1",
        new Bun.CryptoHasher("sha256").update(input.repository).digest("hex"),
      );
      expect(await readdir(parent)).toEqual([input.commit]);
    }
    const third = join(input.root, "third");
    await mkdir(third);
    const warm = await checkoutSource({
      ...input,
      cache,
      commit,
      workspace: third,
      incremental: true,
    });
    expect(warm.cache).toBe("hit");
  },
);

test("prepared seeds keep dependencies private and apply source additions and deletions", async () => {
  const input = await fixture();
  await Bun.write(
    join(input.repository, "package.json"),
    '{"name":"fixture"}\n',
  );
  await git(input.repository, ["add", "package.json"]);
  await git(input.repository, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "manifest",
  ]);
  const source = await git(input.repository, ["rev-parse", "HEAD"]);
  const publisher = join(input.root, "publisher");
  await mkdir(publisher);
  await checkoutSource({ ...input, commit: source, workspace: publisher });
  await mkdir(join(publisher, "node_modules", "fixture"), { recursive: true });
  await Bun.write(
    join(publisher, "node_modules", "fixture", "index.js"),
    "export default 1;\n",
  );
  await symlink("fixture", join(publisher, "node_modules", "alias"));
  await Bun.write(join(publisher, "untracked-secret"), "must not be retained");
  const root = join(input.root, "seeds");
  const image = `fixture@sha256:${"a".repeat(64)}`;
  const interrupted = join(
    root,
    "v1",
    "verify",
    `${"a".repeat(64)}-${source}.tmp-${crypto.randomUUID()}`,
  );
  await mkdir(interrupted, { recursive: true });
  await Bun.write(join(interrupted, "unfinished"), "interrupted copy");
  const deferred = await publishPreparedSeed(publisher, root, "verify", {
    image,
    capacity: async () => ({ blocks: 100, bfree: 29 }),
  });
  expect(deferred.status).toBe("deferred");
  expect(await Bun.file(join(interrupted, "unfinished")).exists()).toBe(false);
  expect(
    await Bun.file(
      join(root, "indexes", "verify", `${deferred.manifest.fingerprint}.json`),
    ).exists(),
  ).toBe(false);
  const published = await publishPreparedSeed(publisher, root, "verify", {
    image,
    capacity: async () => ({ blocks: 100, bfree: 50 }),
  });
  expect(published.status).toBe("completed");
  const repeated = await publishPreparedSeed(publisher, root, "verify", {
    image,
    capacity: async () => {
      throw new Error(
        "Existing immutable generations need no space for another copy",
      );
    },
  });
  expect(repeated).toEqual(published);
  await git(input.repository, ["rm", "link", "run.sh"]);
  await Bun.write(join(input.repository, "added.txt"), "new source\n");
  await git(input.repository, ["add", "added.txt"]);
  await git(input.repository, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "source delta",
  ]);
  const commit = await git(input.repository, ["rev-parse", "HEAD"]);
  const workspace = join(input.root, "consumer");
  await mkdir(workspace);
  const result = await checkoutSource({
    ...input,
    commit,
    workspace,
    prepared: { root, profile: "verify", image },
  });
  expect(result.prepared).toEqual({ hit: true, sourceSha: source });
  expect(await Bun.file(join(workspace, "run.sh")).exists()).toBe(false);
  expect(await Bun.file(join(workspace, "untracked-secret")).exists()).toBe(
    false,
  );
  expect(await Bun.file(join(workspace, "added.txt")).text()).toBe(
    "new source\n",
  );
  const dependency = join(workspace, "node_modules", "fixture", "index.js");
  expect(await Bun.file(dependency).text()).toContain("default 1");
  await Bun.write(dependency, "private mutation\n");
  expect(
    await Bun.file(
      join(publisher, "node_modules", "fixture", "index.js"),
    ).text(),
  ).toContain("default 1");
  expect(await git(workspace, ["diff", "HEAD"])).toBe("");
});

test("publication and republication retain the active seed despite newer directory times", async () => {
  const input = await fixture();
  const root = join(input.root, "seeds");
  const publish = (digest: string) =>
    publishPreparedSeed(input.repository, root, "browser", {
      image: `fixture@sha256:${digest.repeat(64)}`,
      capacity: async () => ({ blocks: 100, bfree: 50 }),
    });
  const directory = (manifest: { fingerprint: string; sourceSha: string }) =>
    join(
      root,
      "v1",
      "browser",
      `${manifest.fingerprint}-${manifest.sourceSha}`,
    );
  const first = await publish("a");
  const second = await publish("b");
  const future = new Date(Date.now() + 60_000);
  for (const seed of [first, second]) {
    await utimes(directory(seed.manifest), future, future);
  }
  const third = await publish("c");
  expect(third.status).toBe("completed");
  expect(
    await Bun.file(join(directory(third.manifest), "manifest.json")).exists(),
  ).toBe(true);
  expect(await readdir(join(root, "v1", "browser"))).toHaveLength(2);
  // Reintroduce an older immutable generation to exercise the existing-seed path.
  await mkdir(directory(first.manifest), { recursive: true });
  await Bun.write(
    join(directory(first.manifest), "manifest.json"),
    JSON.stringify(first.manifest),
  );
  await mkdir(directory(second.manifest), { recursive: true });
  await Bun.write(
    join(directory(second.manifest), "manifest.json"),
    JSON.stringify(second.manifest),
  );
  for (const seed of [first, second]) {
    await utimes(directory(seed.manifest), future, future);
  }
  expect(await publish("c")).toEqual(third);
  expect(await readdir(join(root, "v1", "browser"))).toHaveLength(2);
  const index = join(
    root,
    "indexes",
    "browser",
    `${third.manifest.fingerprint}.json`,
  );
  expect(await Bun.file(index).json()).toEqual(third.manifest);
  expect(
    await Bun.file(join(directory(third.manifest), "manifest.json")).exists(),
  ).toBe(true);
  // Subsequent ordinary collection should also consider republication recent.
  const past = new Date(0);
  for (const seed of [first, second]) {
    if (
      await Bun.file(join(directory(seed.manifest), "manifest.json")).exists()
    )
      await utimes(directory(seed.manifest), past, past);
  }
  await collectPreparedSeeds(root);
  expect(await Bun.file(index).exists()).toBe(true);
});

test("cold and warm checkouts retain full trees, Git history, symlinks and modes", async () => {
  const input = await fixture();
  const outputs = [];
  for (const name of ["cold", "warm"]) {
    const workspace = join(input.root, name);
    await mkdir(workspace);
    outputs.push(await checkoutSource({ ...input, workspace }));
    expect(await git(workspace, ["rev-parse", "HEAD"])).toBe(input.commit);
    expect(await git(workspace, ["remote", "get-url", "origin"])).toBe(
      input.repository,
    );
    expect(await readlink(join(workspace, "link"))).toBe("run.sh");
    const scriptInfo = await stat(join(workspace, "run.sh"));
    expect(scriptInfo.mode & 0o111).toBe(0o111);
    expect(await git(workspace, ["status", "--porcelain"])).toBe("");
    await git(workspace, ["fetch", "--deepen=10", "origin"]);
  }
  expect(outputs.map((output) => output.cache)).toEqual(["miss", "hit"]);
  expect(outputs[0]?.downloadedObjectBytes).toBeGreaterThan(0);
  expect(outputs[1]?.downloadedObjectBytes).toBe(0);
  const object = join(
    ".git/objects",
    input.commit.slice(0, 2),
    input.commit.slice(2),
  );
  const coldObject = await stat(join(input.root, "cold", object));
  const warmObject = await stat(join(input.root, "warm", object));
  expect(coldObject.ino).not.toBe(warmObject.ino);
});

test("cache identity corruption fails visibly instead of silently fetching again", async () => {
  const input = await fixture();
  const cold = join(input.root, "cold");
  await mkdir(cold);
  await checkoutSource({ ...input, workspace: cold });
  const [repo] = await readdir(join(input.cache, "v1"));
  if (repo === undefined) throw new Error("Expected cache repository");
  const snapshot = join(input.cache, "v1", repo, input.commit);
  const contents = await readdir(snapshot);
  expect(contents.toSorted()).toEqual(["manifest.json", "objects", "shallow"]);
  const manifest = await Bun.file(join(snapshot, "manifest.json")).json();
  await Bun.write(
    join(snapshot, "manifest.json"),
    JSON.stringify({ ...manifest, tree: "f".repeat(40) }),
  );
  const warm = join(input.root, "warm");
  await mkdir(warm);
  await expect(checkoutSource({ ...input, workspace: warm })).rejects.toThrow(
    "tree mismatch",
  );
});

test("a warm checkout is complete without access to its origin", async () => {
  const input = await fixture();
  const cold = join(input.root, "cold");
  await mkdir(cold);
  await checkoutSource({ ...input, workspace: cold });
  await rename(input.repository, join(input.root, "unavailable-origin"));
  const warm = join(input.root, "warm");
  await mkdir(warm);
  const result = await checkoutSource({ ...input, workspace: warm });
  expect(result.cache).toBe("hit");
  expect(result.downloadedObjectBytes).toBe(0);
  expect(await git(warm, ["rev-parse", "HEAD"])).toBe(input.commit);
  expect(await Bun.file(join(warm, "run.sh")).text()).toBe(
    "#!/bin/sh\necho checked\n",
  );
  await git(warm, ["fsck", "--full"]);
});

test("workspace edits and Git object corruption cannot alter a later checkout", async () => {
  const input = await fixture();
  const cold = join(input.root, "cold");
  await mkdir(cold);
  await checkoutSource({ ...input, workspace: cold });
  await Bun.write(join(cold, "run.sh"), "locally changed\n");
  const localObject = join(
    cold,
    ".git",
    "objects",
    input.commit.slice(0, 2),
    input.commit.slice(2),
  );
  await chmod(localObject, 0o600);
  await Bun.write(localObject, "corrupt local object");
  await git(cold, ["config", "user.name", "Local checkout only"]);
  const warm = join(input.root, "warm");
  await mkdir(warm);
  const result = await checkoutSource({ ...input, workspace: warm });
  expect(result.cache).toBe("hit");
  expect(await Bun.file(join(warm, "run.sh")).text()).toBe(
    "#!/bin/sh\necho checked\n",
  );
  expect(await Bun.file(join(warm, ".git", "config")).text()).not.toContain(
    "Local checkout only",
  );
  expect(await git(warm, ["status", "--porcelain"])).toBe("");
  await git(warm, ["fsck", "--full"]);
});

test("refusing an existing checkout preserves its dirty worktree", async () => {
  const input = await fixture();
  const workspace = join(input.root, "workspace");
  await mkdir(workspace);
  await checkoutSource({ ...input, workspace });
  await Bun.write(join(workspace, "run.sh"), "uncommitted work\n");
  await expect(checkoutSource({ ...input, workspace })).rejects.toThrow(
    "already has Git metadata",
  );
  expect(await Bun.file(join(workspace, "run.sh")).text()).toBe(
    "uncommitted work\n",
  );
  expect(await git(workspace, ["rev-parse", "HEAD"])).toBe(input.commit);
});

test("unapproved work and local jobs cannot mount caches; trusted jobs mount only in clone", () => {
  const steps = testPipelineSteps();
  const image = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"a".repeat(64)}`;
  expect(
    cacheSourceSteps(steps, {
      enabled: true,
      credentialless: true,
      trustDomain: "pull-request",
      main: false,
      image,
    }),
  ).toEqual(steps);
  expect(
    cacheSourceSteps(steps, {
      enabled: false,
      credentialless: false,
      trustDomain: "pull-request",
      main: false,
      image,
    }),
  ).toEqual(steps);
  // Owner pull requests share main's claim but publish under the lower
  // proposal ceiling; Renovate and every other proposal stay on the PR claim.
  for (const [trustDomain, main, claim, tier] of [
    ["trusted", true, "main", "main"],
    ["trusted", false, "main", "proposal"],
    ["pull-request", false, "pr", "proposal"],
  ] as const) {
    const cached = cacheSourceSteps(steps, {
      enabled: true,
      credentialless: false,
      trustDomain,
      main,
      image,
    });
    const verify = cached.find((step) => step.key === "verify");
    if (verify === undefined) throw new Error("Missing verify fixture");
    const config = z
      .object({
        clone: z.array(
          z.object({
            name: z.string(),
            image: z.string(),
            volumes: z.array(z.string()).optional(),
            commands: z.array(z.string()),
            environment: z.record(z.string(), z.string()).optional(),
            backend_options: z.object({
              kubernetes: z.object({
                securityContext: z.record(z.string(), z.unknown()),
              }),
            }),
          }),
        ),
        steps: z.array(z.object({ volumes: z.array(z.string()).optional() })),
      })
      .parse(parse(emitWorkflow(verify, TEST_IDENTITY)));
    const prepare = config.clone[0];
    const clone = config.clone[1];
    const finalize = config.clone[2];
    if (finalize === undefined) throw new Error("Missing clone finalizer");
    expect(config.clone).toHaveLength(3);
    expect(prepare?.name).toBe("prepare-clone");
    expect(prepare?.image).toBe(SOURCE_CACHE_PREPARATION_IMAGE);
    expect(prepare?.image).toMatch(/^busybox:.*@sha256:[a-f\d]{64}$/u);
    expect(prepare?.commands).toEqual([
      "chown 1000:1000 . /woodpecker/source-cache /woodpecker/source-control",
      "if [ -e .ci-golden ]; then chown -R 1000:1000 .git; fi",
    ]);
    expect(prepare?.backend_options.kubernetes.securityContext).toEqual({
      allowPrivilegeEscalation: false,
    });
    expect(clone?.name).toBe("clone");
    expect(clone?.image).toBe(image);
    expect(clone?.backend_options.kubernetes.securityContext).toEqual({
      runAsUser: 1000,
      runAsGroup: 1000,
      runAsNonRoot: true,
      fsGroup: 1000,
      fsGroupChangePolicy: "OnRootMismatch",
      allowPrivilegeEscalation: false,
    });
    expect(clone?.volumes).toContain(
      `woodpecker-source-${claim}:/woodpecker/source-cache`,
    );
    expect(clone?.environment?.["CI_SOURCE_CACHE_TIER"]).toBe(tier);
    expect(prepare?.volumes).toEqual(clone?.volumes);
    expect(finalize.name).toBe("finalize-clone");
    expect(finalize.image).toBe(SOURCE_CACHE_PREPARATION_IMAGE);
    expect(finalize.volumes).toBeUndefined();
    expect(finalize.commands).toEqual([
      "test -d .git",
      "test ! -L .git",
      "chown 0:0 . .git",
    ]);
    expect(finalize.backend_options.kubernetes.securityContext).toEqual({
      runAsUser: 0,
      runAsGroup: 0,
      allowPrivilegeEscalation: false,
    });
    expect(clone?.commands.join("\n")).toContain("flock -s");
    expect(
      config.steps
        .flatMap((step) => step.volumes ?? [])
        .some((volume) => volume.includes("source-")),
    ).toBe(false);
  }
});

test("cloning over read-only destination files replaces them", async () => {
  const root = await mkdtemp(join(tmpdir(), "ci-clone-tree-test-"));
  roots.push(root);
  const source = join(root, "source");
  const destination = join(root, "destination");
  await Bun.write(join(source, "pack", "pack-a.pack"), "from cache\n");
  await Bun.write(join(destination, "pack", "pack-a.pack"), "from golden\n");
  await Bun.write(join(destination, "pack", "pack-b.pack"), "kept\n");
  await chmod(join(destination, "pack", "pack-a.pack"), 0o444);
  await cloneTree(source, destination);
  expect(await Bun.file(join(destination, "pack", "pack-a.pack")).text()).toBe(
    "from cache\n",
  );
  expect(await Bun.file(join(destination, "pack", "pack-b.pack")).text()).toBe(
    "kept\n",
  );
});

/** A workspace as the golden publisher leaves it, cloned as ZFS would. */
async function goldenClone(input: Awaited<ReturnType<typeof fixture>>) {
  const golden = join(input.root, "golden");
  await mkdir(golden);
  await checkoutSource({ ...input, workspace: golden });
  await Bun.write(join(golden, "node_modules", "dep", "index.js"), "dep\n");
  await Bun.write(
    join(golden, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit: input.commit }),
  );
  const clone = join(input.root, "clone");
  const copy = Bun.spawn(["cp", "-a", golden, clone], { windowsHide: true });
  expect(await copy.exited).toBe(0);
  return clone;
}

async function nextCommit(repository: string) {
  await Bun.write(join(repository, "added.txt"), "second revision\n");
  await git(repository, ["rm", "-q", "link"]);
  await git(repository, ["add", "added.txt"]);
  await git(repository, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "next",
  ]);
  return git(repository, ["rev-parse", "HEAD"]);
}

test.each(["miss", "hit"])(
  "a golden clone moves to the requested commit on a cache %s, writing only the difference",
  async (cache) => {
    const input = await fixture();
    const clone = await goldenClone(input);
    const commit = await nextCommit(input.repository);
    if (cache === "hit") {
      const warmer = join(input.root, "warmer");
      await mkdir(warmer);
      await checkoutSource({ ...input, commit, workspace: warmer });
    }
    const before = await stat(join(clone, "run.sh"));
    const result = await checkoutSource({ ...input, commit, workspace: clone });
    expect(result).toMatchObject({ cache, goldenSha: input.commit });
    expect(await git(clone, ["rev-parse", "HEAD"])).toBe(commit);
    expect(
      await git(clone, ["status", "--porcelain", "--untracked-files=no"]),
    ).toBe("");
    expect(await Bun.file(join(clone, "added.txt")).text()).toBe(
      "second revision\n",
    );
    expect(await Bun.file(join(clone, "link")).exists()).toBe(false);
    // The index survives the clone, so an unchanged file is not rewritten.
    const after = await stat(join(clone, "run.sh"));
    expect(after.ino).toBe(before.ino);
    // Dependencies come from the golden install; the marker is consumed.
    expect(
      await Bun.file(join(clone, "node_modules", "dep", "index.js")).text(),
    ).toBe("dep\n");
    expect(await Bun.file(join(clone, GOLDEN_MARKER)).exists()).toBe(false);
    const shallow = await Bun.file(join(clone, ".git", "shallow")).text();
    expect(shallow).toContain(commit);
    await git(clone, ["fsck", "--full"]);
  },
);

test("a golden clone of another repository is refused", async () => {
  const input = await fixture();
  const clone = await goldenClone(input);
  await git(clone, [
    "remote",
    "set-url",
    "origin",
    "https://example.invalid/other.git",
  ]);
  await expect(checkoutSource({ ...input, workspace: clone })).rejects.toThrow(
    "Golden workspace remote differs",
  );
});

test("clearing a golden clone leaves an empty workspace", async () => {
  const input = await fixture();
  const clone = await goldenClone(input);
  await clearWorkspace(clone);
  expect(await readdir(clone)).toEqual([]);
  const result = await checkoutSource({ ...input, workspace: clone });
  expect(result.goldenSha).toBeNull();
});

test.each([
  ["replaces the previous tree whole", ["monorepo"]],
  ["needs no previous tree", []],
  [
    "discards a tree retired by an interrupted publication",
    ["monorepo", "monorepo.retired"],
  ],
])("golden publication %s", async (_case, existing) => {
  const root = await mkdtemp(join(tmpdir(), "ci-golden-test-"));
  roots.push(root);
  for (const name of existing) await Bun.write(join(root, name, name), name);
  await Bun.write(join(root, "monorepo.staging", "new"), "new");

  await replaceTree(join(root, "monorepo.staging"), join(root, "monorepo"));

  expect(await readdir(join(root, "monorepo"))).toEqual(["new"]);
  expect(await readdir(root)).toEqual(["monorepo"]);
});
