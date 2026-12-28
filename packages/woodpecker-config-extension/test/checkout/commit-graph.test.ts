import { afterEach, expect, test } from "vitest";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "#src/checkout/git.ts";
import { GOLDEN_MARKER } from "#src/checkout/golden.ts";
import { checkoutSource } from "#src/checkout/snapshot.ts";
import { objectBytes } from "#src/checkout/restore.ts";
import { goldenHistoryCommands } from "#src/pipeline/git-history.ts";
const { join } = path;

/*
 * Main pipeline #21686 failed its clone with `git fsck --strict` reporting
 * "commit-graph parent list for commit <sha> is too long". Since #5364 the
 * golden workspace holds full history and the commit graph `git gc` writes for
 * it. A checkout makes its clone shallow, and a shallow boundary that names a
 * commit the graph also lists is read by fsck as damage. These tests build
 * that layout with the real checkout and golden-refresh commands.
 *
 * Whether fsck reports a given boundary depends on the order it visits commit
 * IDs, so the tests assert the layout itself (the golden's graph covers the
 * boundaries) and that the checkout leaves no graph behind, not that the
 * unfixed checkout happens to fail.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const INTEGRITY = ["fsck", "--strict", "--full", "--no-reflogs"];

function run(args: string[], cwd: string, extra: Record<string, string> = {}) {
  const child = Bun.spawnSync(args, {
    cwd,
    env: {
      PATH: Bun.env["PATH"],
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
      ...extra,
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (child.exitCode !== 0)
    throw new Error(`${args.join(" ")}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

/** An origin with fixed commit dates, so every run has the same object IDs. */
async function origin() {
  const root = await mkdtemp(join(tmpdir(), "ci-commit-graph-test-"));
  roots.push(root);
  const repository = join(root, "origin");
  run(["git", "init", "--quiet", "--initial-branch=main", repository], root);
  let seconds = 1_796_000_000;
  let workspaces = 0;
  return {
    root,
    repository,
    cache: join(root, "cache"),
    async commit(name: string) {
      await Bun.write(join(repository, `${name}.txt`), `${name}\n`);
      run(["git", "add", "-A"], repository);
      seconds += 60;
      const date = `@${seconds.toString()} +0000`;
      run(["git", "commit", "--quiet", "-m", name], repository, {
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_DATE: date,
      });
      return run(["git", "rev-parse", "HEAD"], repository);
    },
    /** An empty workspace, or a copy of `from` as a ZFS clone of it would be. */
    async workspace(from?: string) {
      workspaces += 1;
      const target = join(root, `workspace-${workspaces.toString()}`);
      if (from === undefined) await mkdir(target);
      else run(["cp", "-a", from, target], root);
      return target;
    },
  };
}
type Origin = Awaited<ReturnType<typeof origin>>;

function checkout(
  input: Origin,
  workspace: string,
  commit: string,
  incremental = false,
) {
  return checkoutSource({
    repository: input.repository,
    cache: input.cache,
    tier: "main",
    workspace,
    commit,
    incremental,
  });
}

/**
 * maintenance-workspace-golden: clone the previous golden, check out the
 * source, and, since #5364, complete and compact its history.
 */
async function refreshGolden(
  input: Origin,
  previous: string | undefined,
  source: string,
  history: "full" | "depth-one",
) {
  const golden = await input.workspace(previous);
  await checkout(input, golden, source);
  if (history === "full")
    run(
      ["bash", "-euo", "pipefail", "-c", goldenHistoryCommands().join("\n")],
      golden,
      { CI_REPO_DEFAULT_BRANCH: "main" },
    );
  await Bun.write(
    join(golden, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit: source }),
  );
  return golden;
}

function snapshotPath(input: Origin, commit: string) {
  const key = new Bun.CryptoHasher("sha256")
    .update(input.repository)
    .digest("hex");
  return join(input.cache, "v1", key, commit);
}

async function graphFiles(objects: string) {
  const entries = await readdir(join(objects, "info"));
  return entries.filter((entry) => entry.startsWith("commit-graph"));
}

async function shallowLines(file: string) {
  const text = await Bun.file(file).text();
  return text.split("\n").filter((line) => line !== "");
}

/** At the commit, clean, with no commit graph, and through the checkout's own integrity check. */
async function expectCheckedOut(workspace: string, commit: string) {
  expect(await git(workspace, ["rev-parse", "HEAD"])).toBe(commit);
  expect(
    await git(workspace, ["status", "--porcelain", "--untracked-files=no"]),
  ).toBe("");
  await git(workspace, [...INTEGRITY, commit]);
  expect(await graphFiles(join(workspace, ".git", "objects"))).toEqual([]);
}

/**
 * The #21686 layout: the golden has a commit graph of its complete history,
 * and every one of these shallow boundaries is a commit in that history.
 */
async function expectGraphCovers(golden: string, boundaries: string[]) {
  expect(await graphFiles(join(golden, ".git", "objects"))).toEqual([
    "commit-graph",
  ]);
  expect(await Bun.file(join(golden, ".git", "shallow")).exists()).toBe(false);
  expect(boundaries.length).toBeGreaterThan(0);
  const head = await git(golden, ["rev-parse", "HEAD"]);
  for (const boundary of boundaries)
    await git(golden, ["merge-base", "--is-ancestor", boundary, head]);
}

test("a full-history golden clone restores a snapshot that the old golden lineage marked shallow (#21686)", async () => {
  const input = await origin();
  await input.commit("base");
  // Before #5364 each golden refresh cloned the last golden and fetched its
  // source at depth one, so the golden's shallow file kept every generation.
  let golden: string | undefined;
  const lineage: string[] = [];
  for (let index = 1; index <= 8; index++) {
    await input.commit(`main-${index.toString()}`);
    const source = await input.commit(`golden-${index.toString()}`);
    golden = await refreshGolden(input, golden, source, "depth-one");
    lineage.push(source);
  }
  if (golden === undefined) throw new Error("no golden");
  const next = await input.commit("next-golden");
  const commit = await input.commit("requested");

  // An early workflow on the old golden misses the commit and publishes it.
  const publisher = await input.workspace(golden);
  expect(await checkout(input, publisher, commit)).toMatchObject({
    cache: "miss",
    published: true,
  });
  expect(
    await shallowLines(join(snapshotPath(input, commit), "shallow")),
  ).toEqual([...lineage, commit].toSorted());

  // The first full-history golden: complete, with a commit graph that lists
  // every old generation with its parents.
  const full = await refreshGolden(input, golden, next, "full");
  await expectGraphCovers(full, lineage);

  // A later workflow clones that golden and hits the published snapshot.
  const reader = await input.workspace(full);
  expect(await checkout(input, reader, commit)).toMatchObject({
    cache: "hit",
    goldenSha: next,
  });
  expect(await shallowLines(join(reader, ".git", "shallow"))).toEqual(
    [...lineage, commit].toSorted(),
  );
  await expectCheckedOut(reader, commit);
  // Only the clone dropped its graph; the golden keeps its own.
  expect(await graphFiles(join(full, ".git", "objects"))).toEqual([
    "commit-graph",
  ]);
}, 120_000);

/**
 * What a golden clone published before this fix: the workspace's objects,
 * which include the golden's own pack, and the golden's commit graph.
 */
async function addGoldenGraph(snapshot: string, golden: string) {
  await copyFile(
    join(golden, ".git", "objects", "info", "commit-graph"),
    join(snapshot, "objects", "info", "commit-graph"),
  );
  const manifest = join(snapshot, "manifest.json");
  await Bun.write(
    manifest,
    JSON.stringify({
      ...(await Bun.file(manifest).json()),
      objectBytes: await objectBytes(join(snapshot, "objects")),
    }),
  );
}

test("a full-history golden clone checks out commits the golden already holds", async () => {
  const input = await origin();
  const commits: string[] = [];
  for (let index = 1; index <= 8; index++)
    commits.push(await input.commit(`main-${index.toString()}`));
  const source = await input.commit("golden");
  const golden = await refreshGolden(input, undefined, source, "full");
  await expectGraphCovers(golden, commits);
  // A late workflow or a restarted pipeline checks out an ancestor.
  for (const commit of commits) {
    const missed = await input.workspace(golden);
    expect(await checkout(input, missed, commit)).toMatchObject({
      cache: "miss",
      published: true,
      goldenSha: source,
    });
    expect(await shallowLines(join(missed, ".git", "shallow"))).toEqual([
      commit,
    ]);
    await expectCheckedOut(missed, commit);
    // A snapshot published from a golden clone carries no commit graph.
    const snapshot = snapshotPath(input, commit);
    expect(await graphFiles(join(snapshot, "objects"))).toEqual([]);
    const restored = await input.workspace(golden);
    expect(await checkout(input, restored, commit)).toMatchObject({
      cache: "hit",
      goldenSha: source,
    });
    await expectCheckedOut(restored, commit);
    // One published before this fix still does, and restores without it into
    // an empty workspace or a golden clone.
    await addGoldenGraph(snapshot, golden);
    for (const from of [undefined, golden]) {
      const reader = await input.workspace(from);
      expect(await checkout(input, reader, commit)).toMatchObject({
        cache: "hit",
      });
      await expectCheckedOut(reader, commit);
    }
  }
  // The golden refresh published its own commit; a pinned request for it hits.
  const own = await input.workspace(golden);
  expect(await checkout(input, own, source)).toMatchObject({ cache: "hit" });
  await expectCheckedOut(own, source);
}, 120_000);

/**
 * Incremental misses seed from the newest snapshot and keep its boundaries, so
 * a chain of seeds marks a run of main commits shallow. Seeding is beta-only
 * until its production review.
 */
test("a full-history golden clone restores a snapshot whose seed chain marked a run of main commits shallow", async () => {
  const input = await origin();
  await input.commit("base");
  const seeds: string[] = [];
  for (let index = 1; index <= 8; index++) {
    const commit = await input.commit(`seeded-${index.toString()}`);
    const result = await checkout(input, await input.workspace(), commit, true);
    expect(result.seedSha).toBe(seeds.at(-1) ?? null);
    seeds.push(commit);
    // Not every main commit is checked out on this cache.
    await input.commit(`main-${index.toString()}`);
    // The newest snapshot seeds the next miss; keep that order explicit.
    const touched = new Date(Date.now() + 3_600_000 + index * 1000);
    await utimes(snapshotPath(input, commit), touched, touched);
  }
  const source = await input.commit("golden");
  const golden = await refreshGolden(input, undefined, source, "full");
  await expectGraphCovers(golden, seeds);
  const commit = await input.commit("requested");
  expect(
    await checkout(input, await input.workspace(), commit, true),
  ).toMatchObject({ cache: "miss", published: true, seedSha: seeds.at(-1) });
  expect(
    await shallowLines(join(snapshotPath(input, commit), "shallow")),
  ).toEqual([...seeds, commit].toSorted());

  const reader = await input.workspace(golden);
  expect(await checkout(input, reader, commit)).toMatchObject({
    cache: "hit",
    goldenSha: source,
  });
  await expectCheckedOut(reader, commit);
}, 120_000);
