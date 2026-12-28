import {
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import nodePath from "node:path";
import { cloneTree } from "./clone-tree.ts";
import { dropCommitGraph, objectBytes, restoreObjects } from "./restore.ts";
import { useCompactGolden } from "./use-compact-golden.ts";
import { CommitSchema, SnapshotSchema, git, verifyObjects } from "./git.ts";
import {
  clearWorkspace,
  GOLDEN_MARKER,
  goldenMarker,
  type GoldenMarker,
} from "./golden.ts";
import { restorePreparedSeed, restoreGradleSeed } from "./prepared.ts";
import {
  ceilingBytes,
  claimCapacity,
  releaseReservation,
  reserveSnapshot,
  resizeReservation,
  surveySnapshots,
  type SourceCacheTier,
} from "./admission.ts";
const { join } = nodePath;

async function optionalDirectory(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Invalid source snapshot directory");
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

export type CheckoutInput = {
  readonly workspace: string;
  readonly repository: string;
  readonly commit: string;
  /** The caller holds a shared GC lock and takes a commit lock for publication. */
  readonly cache: string;
  /** Without a writer lock, a shared cache may only serve an existing snapshot. */
  readonly readOnlyCache?: boolean;
  readonly seedCache?: string;
  readonly incremental?: boolean;
  readonly compact?: boolean;
  readonly gradle?: { root: string; image: string };
  readonly prepared?: {
    root: string;
    profile: "verify" | "browser";
    image: string;
  };
  /** Whose checkout this is; decides how much of the claim a miss may fill. */
  readonly tier: SourceCacheTier;
  /** The claim's capacity in bytes; measured from the cache root if omitted. */
  readonly capacity?: number;
  /** Frees the caller's commit lock once this miss will not publish. */
  readonly releaseCommitLock?: () => void;
};

async function latestSeed(
  parent: string,
  excluded?: string,
): Promise<string | undefined> {
  const entries = await readdir(parent, { withFileTypes: true });
  const candidates = await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          /^[a-f\d]{40}$/u.test(entry.name) &&
          entry.name !== excluded,
      )
      .map(async (entry) => {
        const info = await stat(join(parent, entry.name));
        return { commit: entry.name, touched: info.mtimeMs };
      }),
  );
  const ordered = candidates.toSorted(
    (a, b) => b.touched - a.touched || a.commit.localeCompare(b.commit),
  );
  return ordered[0]?.commit;
}

async function seedObjects(
  input: CheckoutInput,
  parent: string,
  key: string,
  commit: string,
) {
  if (input.incremental !== true)
    return { seedSha: undefined, initialBytes: 0 };
  const seedParent =
    input.seedCache === undefined ? parent : join(input.seedCache, "v1", key);
  await mkdir(seedParent, { recursive: true });
  const seedSha = await latestSeed(seedParent, commit);
  if (seedSha === undefined) return { seedSha, initialBytes: 0 };
  const snapshot = join(seedParent, seedSha);
  const manifest = SnapshotSchema.parse(
    await Bun.file(join(snapshot, "manifest.json")).json(),
  );
  if (manifest.commit !== seedSha || manifest.repository !== input.repository)
    throw new Error("Source cache identity mismatch");
  // Stop successive generations accumulating every prior PR's objects.
  // Above this bound a fresh fetch starts a new chain; normal GC retains its
  // existing 8 GiB target for the complete shared source cache.
  if (manifest.objectBytes > 2 * 1024 ** 3)
    return { seedSha: undefined, initialBytes: 0 };
  const seed = await restoreObjects(snapshot, input.workspace, {
    repository: input.repository,
    commit: seedSha,
  });
  await git(input.workspace, ["update-ref", "refs/heads/cache-seed", seedSha]);
  return { seedSha, initialBytes: seed.objectBytes };
}

/**
 * A workflow starts empty or as a golden clone; any other existing checkout
 * is refused, never reset. Prepared seeds restore into an empty workspace, so
 * they clear a clone first: deleting its files writes nothing to the pool.
 */
async function prepareWorkspace(
  input: CheckoutInput,
): Promise<GoldenMarker | undefined> {
  const golden = await goldenMarker(input.workspace);
  if (golden !== undefined && input.prepared === undefined) {
    const remote = await git(input.workspace, [
      "config",
      "--get",
      "remote.origin.url",
    ]);
    if (remote !== input.repository)
      throw new Error(
        "Golden workspace remote differs from the requested source",
      );
    return golden;
  }
  if (golden !== undefined) await clearWorkspace(input.workspace);
  if (await optionalDirectory(join(input.workspace, ".git")))
    throw new Error("Source checkout workspace already has Git metadata");
  await git(input.workspace, ["init", "--quiet"]);
  await git(input.workspace, ["remote", "add", "origin", input.repository]);
  return;
}

/**
 * A golden clone already holds a recent main commit's objects, which a
 * depth-one fetch negotiates against like an incremental seed.
 */
async function goldenObjects(workspace: string) {
  return {
    seedSha: undefined,
    initialBytes: await objectBytes(join(workspace, ".git", "objects")),
  };
}

/** Copy the workspace's verified objects into a reserved snapshot, then publish it. */
async function publishSnapshot(
  input: CheckoutInput,
  temporary: string,
  snapshot: string,
  identity: { commit: string; tree: string; objectBytes: number },
) {
  await cloneTree(
    join(input.workspace, ".git", "objects"),
    join(temporary, "objects"),
  );
  // Seed objects may have their own shallow boundaries. Preserve all of them
  // so later integrity checks do not interpret missing ancestors as damage.
  const shallow = Bun.file(join(input.workspace, ".git", "shallow"));
  await Bun.write(
    join(temporary, "shallow"),
    (await shallow.exists()) ? await shallow.text() : `${identity.commit}\n`,
  );
  await Bun.write(
    join(temporary, "manifest.json"),
    JSON.stringify({ version: 1, repository: input.repository, ...identity }),
  );
  await releaseReservation(temporary);
  await rename(temporary, snapshot);
}

/** Eager fetch and full integrity check for every store, including compact ones. */
async function fetchExact(
  workspace: string,
  commit: string,
  initialBytes: number,
) {
  const downloadStarted = performance.now();
  await git(workspace, [
    "fetch",
    "--no-tags",
    "--depth=1",
    "--no-filter",
    "origin",
    `+${commit}:`,
  ]);
  const downloadMs = performance.now() - downloadStarted;
  const tree = await verifyObjects(workspace, commit);
  const storedBytes = await objectBytes(join(workspace, ".git", "objects"));
  return {
    tree,
    downloadMs,
    storedBytes,
    fetchedBytes: Math.max(0, storedBytes - initialBytes),
  };
}

/**
 * Fetch a missed commit and publish its snapshot if the claim's ceiling
 * admits it. The reservation is made before the fetch, sized like the largest
 * snapshot, so a refused miss frees the commit lock at once and the commit's
 * other workflows fetch alongside it rather than one after another.
 */
async function fetchSnapshot(
  input: CheckoutInput,
  target: {
    parent: string;
    snapshot: string;
    commit: string;
    initialBytes: number;
  },
) {
  const { parent, commit } = target;
  const ceiling = ceilingBytes(
    input.tier,
    input.capacity ?? (await claimCapacity(parent)),
  );
  const survey = await surveySnapshots(parent, 0);
  let temporary = await reserveSnapshot({
    parent,
    commit,
    bytes: Math.max(survey.largest, target.initialBytes),
    ceiling,
  });
  if (temporary === undefined) input.releaseCommitLock?.();
  try {
    const result = await fetchExact(
      input.workspace,
      commit,
      target.initialBytes,
    );
    const { storedBytes, tree } = result;
    if (
      temporary !== undefined &&
      !(await resizeReservation({
        parent,
        temporary,
        bytes: storedBytes,
        ceiling,
      }))
    ) {
      temporary = undefined;
      input.releaseCommitLock?.();
    }
    if (temporary !== undefined)
      await publishSnapshot(input, temporary, target.snapshot, {
        commit,
        tree,
        objectBytes: storedBytes,
      });
    return {
      ...result,
      published: temporary !== undefined,
    };
  } catch (error) {
    if (temporary !== undefined)
      await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

/** Keep the seed's shallow boundary private. No shared cache lookup or write. */
async function fetchCompact(
  input: CheckoutInput,
  base: string,
  commit: string,
) {
  input.releaseCommitLock?.();
  await useCompactGolden(input.workspace, input.repository, base);
  const { initialBytes } = await goldenObjects(input.workspace);
  await git(input.workspace, ["update-ref", "--no-deref", "HEAD", base]);
  // A detached HEAD alone is not a named negotiation tip.
  await git(input.workspace, ["update-ref", "refs/heads/cache-seed", base]);
  const result = await fetchExact(input.workspace, commit, initialBytes);
  await git(input.workspace, ["update-ref", "-d", "refs/heads/cache-seed"]);
  return result;
}

async function sourceObjects(
  input: CheckoutInput,
  commit: string,
  golden: GoldenMarker | undefined,
) {
  if (input.compact === true && golden?.compact === true) {
    const fetched = await fetchCompact(input, golden.commit, commit);
    return {
      ...fetched,
      compact: true,
      hit: false,
      published: false,
      seedSha: undefined,
      snapshot: undefined,
    };
  }
  const key = new Bun.CryptoHasher("sha256")
    .update(input.repository)
    .digest("hex");
  const parent = join(input.cache, "v1", key);
  const snapshot = join(parent, commit);
  // A golden clone has full history and its graph; this checkout makes it
  // shallow, so neither the fetch nor a published snapshot may keep the graph.
  if (golden !== undefined) await dropCommitGraph(input.workspace);
  if (await optionalDirectory(snapshot)) {
    const restored = await restoreObjects(
      snapshot,
      input.workspace,
      { repository: input.repository, commit },
      golden !== undefined,
    );
    return {
      tree: restored.tree,
      downloadMs: 0,
      fetchedBytes: 0,
      compact: false,
      hit: true,
      published: false,
      seedSha: undefined,
      snapshot,
    };
  }
  if (input.readOnlyCache === true)
    throw new Error("Shared source cache miss without a writer lock");
  // Private benchmark storage may live in .git, which must be initialized first.
  await mkdir(parent, { recursive: true });
  const { seedSha, initialBytes } =
    golden === undefined
      ? await seedObjects(input, parent, key, commit)
      : await goldenObjects(input.workspace);
  const fetched = await fetchSnapshot(input, {
    parent,
    snapshot,
    commit,
    initialBytes,
  });
  if (seedSha !== undefined)
    await git(input.workspace, ["update-ref", "-d", "refs/heads/cache-seed"]);
  return {
    ...fetched,
    compact: false,
    hit: false,
    seedSha,
    snapshot: fetched.published ? snapshot : undefined,
  };
}

export async function checkoutSource(input: CheckoutInput) {
  const commit = CommitSchema.parse(input.commit);
  const started = performance.now();
  const golden = await prepareWorkspace(input);
  const {
    tree,
    hit,
    published,
    compact,
    downloadMs,
    fetchedBytes,
    seedSha,
    snapshot,
  } = await sourceObjects(input, commit, golden);
  const materializeStarted = performance.now();
  const prepared =
    input.prepared === undefined
      ? { hit: false, sourceSha: null }
      : await restorePreparedSeed({
          workspace: input.workspace,
          commit,
          ...input.prepared,
        });
  const gradle =
    input.gradle === undefined
      ? false
      : await restoreGradleSeed(
          input.workspace,
          input.gradle.root,
          commit,
          input.gradle.image,
        );
  // A golden clone keeps its index, so only files that differ from the golden
  // commit are written. Status first refreshes the index's stat data, which a
  // copy that renumbers inodes would otherwise make every file look modified.
  if (golden !== undefined)
    await git(input.workspace, [
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
  await git(input.workspace, ["reset", "--hard", "--quiet", commit]);
  if ((await git(input.workspace, ["rev-parse", "HEAD"])) !== commit)
    throw new Error("Materialized checkout head mismatch");
  if (golden !== undefined) await rm(join(input.workspace, GOLDEN_MARKER));
  if (snapshot !== undefined) {
    const now = new Date();
    await utimes(snapshot, now, now);
  }
  return {
    schemaVersion: 1,
    sourceSha: commit,
    tree,
    cache: hit ? "hit" : "miss",
    // Compact checkouts never publish. Other misses may exceed the claim ceiling.
    published,
    seedSha: seedSha ?? null,
    goldenSha: golden?.commit ?? null,
    compact,
    prepared,
    gradle,
    // Stored Git object bytes, not estimated TCP/TLS wire bytes.
    downloadedObjectBytes: fetchedBytes,
    downloadMs: Math.round(downloadMs),
    materializationMs: Math.round(performance.now() - materializeStarted),
    totalMs: Math.round(performance.now() - started),
  };
}
